#!/usr/bin/env node
// Counts what permissions testnet accounts were given in the days the RPC still keeps (about a week). Reads events only.
// Prints totals and never an address: a list of open accounts would be a list of targets.
//   NET=1 scripts/noderun.sh node scripts/survey.mjs        a few minutes
import fs from 'node:fs/promises';
import * as sdk from '@stellar/stellar-sdk';
import { KNOWN_WASM } from '../live/known.mjs';

const { xdr, scValToNative } = sdk;
const RPC = 'https://soroban-testnet.stellar.org';
const LEDGERS_PER_REQUEST = 5000;
const PAGE = 1000;
const PARALLEL = 3;
const EVENTS = ['context_rule_added', 'policy_registered'];

async function rpc(method, params, attempt = 1) {
  const response = await fetch(RPC, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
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
  for (let cursor = null; ;) {
    const page = await rpc('getEvents', cursor ? { filters, pagination: { limit: PAGE, cursor } } : { startLedger, endLedger, filters, pagination: { limit: PAGE } });
    for (const { contractId, topic, value } of page.events) {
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
const accounts = (list) => new Set(list.map(({ account }) => account)).size;
const delegated = others.filter(({ account, type, target }) => type === 'CallContract' && target !== account);
const open = delegated.filter(({ signers, policies: attached }) => signers === 1 && !attached.length);
console.log(JSON.stringify({
  network: 'testnet', ledgers: [from, latestLedger], our_own_accounts_left_out: ours.size,
  accounts_given_any_permission: accounts(others),
  accounts_given_a_permission_on_another_contract: accounts(delegated),
  accounts_where_one_key_alone_may_call_that_whole_contract_with_no_policy: accounts(open),
  contracts_opened_that_way: new Set(open.map(({ target }) => target)).size,
}, null, 2));
