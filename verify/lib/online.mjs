import { Address, xdr } from '@stellar/stellar-sdk';
import { canonical, decodeDiagnosticEvent } from './core.mjs';
import { collectFacts, EXIT, finish, judge, loadRun, summarize } from './verifier.mjs';

const TIMEOUT_MS = 15_000;
const ATTEMPTS = 3;
const PARALLEL = 6;

class NetworkError extends Error {}

async function requestJson(url, options) {
  let response;
  try {
    response = await fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) { throw new NetworkError(`${url}: ${error.message}`); }
  if (response.status === 429 || response.status >= 500) throw new NetworkError(`${url}: HTTP ${response.status}`);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  try { return await response.json(); } catch { throw new NetworkError(`${url}: response is not JSON`); }
}

async function fetchJson(url, options = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try { return await requestJson(url, options); } catch (error) {
      if (!(error instanceof NetworkError) || attempt === ATTEMPTS) throw error;
    }
  }
}

function network(horizonUrl, rpcUrl) {
  const horizon = horizonUrl.replace(/\/$/, '');
  return {
    transaction: (hash) => fetchJson(`${horizon}/transactions/${hash}`),
    rpc: async (method, params = {}) => {
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
      const { result, error } = await fetchJson(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      if (error) throw new NetworkError(`${method}: ${error.message ?? error.code}`);
      return result;
    },
  };
}

async function mapLimit(items, worker) {
  const output = [];
  const queue = items.entries();
  const run = async () => { for (const [index, item] of queue) output[index] = await worker(item); };
  await Promise.all(Array.from({ length: PARALLEL }, run));
  return output;
}

function horizonReasons(cell, transaction, commitTime) {
  const { status, ledger, envelope_xdr: envelope } = cell.execution;
  const reasons = [];
  if (transaction.successful !== (status === 'SUCCESS')) reasons.push(`Horizon successful=${transaction.successful} does not match ${status}`);
  if (transaction.ledger !== ledger) reasons.push(`Horizon ledger ${transaction.ledger} does not match ${ledger}`);
  if (transaction.envelope_xdr !== envelope) reasons.push('Horizon envelope differs from saved envelope');
  if (cell.cost.fee_charged != null && String(transaction.fee_charged) !== cell.cost.fee_charged) {
    reasons.push('cost.fee_charged does not match Horizon');
  }
  if (commitTime && Date.parse(commitTime) > Date.parse(transaction.created_at)) {
    reasons.push('prediction commit is dated after the transaction');
  }
  return reasons;
}

// Only the wall-clock metric may differ: RPC nodes measure it themselves.
function eventReasons(saved, live) {
  const isTimer = (event) => {
    const { topics } = decodeDiagnosticEvent(event);
    return topics[0] === 'core_metrics' && topics[1] === 'invoke_time_nsecs';
  };
  if (!live.length) return ['RPC returned no diagnostic events'];
  const index = Array.from({ length: Math.max(saved.length, live.length) }, (_, i) => i)
    .find((i) => saved[i] !== live[i] && !(saved[i] && live[i] && isTimer(saved[i]) && isTimer(live[i])));
  return index === undefined ? [] : [`saved event ${index} differs from the network`];
}

/** What the network says about one cell: reasons to reject it, and its events while the RPC still keeps them. */
async function observe(cell, net, oldestLedger, commitTime) {
  const { hash, status, ledger, capture } = cell.execution;
  const reasons = horizonReasons(cell, await net.transaction(hash), commitTime);
  const found = await net.rpc('getTransaction', { hash });
  if (found.status === 'NOT_FOUND') {
    if (ledger >= oldestLedger) reasons.push('RPC does not know this transaction, although it still keeps its ledger');
    return { reasons, events: null };
  }
  if (found.status !== status) reasons.push(`RPC status ${found.status} does not match ${status}`);
  if (found.ledger !== ledger) reasons.push(`RPC ledger ${found.ledger} does not match ${ledger}`);
  const events = found.diagnosticEventsXdr ?? [];
  return { reasons: [...reasons, ...eventReasons(capture.rpc_events_b64, events)], events };
}

async function codeHash(net, contract) {
  const key = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(contract).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(),
    durability: xdr.ContractDataDurability.persistent(),
  }));
  const { entries } = await net.rpc('getLedgerEntries', { keys: [key.toXDR('base64')] });
  if (!entries?.length) return null;
  return xdr.LedgerEntryData.fromXDR(entries[0].xdr, 'base64').contractData().val().instance().executable().wasmHash().toString('hex');
}

