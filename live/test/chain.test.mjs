// Reads a small account from a server that answers like Soroban RPC, with one permission removed in the middle.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as sdk from '@stellar/stellar-sdk';
import { NotAnAccount, readAccount, readAfter } from '../chain.mjs';
import { BLEND_POOL, XLM } from '../known.mjs';

const { xdr, nativeToScVal } = sdk;
const contract = (n) => sdk.StrKey.encodeContract(Buffer.alloc(32, n));
const [ACCOUNT, VERIFIER, GUARD, STRANGER] = [contract(1), contract(2), contract(3), contract(4)];
const WASM = {
  [ACCOUNT]: '66349418de600dfcea1afc6562a7626b08f9479f6c2d3447fdd9dcac71ec32ee',
  [VERIFIER]: '4b3fa0b47712c2565490bb452857f207362ee52c8c8b60733170924985a971df',
  [GUARD]: 'd1b1cf479f7c6e78157f25ab51d996e2cdfad45173204bf669f31d577ec61038',
  [STRANGER]: '00'.repeat(32),
};
const symbol = (value) => xdr.ScVal.scvSymbol(value);
const u32 = (value) => nativeToScVal(value, { type: 'u32' });
const address = (value) => nativeToScVal(value, { type: 'address' });
const vec = (values) => xdr.ScVal.scvVec(values);
const struct = (fields) => xdr.ScVal.scvMap(Object.entries(fields).map(([key, val]) => new xdr.ScMapEntry({ key: symbol(key), val })));

const CLAIM = struct({
  allowed_request_types: vec([]), arg_count: u32(3), fn_name: symbol('claim'), pinned_to_account: vec([u32(0), u32(2)]), requests_arg: u32(0xffffffff),
});

const EXTERNAL = vec([symbol('External'), address(VERIFIER), xdr.ScVal.scvBytes(Buffer.alloc(32, 7))]);
const DELEGATED = vec([symbol('Delegated'), address(sdk.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 7)))]);

function rule(id, { target = null, policies = [], signer = EXTERNAL } = {}) {
  return struct({
    context_type: vec(target ? [symbol('CallContract'), address(target)] : [symbol('Default')]),
    id: u32(id), name: xdr.ScVal.scvString(`rule ${id}`), policies: vec(policies.map(address)), policy_ids: vec([]), signer_ids: vec([]),
    signers: vec([signer]), valid_until: xdr.ScVal.scvVoid(),
  });
}

function instance(owner, nextId) {
  const storage = owner === ACCOUNT ? [new xdr.ScMapEntry({ key: vec([symbol('NextId')]), val: u32(nextId) })] : null;
  return xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({
    executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.from(WASM[owner], 'hex')), storage,
  }));
}

const answer = (value) => ({ latestLedger: 50, results: [{ xdr: value.toXDR('base64') }] });

function server({ rules, nextId = 4, count = Object.keys(rules).length, guard = CLAIM, added = null, edited = rules }) {
  let current = rules;
  const counts = [count].flat();
  return {
    _simulateTransaction: async (transaction) => {
      const call = transaction.operations[0].func.invokeContract();
      if (call.functionName().toString() === 'get_context_rules_count') return answer(u32(counts.length > 1 ? counts.shift() : counts[0]));
      if (call.functionName().toString() === 'add_context_rule') { current = edited; return answer(added); }
      if (call.functionName().toString() === 'remove_context_rule') return answer(xdr.ScVal.scvVoid());
      const retval = current[call.args()[0].u32()];
      return retval ? answer(retval) : { latestLedger: 50, error: 'HostError: Error(Contract, #3000)\nEvent log' };
    },
    getLedgerEntries: async (...keys) => ({
      latestLedger: 50,
      entries: keys.map((key) => {
        const data = key.contractData();
        const owner = sdk.Address.fromScAddress(data.contract()).toString();
        const isInstance = data.key().switch().name === 'scvLedgerKeyContractInstance';
        const isGuard = !isInstance && data.key().vec()[0].sym().toString() === 'Functions';
        const value = isInstance ? WASM[owner] && instance(owner, nextId) : isGuard && guard && vec([guard]);
        return value && { key, val: { contractData: () => ({ val: () => value }) } };
      }).filter(Boolean).reverse(), // the network does not promise an order
    }),
  };
}

const rules = { 0: rule(0), 3: rule(3, { target: BLEND_POOL, policies: [GUARD] }) };

