import { Address, xdr } from '@stellar/stellar-sdk';
import { decodeCapture, formatAjvErrors, makeValidator, readJson, txHashFromEnvelope, writeJson } from './core.mjs';
import { buildFactsContext, checkFactsConsistency, EXIT, checkSemantic, verifyCell } from './verifier.mjs';
import { experimentFor } from './experiments.mjs';
import { factsFrom } from './facts.mjs';

const TIMEOUT_MS = 15_000;

async function httpJson(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      ...options, signal: controller.signal,
      headers: { accept: 'application/json', ...(options.headers || {}) },
    });
    if (!response.ok) {
      const error = new Error(`http_error:${response.status} ${url}`);
      error.retryable = response.status === 429 || response.status >= 500;
      throw error;
    }
    try { return await response.json(); }
    catch (error) { throw new Error(`invalid_json:${error.message} ${url}`); }
  } catch (error) {
    if (error.name === 'AbortError') { const timeout = new Error(`timeout:${url}`); timeout.retryable = true; throw timeout; }
    if (error.name === 'TypeError') {
      const wrapped = new Error(`rpc_unreachable: ${error.message}`);
      wrapped.retryable = true;
      throw wrapped;
    }
    throw error;
  } finally { clearTimeout(timer); }
}

async function retry(request) {
  let last;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try { return await request(); }
    catch (error) { last = error; if (!error.retryable || attempt === 2) throw error; }
  }
  throw last;
}

