// Permissions that testnet accounts were given in the days the RPC still keeps (about a week), without our own accounts. Reads events only.
import fs from 'node:fs/promises';
import * as sdk from '@stellar/stellar-sdk';
import { KNOWN_WASM } from '../live/known.mjs';

const { xdr, scValToNative } = sdk;
const RPC = 'https://soroban-testnet.stellar.org';
const LEDGERS_PER_REQUEST = 5000;
const PAGE = 1000;
const PARALLEL = 3;
const EVENTS = ['context_rule_added', 'policy_registered'];

const TIMEOUT_MS = 20_000;

async function rpc(method, params, attempt = 1) {
  let response;
  try {
    response = await fetch(RPC, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    if (attempt < 6) { await new Promise((resolve) => { setTimeout(resolve, attempt * 2000); }); return rpc(method, params, attempt + 1); }
    throw new Error(`${method}: ${error.message}`);
  }
  if ((response.status === 429 || response.status >= 500) && attempt < 6) {
    await new Promise((resolve) => { setTimeout(resolve, attempt * 2000); });
    return rpc(method, params, attempt + 1);
  }
  const { result, error } = await response.json();
  if (error) throw new Error(`${method}: ${error.message}`);
  return result;
}

const native = (encoded) => scValToNative(xdr.ScVal.fromXDR(encoded, 'base64'));

async function eventsBetween(startLedger, endLedger) {
  const filters = [{ type: 'contract', topics: EVENTS.map((name) => [xdr.ScVal.scvSymbol(name).toXDR('base64'), '**']) }];
  const events = [];
  // getEvents refuses a request that sets both a ledger range and a cursor, so only the first page gives endLedger;
  // later pages are bounded by filtering each event's own ledger instead (they come back in ledger order).
  for (let cursor = null; ;) {
    const page = await rpc('getEvents', cursor ? { filters, pagination: { limit: PAGE, cursor } } : { startLedger, endLedger, filters, pagination: { limit: PAGE } });
    for (const { contractId, topic, value, ledger } of page.events) {
      if (cursor && ledger > endLedger) return events;
      const [name, id] = topic.map(native);
      events.push({ account: contractId, name, id, value: native(value) });
    }
    if (page.events.length < PAGE) return events;
    cursor = page.cursor;
  }
}

async function allEvents(from, to) {
  const ranges = [];
  for (let start = from; start < to; start += LEDGERS_PER_REQUEST) ranges.push([start, Math.min(start + LEDGERS_PER_REQUEST, to)]);
  const found = [];
  const queue = ranges.values();
  await Promise.all(Array.from({ length: PARALLEL }, async () => { for (const range of queue) found.push(await eventsBetween(...range)); }));
  return found.flat();
}

/** The WASM hash each contract runs. */
async function codeOf(contracts) {
  const keyOf = (contract) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new sdk.Address(contract).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent(),
  })).toXDR('base64');
  const code = new Map();
  for (let i = 0; i < contracts.length; i += 100) {
    const { entries } = await rpc('getLedgerEntries', { keys: contracts.slice(i, i + 100).map(keyOf) });
    for (const entry of entries ?? []) {
      const data = xdr.LedgerEntryData.fromXDR(entry.xdr, 'base64').contractData();
      const executable = data.val().instance().executable();
      const hash = executable.switch().name === 'contractExecutableWasm' ? executable.wasmHash().toString('hex') : null;
      code.set(sdk.Address.fromScAddress(data.contract()).toString(), hash);
    }
  }
  return code;
}

/** Every permission added to an account that is not ours, with the kinds of its policies. */
export async function strangersPermissions() {
  const { oldestLedger, latestLedger } = await rpc('getHealth');
  const from = oldestLedger + 100; // the oldest ledgers disappear while this runs
  const events = await allEvents(from, latestLedger);
  const policies = new Map(events.filter(({ name }) => name === 'policy_registered').map(({ account, id, value }) => [`${account}/${id}`, value.policy]));
  const policyCode = await codeOf([...new Set(policies.values())]);
  const rules = events.filter(({ name }) => name === 'context_rule_added').map(({ account, value }) => ({
    account, type: value.context_type[0], target: value.context_type[1] ?? null, signers: (value.signer_ids ?? []).length,
    policies: (value.policy_ids ?? []).map((id) => KNOWN_WASM[policyCode.get(policies.get(`${account}/${id}`))] ?? 'other'),
  }));

  // Our own test accounts must not count: they use call_guard, or run an account build that only this repo has.
  const { files } = JSON.parse(await fs.readFile(new URL('../contracts/prebuilt/MANIFEST.json', import.meta.url), 'utf8'));
  const ourBuilds = new Set(Object.values(files).filter((hash) => KNOWN_WASM[hash] === 'account'));
  const accountCode = await codeOf([...new Set(rules.map(({ account }) => account))]);
  const ours = new Set(rules.filter((rule) => rule.policies.includes('call_guard') || ourBuilds.has(accountCode.get(rule.account))).map(({ account }) => account));
  const others = rules.filter(({ account }) => !ours.has(account));
  return { ledgers: [from, latestLedger], ours: ours.size, others, delegated: others.filter(({ account, type, target }) => type === 'CallContract' && target !== account) };
}