test('finds permissions behind a removed id, with their guard settings', async () => {
  const state = await readAccount(server({ rules }), sdk, ACCOUNT);
  assert.deepEqual(state.missing, []);
  assert.deepEqual(state.rules.map(({ id }) => id), [0, 3]);
  assert.equal(state.rules[1].signers[0].publicKey, '07'.repeat(32));
  const { kind, settings } = state.rules[1].policies[0];
  assert.equal(kind, 'call_guard');
  assert.deepEqual([settings[0].fn_name, settings[0].pinned_to_account], ['claim', [0, 2]]);
});

for (const [name, options, reason] of [
  ['a permission it could not find', { rules, count: 3 }, /2 of 3 permissions were found/],
  ['an account that changed meanwhile', { rules, count: [2, 3] }, /changed while it was being read/],
  ['guard settings it could not read', { rules, guard: null }, /settings of call_guard on permission 3/],
]) test(`says so about ${name}`, async () => assert.match((await readAccount(server(options), sdk, ACCOUNT)).missing.join('\n'), reason));

test('a delegated G account is recognised as the same key as its external form', async () => {
  const both = { 0: rule(0), 1: rule(1, { target: BLEND_POOL, signer: DELEGATED }) };
  const { rules: read } = await readAccount(server({ rules: both, nextId: 2 }), sdk, ACCOUNT);
  assert.equal(read[1].signers[0].publicKey, read[0].signers[0].publicKey);
});

test('an address that is not an account is refused', async () => {
  const other = { ...server({ rules }), _simulateTransaction: async () => ({ latestLedger: 50, error: 'HostError: Error(WasmVm, MissingValue)' }) };
  await assert.rejects(readAccount(other, sdk, BLEND_POOL), NotAnAccount);
});

test('a token is not an account, and the raw error is not shown', async () => {
  const token = { getLedgerEntries: async () => ({ latestLedger: 50, entries: [] }), _simulateTransaction: async () => ({ latestLedger: 50, error: 'HostError: Error(Value, InvalidInput)\n\nEvent log' }) };
  await assert.rejects(readAccount(token, sdk, XLM), NotAnAccount);
});

test('a rate-limited RPC (429) is retried, with a pause, instead of failing on the first answer', async () => {
  const base = server({ rules });
  let calls = 0;
  const flaky = {
    ...base,
    getLedgerEntries: async (...keys) => {
      if (keys.length > 1 || calls >= 4) return base.getLedgerEntries(...keys);
      calls += 1;
      if (calls <= 2) { const error = new Error('Request failed with status code 429'); error.response = { status: 429 }; throw error; }
      return base.getLedgerEntries(...keys);
    },
  };
  const started = Date.now();
  const state = await readAccount(flaky, sdk, ACCOUNT);
  assert.deepEqual(state.missing, []);
  assert.equal(calls, 4, 'the first read took all three tries; the next one succeeded on its first');
  assert.ok(Date.now() - started >= 1400, 'paused before both retries (500ms then 1000ms), not just the first');
});

test('a Retry-After header is honored instead of the default pause', async () => {
  const base = server({ rules });
  let calls = 0;
  const flaky = {
    ...base,
    getLedgerEntries: async (...keys) => {
      if (keys.length > 1 || calls >= 4) return base.getLedgerEntries(...keys);
      calls += 1;
      if (calls === 1) { const error = new Error('Request failed with status code 429'); error.response = { status: 429, headers: { 'retry-after': '2' } }; throw error; }
      return base.getLedgerEntries(...keys);
    },
  };
  const started = Date.now();
  await readAccount(flaky, sdk, ACCOUNT);
  const waited = Date.now() - started;
  assert.ok(waited >= 2000, `Retry-After: 2 means at least a 2s pause, not the default 500ms (waited ${waited}ms)`);
  assert.ok(waited < 2500, `the pause should not run far past what the header asked for (waited ${waited}ms)`);
});

test('a rate-limited RPC that never recovers is given up on after three tries, not retried forever', async () => {
  let calls = 0;
  const always429 = {
    ...server({ rules }),
    getLedgerEntries: async () => { calls += 1; const error = new Error('Request failed with status code 429'); error.response = { status: 429 }; throw error; },
  };
  await assert.rejects(readAccount(always429, sdk, ACCOUNT), /429/);
  assert.equal(calls, 3);
});

const install = (settings) => xdr.ScVal.scvMap(settings.map(([policy, value]) => new xdr.ScMapEntry({ key: address(policy), val: value })));
const add = (added, settings = []) => ({ account: ACCOUNT, fn: 'add_context_rule', args: [null, null, null, null, install(settings)].map((arg) => arg ?? xdr.ScVal.scvVoid()), added });
const after = ({ added, ...change }, options = {}) => readAfter(server({ rules, added, ...options }), sdk, change);

