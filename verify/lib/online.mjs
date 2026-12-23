import { decodeCapture, decodeDiagnosticEvent, formatAjvErrors, makeValidator, readJson, txHashFromEnvelope, writeJson, xdr } from './core.mjs';
import { EXIT, checkSemantic, upgradeLegacyDocument, verifyCell } from './verifier.mjs';

async function httpJson(url, options = {}) {
  let response;
  try { response = await fetch(url, { ...options, headers: { accept: 'application/json', ...(options.headers || {}) } }); }
  catch (error) { const wrapped = new Error(`rpc_unreachable: ${error.message}`); wrapped.kind = 'rpc_unreachable'; throw wrapped; }
  if (!response.ok) { const error = new Error(`http_error:${response.status} ${url}`); error.kind = 'http_error'; throw error; }
  try { return await response.json(); }
  catch (error) {
    const wrapped = new Error(`invalid_json:${error.message} ${url}`);
    wrapped.kind = 'invalid_json';
    throw wrapped;
  }
}

async function rpc(url, method, params = {}) {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
  let last;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const data = await httpJson(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      if (data.error) { const error = new Error(`rpc_error:${data.error.message || data.error.code}`); error.kind = 'rpc_error'; throw error; }
      return data.result;
    } catch (error) {
      last = error;
      if (error.kind !== 'rpc_unreachable' || attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
    }
  }
  throw last;
}

function diagnosticXdrFromMeta(metaXdr) {
  if (!metaXdr) return [];
  const meta = xdr.TransactionMeta.fromXDR(metaXdr, 'base64');
  if (meta.switch().name !== 'v3') return [];
  const soroban = meta.v3().sorobanMeta();
  return soroban ? soroban.diagnosticEvents().map((event) => event.toXDR('base64')) : [];
}

function rpcDiagnostics(result) {
  const direct = result?.diagnosticEventsXdr || result?.diagnostic_events_xdr;
  if (Array.isArray(direct)) return direct;
  return diagnosticXdrFromMeta(result?.resultMetaXdr);
}

async function horizonTx(base, hash) {
  return httpJson(`${base.replace(/\/$/, '')}/transactions/${hash}`);
}

export async function verifyOnline({ input, report, horizonUrl, rpcUrl }) {
  let doc;
  try { doc = await readJson(input); } catch (error) {
    const out = { mode: 'online', ok: false, exit_code: EXIT.UNREADABLE, errors: [`cannot read results: ${error.message}`], cells: [] };
    await writeJson(report, out); return out;
  }
  doc = upgradeLegacyDocument(doc);
  const validate = await makeValidator();
  if (!validate(doc)) {
    const out = { mode: 'online', ok: false, exit_code: EXIT.UNREADABLE, errors: formatAjvErrors(validate.errors), cells: [] };
    await writeJson(report, out); return out;
  }
  const semantic = checkSemantic(doc);
  const errors = [...semantic];
  const cells = [];
  let infra = false;
  let latest;
  try { latest = await rpc(rpcUrl, 'getLatestLedger'); }
  catch (error) {
    infra = true;
    errors.push(error.message);
    for (const cell of doc.cells) cells.push({ id: `${cell.case_id}/${cell.config_id}`, result: 'mismatch', provenance: 'unreadable', ok: false, reasons: [error.message] });
  }
  if (!infra) for (const cell of doc.cells) {
    const id = `${cell.case_id}/${cell.config_id}`;
    const reasons = [];
    let horizon;
    try { horizon = await horizonTx(horizonUrl, cell.execution.hash); }
    catch (error) {
      reasons.push(`horizon: ${error.message}`);
      infra = infra || error.kind === 'rpc_unreachable' || error.kind === 'http_error';
      cells.push({ id, result: 'mismatch', provenance: 'unreadable', ok: false, reasons });
      errors.push(`${id}: ${reasons.join('; ')}`);
      continue;
    }
    const expectedSuccessful = cell.execution.status === 'SUCCESS';
    if (Boolean(horizon.successful) !== expectedSuccessful) reasons.push(`Horizon successful=${horizon.successful} does not match ${cell.execution.status}`);
    if (horizon.ledger !== cell.execution.ledger) reasons.push(`Horizon ledger ${horizon.ledger} does not match ${cell.execution.ledger}`);
    if (horizon.envelope_xdr) {
      try { if (txHashFromEnvelope(horizon.envelope_xdr) !== cell.execution.hash) reasons.push('Horizon envelope hash does not match execution.hash'); }
      catch (error) { reasons.push(`Horizon envelope unreadable: ${error.message}`); }
    } else reasons.push('Horizon response has no envelope_xdr');
    let rpcResult;
    try { rpcResult = await rpc(rpcUrl, 'getTransaction', { hash: cell.execution.hash }); }
    catch (error) { reasons.push(error.message); infra = true; cells.push({ id, result: 'mismatch', provenance: 'unreadable', ok: false, reasons }); continue; }
    const status = rpcResult?.status;
    const eventsXdr = rpcDiagnostics(rpcResult);
    if (rpcResult?.ledger !== undefined && rpcResult.ledger !== cell.execution.ledger) reasons.push(`RPC ledger ${rpcResult.ledger} does not match ${cell.execution.ledger}`);
    const expired = status === 'NOT_FOUND' && Number.isInteger(latest?.oldestLedger) && cell.execution.ledger < latest.oldestLedger;
    if (expired) {
      const snapshot = verifyCell(cell);
      const joined = [...reasons, ...snapshot.reasons, 'RPC diagnostics expired: transaction ledger is below latestLedger.oldestLedger; stored snapshot only'];
      const result = snapshot.result === 'ok' && reasons.length === 0 ? 'ok' : 'mismatch';
      cells.push({ id, result, provenance: snapshot.provenance === 'unreadable' ? 'unreadable' : 'stored_snapshot_only', ok: result === 'ok', reasons: joined });
      if (result !== 'ok') errors.push(`${id}: ${joined.join('; ')}`);
      continue;
    }
    if (status === 'NOT_FOUND') reasons.push('RPC returned NOT_FOUND before retention boundary; this is not proven expiration');
    if (status && ((status === 'SUCCESS') !== expectedSuccessful)) reasons.push(`RPC status ${status} does not match ${cell.execution.status}`);
    if (!eventsXdr.length) reasons.push('RPC returned no diagnostic events while retention still includes this ledger');
    else {
      const directCell = structuredClone(cell);
      directCell.execution.capture.rpc_events_b64 = eventsXdr;
      delete directCell.integrity;
      const checked = verifyCell(directCell);
      reasons.push(...checked.reasons);
    }
    const ok = reasons.length === 0;
    cells.push({ id, result: ok ? 'ok' : 'mismatch', provenance: 'direct', ok, reasons });
    if (!ok) errors.push(`${id}: ${reasons.join('; ')}`);
  }
  const counts = { total: cells.length, direct: cells.filter((c) => c.provenance === 'direct').length, stored_snapshot_only: cells.filter((c) => c.provenance === 'stored_snapshot_only').length, unreadable: cells.filter((c) => c.provenance === 'unreadable').length };
  const out = { mode: 'online', ok: !infra && errors.length === 0, exit_code: infra ? EXIT.INFRA : (errors.length ? EXIT.MISMATCH : EXIT.OK), checksum_not_independent: true, summary: counts, cells, errors };
  await writeJson(report, out); return out;
}