// The policies a configuration installed must run the code the plan names. An archived contract proves nothing either way.
async function codeReasons(doc, plan, facts, net) {
  const contracts = [...new Set([...facts.values()].flatMap((item) => item.policiesInstalled))];
  const hashes = new Map(await mapLimit(contracts, async (contract) => [contract, await codeHash(net, contract)]));
  const reasons = new Map(doc.cells.map((cell) => {
    const installed = facts.get(cell.execution.hash)?.policiesInstalled ?? [];
    const actual = installed.map((contract) => hashes.get(contract)).filter(Boolean);
    const planned = plan.configurations[cell.config_id].policies.map(({ wasm }) => wasm);
    const matches = actual.length < installed.length ? actual.every((hash) => planned.includes(hash))
      : canonical([...actual].sort()) === canonical([...planned].sort());
    return [cell.execution.hash, matches ? [] : [`policy code differs from configuration ${cell.config_id}`]];
  }));
  return { reasons, unread: contracts.filter((contract) => !hashes.get(contract)) };
}

async function check(doc, plan, net, commitTime) {
  const { oldestLedger } = await net.rpc('getHealth');
  if (!Number.isInteger(oldestLedger)) throw new NetworkError('getHealth has no oldestLedger');
  const seen = new Map(await mapLimit(doc.cells, async (cell) => (
    [cell.execution.hash, await observe(cell, net, oldestLedger, commitTime)])));
  const facts = collectFacts(doc.cells, plan, (cell) => seen.get(cell.execution.hash).events ?? cell.execution.capture.rpc_events_b64);
  const code = await codeReasons(doc, plan, facts.facts, net);
  const observed = new Map([...seen].map(([hash, { reasons }]) => [hash, [...reasons, ...code.reasons.get(hash)]]));
  const { cells, errors } = judge(doc, plan, facts, observed);
  cells.forEach((cell, index) => {
    if (cell.provenance !== 'unreadable' && seen.get(doc.cells[index].execution.hash).events) cell.provenance = 'direct';
  });
  const incomplete = code.unread.map((contract) => `the code of policy ${contract} can no longer be read, so it was not compared`);
  return { cells, errors, incomplete };
}

function exitCode(errors, incomplete) {
  if (errors.length) return EXIT.MISMATCH;
  return incomplete.length ? EXIT.UNREADABLE : EXIT.OK;
}

export async function verifyOnline({ input, report, horizonUrl, rpcUrl, experiment = null, commitTimestamp = null }) {
  const mode = 'online';
  const { doc, plan, errors: unusable } = await loadRun(input, experiment);
  if (unusable) return finish(report, { mode, ok: false, exit_code: EXIT.UNREADABLE, errors: unusable, cells: [] });
  try {
    const { cells, errors, incomplete } = await check(doc, plan, network(horizonUrl, rpcUrl), commitTimestamp);
    return await finish(report, {
      mode, ok: !errors.length && !incomplete.length, exit_code: exitCode(errors, incomplete),
      checksum_not_independent: true, summary: summarize(cells), cells, errors, incomplete,
    });
  } catch (error) {
    return finish(report, { mode, ok: false, exit_code: EXIT.INFRA, errors: [error.message], cells: [] });
  }
}