test('a permission that is not there yet is read from the call that would add it', async () => {
  const { id, after: state } = await after(add(rule(4, { target: BLEND_POOL, policies: [GUARD] }), [[GUARD, struct({ functions: vec([CLAIM]) })]]), { guard: CLAIM });
  assert.deepEqual([id, state.count, state.rules.map((item) => item.id), state.missing], [4, 3, [0, 3, 4], []]);
  assert.equal(state.rules[2].policies[0].settings[0].fn_name, 'claim');
});

test('removing a permission leaves the others as they are', async () => {
  const { after: state } = await after({ account: ACCOUNT, fn: 'remove_context_rule', args: [u32(3)] });
  assert.deepEqual([state.count, state.rules.map((item) => item.id), state.missing], [1, [0], []]);
});

for (const [name, change, options, reason] of [
  ['a policy it does not know is installed', add(rule(4, { target: BLEND_POOL, policies: [STRANGER] }), [[STRANGER, u32(1)]]), {}, /does when it is installed is not known/],
  ['a policy it does not know is removed', { account: ACCOUNT, fn: 'remove_context_rule', args: [u32(5)] }, { rules: { 0: rule(0), 5: rule(5, { target: BLEND_POOL, policies: [STRANGER] }) }, nextId: 6 }, /does when it is removed is not known/],
  ['a permission is added in between', add(rule(4)), { count: [2, 2, 3], edited: { ...rules, 1: rule(1) } }, /changed while the change was being previewed/],
  ['a policy is taken off in between, which leaves the count alone', add(rule(4)), { edited: { 0: rule(0), 3: rule(3, { target: BLEND_POOL }) } }, /changed while the change was being previewed/],
  ['the new permission gets an unexpected number', add(rule(9)), {}, /would be number 9, not 4/],
  ['the settings of a guard are not in the call', add(rule(4, { target: BLEND_POOL, policies: [GUARD] }), [[GUARD, struct({})]]), {}, /settings of call_guard on permission 4 could not be read/],
]) test(`a preview is incomplete when ${name}`, async () => assert.match((await after(change, options)).after.missing.join('\n'), reason));

test('a preview takes few round trips, since each one keeps a visitor waiting', async () => {
  const base = server({ rules, added: rule(4, { target: BLEND_POOL, policies: [GUARD] }) });
  const DELAY = 60;
  const slow = (method) => async (...args) => { await new Promise((resolve) => { setTimeout(resolve, DELAY); }); return base[method](...args); };
  const change = add(null, [[GUARD, struct({ functions: vec([CLAIM]) })]]);
  const started = Date.now();
  const { after: state } = await readAfter({ _simulateTransaction: slow('_simulateTransaction'), getLedgerEntries: slow('getLedgerEntries') }, sdk, change);
  assert.deepEqual(state.missing, []);
  assert.ok(Date.now() - started < DELAY * 8, `took ${((Date.now() - started) / DELAY).toFixed(1)} round trips`);
});

test('the ledgers are the oldest and the newest that answered', async () => {
  const base = server({ rules });
  let ledger = 90;
  const moving = { ...base, _simulateTransaction: async (transaction) => { ledger += 1; return { ...await base._simulateTransaction(transaction), latestLedger: ledger }; }, getLedgerEntries: async (...keys) => ({ ...await base.getLedgerEntries(...keys), latestLedger: 90 }) };
  assert.deepEqual((await readAccount(moving, sdk, ACCOUNT)).ledgers, { from: 90, to: ledger });
});

test('a network that fails while the preview asks again rejects the preview, and nothing else', async () => {
  const base = server({ rules, added: rule(4, { target: BLEND_POOL, policies: [STRANGER] }) });
  let failing = false;
  const cut = {
    // Slower than all three tries, so that the repeated questions fail while the new policy is still being read.
    getLedgerEntries: async (...keys) => { if (failing) await new Promise((resolve) => { setTimeout(resolve, 2500); }); return base.getLedgerEntries(...keys); },
    _simulateTransaction: async (transaction) => {
      if (failing) throw new Error('connection lost');
      failing = transaction.operations[0].func.invokeContract().functionName().toString() === 'add_context_rule';
      return base._simulateTransaction(transaction);
    },
  };
  await assert.rejects(readAfter(cut, sdk, add(null, [[STRANGER, u32(1)]])), /connection lost/);
});