async function rpc(url, method, params = {}) {
  return retry(async () => {
    const data = await httpJson(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    if (data.error) { const error = new Error(`rpc_error:${data.error.message || data.error.code}`); error.retryable = true; throw error; }
    return data.result;
  });
}

async function horizonTx(base, hash) {
  return retry(() => httpJson(`${base.replace(/\/$/, '')}/transactions/${hash}`));
}

function rpcDiagnostics(result) {
  return result?.diagnosticEventsXdr || result?.diagnostic_events_xdr || [];
}

function contractInstanceKey(address) {
  const data = new xdr.LedgerKeyContractData({
    contract: new Address(address).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(),
    durability: xdr.ContractDataDurability.persistent(),
  });
  return xdr.LedgerKey.contractData(data).toXDR('base64');
}

function wasmHashFromEntry(entry) {
  const raw = entry?.xdr || entry?.data;
  if (typeof raw === 'string') {
    try {
      const value = xdr.LedgerEntryData.fromXDR(raw, 'base64').contractData().val().instance().executable();
      return value.wasmHash().toString('hex');
    } catch { return null; }
  }
  if (typeof entry?.wasm_hash === 'string') return entry.wasm_hash;
  if (typeof entry?.wasmHash === 'string') return entry.wasmHash;
  return null;
}

async function readPolicyHashes(rows, rpcUrl, plan) {
  const addresses = [...new Set(rows.flatMap((row) => row.cell.execution.policy_contracts || []))];
  const hashes = new Map();
  for (const address of addresses) {
    const result = await rpc(rpcUrl, 'getLedgerEntries', { keys: [contractInstanceKey(address)] });
    const hash = wasmHashFromEntry(result?.entries?.[0]);
    if (hash) hashes.set(address, hash);
  }
  const errors = [];
  for (const row of rows) {
    const expected = plan?.configurations?.[row.cell.config_id]?.policies || [];
    const actual = row.cell.execution.policy_contracts || [];
    expected.forEach((policy, index) => {
      const hash = hashes.get(actual[index]);
      if (hash && hash !== policy.wasm) errors.push(`cell ${row.id}: policy ${policy.role} wasm hash differs from MANIFEST`);
    });
  }
  return { hashes, errors };
}

async function mapLimit(items, limit, worker) {
  const output = Array(items.length);
  let cursor = 0;
  async function run() {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      output[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return output;
}

function resultRow(cell, result, facts) {
  return {
    id: `${cell.case_id}/${cell.config_id}`, cell, result: { id: `${cell.case_id}/${cell.config_id}`, ...result }, facts,
    savedEvents: cell.execution.capture.rpc_events_b64,
  };
}

export async function verifyOnline({ input, report, horizonUrl, rpcUrl, experiment = null, commitTimestamp = null }) {
  let doc;
  try { doc = await readJson(input); } catch (error) {
    const out = { mode: 'online', ok: false, exit_code: EXIT.UNREADABLE, errors: [`cannot read results: ${error.message}`], cells: [] };
    await writeJson(report, out); return out;
  }
  const validate = await makeValidator();
  if (!validate(doc)) {
    const out = { mode: 'online', ok: false, exit_code: EXIT.UNREADABLE, errors: formatAjvErrors(validate.errors), cells: [] };
    await writeJson(report, out); return out;
  }
  const plan = await experimentFor(input, experiment);
  const errors = [];
  try {
    await rpc(rpcUrl, 'getLatestLedger');
    const health = await rpc(rpcUrl, 'getHealth');
    if (!Number.isInteger(health?.oldestLedger)) throw new Error('getHealth response has no oldestLedger');
    const oldestLedger = health.oldestLedger;
    const rows = await mapLimit(doc.cells, 6, async (cell) => {
      const reasons = [];
      let horizon;
      try { horizon = await horizonTx(horizonUrl, cell.execution.hash); }
      catch (error) {
        return resultRow(cell, {
          result: 'mismatch', provenance: 'unreadable', ok: false,
          reasons: [`horizon: ${error.message}`], infra: true,
        }, null);
      }
      const expectedSuccessful = cell.execution.status === 'SUCCESS';
      const savedEvents = cell.execution.capture.rpc_events_b64;
      if (Boolean(horizon.successful) !== expectedSuccessful) {
        reasons.push(`Horizon successful=${horizon.successful} does not match ${cell.execution.status}`);
      }
      if (horizon.ledger !== cell.execution.ledger) {
        reasons.push(`Horizon ledger ${horizon.ledger} does not match ${cell.execution.ledger}`);
      }
      if (commitTimestamp && horizon.created_at
        && Date.parse(commitTimestamp) > Date.parse(horizon.created_at)) {
        reasons.push('prediction commit time is after the first Horizon ledger timestamp');
      }
      if (cell.cost.fee_charged !== null && cell.cost.fee_charged !== undefined
        && String(horizon.fee_charged) !== String(cell.cost.fee_charged)) {
        reasons.push('cost.fee_charged does not match Horizon fee_charged');
      }
      if (horizon.envelope_xdr) {
        try {
          if (txHashFromEnvelope(horizon.envelope_xdr) !== cell.execution.hash) {
            reasons.push('Horizon envelope hash does not match execution.hash');
          }
          if (horizon.envelope_xdr !== cell.execution.envelope_xdr) reasons.push('Horizon envelope differs from saved envelope');
        }
        catch (error) { reasons.push(`Horizon envelope unreadable: ${error.message}`); }
      } else reasons.push('Horizon response has no envelope_xdr');
      let rpcResult;
      try { rpcResult = await rpc(rpcUrl, 'getTransaction', { hash: cell.execution.hash }); }
      catch (error) {
        return resultRow(cell, {
          result: 'mismatch', provenance: 'unreadable', ok: false,
          reasons: [...reasons, error.message], infra: true,
        }, null);
      }
      const status = rpcResult?.status;
      if (rpcResult?.ledger !== undefined && rpcResult.ledger !== cell.execution.ledger) {
        reasons.push(`RPC ledger ${rpcResult.ledger} does not match ${cell.execution.ledger}`);
      }
      if (status === 'NOT_FOUND' && cell.execution.ledger < oldestLedger) {
        return resultRow(cell, {
          result: 'saved', provenance: 'stored_snapshot_only', ok: false, reasons, saved: true,
        }, factsFrom({ envelope_xdr: cell.execution.envelope_xdr, events: decodeCapture(cell.execution.capture).events }));
      }
      if (status === 'NOT_FOUND') reasons.push('RPC returned NOT_FOUND before retention boundary');
      if (status && ((status === 'SUCCESS') !== expectedSuccessful)) {
        reasons.push(`RPC status ${status} does not match ${cell.execution.status}`);
      }
      const events = rpcDiagnostics(rpcResult);
      if (!events.length) reasons.push('RPC returned no diagnostic events while retention still includes this ledger');
      const directCell = structuredClone(cell);
      directCell.execution.capture.rpc_events_b64 = events;
      delete directCell.integrity;
      let facts = null;
      try {
        facts = factsFrom({
          envelope_xdr: directCell.execution.envelope_xdr,
          events: decodeCapture(directCell.execution.capture).events,
        });
      } catch { /* verifyCell supplies the unreadable reason */ }
      const row = resultRow(directCell, {
        result: 'pending', provenance: 'direct', ok: false, reasons, network: true,
        rpc_capable: rpcResult?.latestLedger !== undefined,
      }, facts);
      row.savedEvents = savedEvents;
      return row;
    });
    const directFacts = new Map(rows.filter((row) => row.facts && row.cell.execution.hash)
      .map((row) => [row.cell.execution.hash, row.facts]));
    const byHash = new Map(doc.cells.filter((cell) => cell.execution.hash).map((cell) => [cell.execution.hash, cell]));
    const factsByHash = new Map(directFacts);
    for (const row of rows) if (row.result.saved && row.cell.execution.hash) {
      try {
        factsByHash.set(row.cell.execution.hash, factsFrom({
          envelope_xdr: row.cell.execution.envelope_xdr,
          events: decodeCapture(row.cell.execution.capture).events,
        }));
      } catch { /* snapshot verification reports it */ }
    }
    const networkEventsByHash = new Map(rows.filter((row) => row.result.network && row.cell.execution.hash)
      .map((row) => [row.cell.execution.hash, row.cell.execution.capture.rpc_events_b64]));
    const savedEventsByHash = new Map(rows.filter((row) => row.cell.execution.hash)
      .map((row) => [row.cell.execution.hash, row.savedEvents]));
    const context = buildFactsContext(doc, factsByHash, plan);
    context.networkEventsByHash = networkEventsByHash;
    context.savedEventsByHash = savedEventsByHash;
    const policyCheck = rows.some((row) => row.result.rpc_capable)
      ? await readPolicyHashes(rows, rpcUrl, plan) : { errors: [] };
    const cells = rows.map((row) => {
      if (!['pending', 'saved'].includes(row.result.result)) return row.result;
      const checked = verifyCell(row.cell, context, row.facts);
      const reasons = [...row.result.reasons, ...checked.reasons];
      return {
        id: row.id, result: reasons.length ? 'mismatch' : 'ok',
        provenance: row.result.saved ? 'stored_snapshot_only' : 'direct', ok: !reasons.length, reasons,
      };
    });
    const semantic = checkSemantic(doc, plan);
    const consistency = checkFactsConsistency(doc, plan, context);
    for (const item of [...semantic, ...consistency, ...policyCheck.errors,
      ...cells.flatMap((cell) => cell.reasons.map((reason) => `${cell.id}: ${reason}`))]) errors.push(item);
    const network = rows.filter((row) => row.result.network).length;
    const saved = rows.filter((row) => row.result.saved).length;
    const infra = rows.some((row) => row.result.infra);
    const summary = { total: cells.length, direct: cells.filter((c) => c.provenance === 'direct').length,
      stored_snapshot_only: cells.filter((c) => c.provenance === 'stored_snapshot_only').length,
      unreadable: cells.filter((c) => c.provenance === 'unreadable').length,
      events_from_network: network, events_from_saved_capture: saved };
    const out = {
      mode: 'online', ok: !infra && errors.length === 0,
      exit_code: infra ? EXIT.INFRA : errors.length ? EXIT.MISMATCH : EXIT.OK,
      checksum_not_independent: true, summary, cells, errors };
    await writeJson(report, out); return out;
  } catch (error) {
    const out = { mode: 'online', ok: false, exit_code: EXIT.INFRA, errors: [error.message], cells: [] };
    await writeJson(report, out); return out;
  }
}
