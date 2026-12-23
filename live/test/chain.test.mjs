// Reads a small account from a server that answers like Soroban RPC, with one permission removed in the middle.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as sdk from '@stellar/stellar-sdk';
import { NotAnAccount, readAccount } from '../chain.mjs';
import { BLEND_POOL } from '../known.mjs';

const { xdr, nativeToScVal } = sdk;
const contract = (n) => sdk.StrKey.encodeContract(Buffer.alloc(32, n));
const [ACCOUNT, VERIFIER, GUARD] = [contract(1), contract(2), contract(3)];
const WASM = {
  [ACCOUNT]: '66349418de600dfcea1afc6562a7626b08f9479f6c2d3447fdd9dcac71ec32ee',
  [VERIFIER]: '4b3fa0b47712c2565490bb452857f207362ee52c8c8b60733170924985a971df',
  [GUARD]: 'd1b1cf479f7c6e78157f25ab51d996e2cdfad45173204bf669f31d577ec61038',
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

const answer = (value) => ({ results: [{ xdr: value.toXDR('base64') }] });

function server({ rules, nextId = 4, count = Object.keys(rules).length, guard = CLAIM }) {
  const counts = [count].flat();
  return {
    getLatestLedger: async () => ({ sequence: 50 }),
    _simulateTransaction: async (transaction) => {
      const call = transaction.operations[0].func.invokeContract();
      if (call.functionName().toString() === 'get_context_rules_count') return answer(u32(counts.length > 1 ? counts.shift() : counts[0]));
      const retval = rules[call.args()[0].u32()];
      return retval ? answer(retval) : { error: 'HostError: Error(Contract, #3000)\nEvent log' };
    },
    getLedgerEntries: async (key) => {
      const data = key.contractData();
      const owner = sdk.Address.fromScAddress(data.contract()).toString();
      const isInstance = data.key().switch().name === 'scvLedgerKeyContractInstance';
      const value = isInstance ? instance(owner, nextId) : guard && vec([guard]);
      return { entries: value ? [{ val: { contractData: () => ({ val: () => value }) } }] : [] };
    },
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
  const other = { ...server({ rules }), _simulateTransaction: async () => ({ error: 'HostError: Error(WasmVm, MissingValue)' }) };
  await assert.rejects(readAccount(other, sdk, BLEND_POOL), NotAnAccount);
});
