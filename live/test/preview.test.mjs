import assert from 'node:assert/strict';
import test from 'node:test';
import * as sdk from '@stellar/stellar-sdk';
import { changeIn, difference, NotAChange } from '../preview.mjs';

const { Account, Asset, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal } = sdk;
const ACCOUNT = 'CCJZLX5G2VJXPREITPYT3BB5SZQX6QSWCADNL3MIUTWLFHWPAL6CWWDE';
const source = Keypair.random().publicKey();
const call = (fn, ...args) => Operation.invokeContractFunction({ contract: ACCOUNT, function: fn, args });
function encode(...operations) {
  const builder = new TransactionBuilder(new Account(source, '0'), { fee: '100', networkPassphrase: Networks.TESTNET });
  for (const operation of operations) builder.addOperation(operation);
  return builder.setTimeout(0).build().toXDR();
}
const remove = call('remove_context_rule', nativeToScVal(3, { type: 'u32' }));

test('a permission change is found, also with line breaks in the text', () => {
  const encoded = encode(remove);
  const change = changeIn(sdk, `${encoded.slice(0, 40)}\n ${encoded.slice(40)}\n`);
  assert.deepEqual([change.account, change.fn, sdk.scValToNative(change.args[0])], [ACCOUNT, 'remove_context_rule', 3]);
});

for (const [name, encoded, reason] of [
  ['text that is no transaction', 'hello', /not a transaction/],
  ['a payment', encode(Operation.payment({ destination: source, asset: Asset.native(), amount: '1' })), /not a single contract call/],
  ['a second operation next to the change', encode(remove, Operation.payment({ destination: source, asset: Asset.native(), amount: '1' })), /not a single contract call/],
  ['a change it does not understand', encode(call('add_signer')), /calls add_signer; only/],
  ['a change wrapped in execute', encode(call('execute')), /calls execute; only/],
]) test(`refuses ${name}, so nothing goes unjudged`, () => assert.throws(() => changeIn(sdk, encoded), (error) => error instanceof NotAChange && reason.test(error.message)));

test('a guard next to an open permission neither creates nor solves a problem', () => {
  const open = { id: 'any-function', permissions: [1], text: 'open' };
  const around = { id: 'way-around', permissions: [2, 1], text: 'guarded, but' };
  assert.deepEqual(difference([open], [around]), { appears: [], goes: [] });
  assert.deepEqual(difference([], [around]), { appears: [around], goes: [] });
  assert.deepEqual(difference([open], []), { appears: [], goes: [open] });
});
