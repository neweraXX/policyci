import assert from 'node:assert/strict';
import test from 'node:test';
import { audit } from '../audit.mjs';
import { BLEND_POOL, XLM } from '../known.mjs';

const ACCOUNT = 'C-ACCOUNT';
const BOT = { type: 'External', verifier: 'C-VERIFIER', publicKey: 'b0' };
const OWNER = { type: 'External', verifier: 'C-VERIFIER', publicKey: 'a0' };
const BOT_AS_ACCOUNT = { type: 'Delegated', address: 'G-BOT', publicKey: 'b0' };
const NONE = 0xffffffff;

const claim = { fn_name: 'claim', arg_count: 3, pinned_to_account: [0, 2], requests_arg: NONE, allowed_request_types: [] };
const submit = { fn_name: 'submit', arg_count: 4, pinned_to_account: [0, 1, 2], requests_arg: 3, allowed_request_types: [3] };
const guard = (...functions) => ({ contract: 'C-GUARD', kind: 'call_guard', settings: functions });
const rate = { contract: 'C-RATE', kind: 'frequency_limit', settings: { max_calls: 3, window_secs: 3600n } };
const spending = { contract: 'C-LIMIT', kind: 'spending_limit', settings: { spending_limit: 1000000000n, period_ledgers: 17280 } };
const stranger = { contract: 'C-STRANGER', kind: 'unknown', settings: null };

const rule = (id, policies, over = {}) => ({
  id, name: `p${id}`, context: 'CallContract', contract: BLEND_POOL, signers: [BOT], policies, validUntil: null, ...over,
});
const everything = (id, signer = OWNER) => rule(id, [], { context: 'Default', contract: null, signers: [signer] });

function check(rules, { key, missing = [] } = {}) {
  return audit({ account: ACCOUNT, ledgers: { from: 100, to: 101 }, count: rules.length, rules, missing }, { key });
}
const found = (rules, options) => check(rules, options).findings.map(({ id, permissions }) => [id, ...permissions]);

test('a guarded bot next to an owner key is clean and complete', () => {
  const result = check([everything(0), rule(1, [rate, guard(claim, submit)])]);
  assert.deepEqual([result.findings, result.unknown], [[], []]);
  assert.equal(result.keys[1].permissions[0].may, 'claim rewards, paid to this account only; withdraw its deposit, to this account only');
});

test('a rate limit alone leaves the whole contract open', () => {
  assert.deepEqual(found([rule(1, [rate])]), [['any-function', 1]]);
  assert.deepEqual(found([rule(1, [])]), [['any-function', 1]]);
});

test('a looser permission of the same key is a way around the guard', () => {
  assert.deepEqual(found([rule(1, [rate]), rule(2, [guard(claim)])]), [['way-around', 2, 1]]);
  assert.deepEqual(found([rule(1, [guard(claim)]), rule(2, [guard(claim, submit)])]), [], 'two guarded permissions');
  assert.deepEqual(found([rule(1, [rate], { signers: [OWNER] }), rule(2, [guard(claim)])]), [['any-function', 1]], 'another key');
  assert.deepEqual(found([rule(1, [rate], { contract: 'C-OTHER' }), rule(2, [guard(claim)])]), [['any-function', 1]], 'another contract');
});

test('one private key is followed through every form in which it can sign', () => {
  for (const twin of [{ ...BOT, verifier: 'C-OTHER-VERIFIER' }, BOT_AS_ACCOUNT]) {
    const rules = [rule(1, [guard(claim)]), rule(2, [], { signers: [twin] })];
    assert.deepEqual(found(rules, { key: BOT.publicKey }), [['way-around', 1, 2]]);
  }
});

test('a delegated signer leaves the answer incomplete: its own keys were not read', () => {
  const result = check([rule(1, [guard(claim)], { signers: [BOT_AS_ACCOUNT] })], { key: 'some other key' });
  assert.match(result.unknown.join('\n'), /accepts the account G-BOT/);
});

test('policies that limit calls together are not judged one by one', () => {
  const second = { ...guard({ ...claim, pinned_to_account: [0] }), contract: 'C-GUARD-2' };
  for (const policies of [[guard(claim), second], [second, guard(claim)], [guard(claim), spending]]) {
    const result = check([rule(1, policies)]);
    assert.deepEqual(result.findings, []);
    assert.match(result.unknown.join('\n'), /do not combine those policies/);
  }
});

test('full control is a finding only for the key that was asked about', () => {
  assert.deepEqual(found([everything(0)]), []);
  assert.deepEqual(found([everything(0)], { key: OWNER.publicKey }), [['any-function', 0]]);
  assert.deepEqual(found([everything(0, BOT), rule(1, [guard(claim)])], { key: BOT.publicKey }), [['way-around', 1, 0]]);
  assert.deepEqual(found([rule(1, [rate], { contract: ACCOUNT })], { key: BOT.publicKey }), [['any-function', 1]], 'the account itself');
});

for (const [name, weak] of Object.entries({
  'claim without its recipient pinned': { ...claim, pinned_to_account: [0] },
  'submit without its recipient pinned': { ...submit, pinned_to_account: [0, 1] },
  'submit that also allows borrowing': { ...submit, allowed_request_types: [3, 4] },
  'submit whose requests are not checked': { ...submit, requests_arg: NONE, allowed_request_types: [] },
})) test(`weak guard: ${name}`, () => assert.deepEqual(found([rule(1, [guard(weak)])]), [['weak-guard', 1]]));

test('the order of pinned positions does not matter', () => {
  assert.deepEqual(found([rule(1, [guard({ ...submit, pinned_to_account: [2, 0, 1] })])]), []);
  assert.deepEqual(found([rule(1, [guard({ ...submit, allowed_request_types: [3, 3] })])]), [], 'nor does repeating a type');
});

test('two signers are both needed only while the permission has no policy', () => {
  const both = { signers: [BOT, OWNER] };
  assert.deepEqual(found([rule(1, [], both)]), []);
  assert.equal(check([rule(1, [], both)]).keys[0].permissions[0].alone, false);
  assert.deepEqual(found([rule(1, [guard(claim)], both)], { key: BOT.publicKey }), [['one-signer-is-enough', 1]]);
});

test('a threshold policy says how many signers are needed', () => {
  const threshold = (settings) => ({ contract: 'C-THRESHOLD', kind: 'threshold', settings });
  const three = { signers: [BOT, OWNER, { ...OWNER, publicKey: 'c0' }] };
  const permission = (settings, more = []) => check([rule(1, [threshold(settings), ...more], three)]).keys[0].permissions[0];
  assert.deepEqual([permission(2).needed, permission(2).alone], [2, false]);
  assert.deepEqual(found([rule(1, [threshold(2)], three)]), []);
  assert.deepEqual(found([rule(1, [threshold(2), rate], three)]), [], 'a rate limit next to it takes nothing away');
  assert.deepEqual(found([rule(1, [threshold(1)], three)]), [['any-function', 1]], 'one of three was chosen, not a surprise');
  assert.deepEqual(found([rule(1, [threshold(1), guard(claim)], three)]), []);
});

test('one key listed twice counts as one person', () => {
  const twice = [BOT, { ...BOT, verifier: 'C-OTHER-VERIFIER' }];
  const threshold = { contract: 'C-THRESHOLD', kind: 'threshold', settings: 2 };
  assert.deepEqual(found([rule(1, [threshold], { signers: twice })]), [['any-function', 1], ['one-signer-is-enough', 1]]);
  assert.deepEqual(found([rule(1, [], { signers: twice })]), [['any-function', 1], ['one-signer-is-enough', 1]]);
  assert.deepEqual(found([rule(1, [threshold], { context: 'Default', contract: null, signers: twice })]), [['one-signer-is-enough', 1]]);
  assert.deepEqual(found([rule(1, [{ ...threshold, settings: 3 }], { signers: [...twice, OWNER] })]), [], 'the owner is still needed');
});

test('an expired permission is listed but not reported', () => {
  const result = check([rule(1, [rate], { validUntil: 99 })]);
  assert.deepEqual(result.findings, []);
  assert.equal(result.keys[0].permissions[0].expired, true);
  assert.deepEqual(found([rule(1, [rate], { validUntil: 100 })]), [['any-function', 1]], 'valid through its last ledger, and reported when it ran out during the reading (100 to 101)');
});

test('what cannot be judged is said, never passed over', () => {
  const unknown = (rules, options) => check(rules, options).unknown.join('\n');
  assert.match(unknown([rule(1, [stranger])]), /policy unknown to these checks/);
  assert.match(unknown([rule(1, [guard(claim)], { contract: 'C-OTHER' })]), /no rule for what its guard should pin/);
  assert.match(unknown([rule(1, [guard(claim, { ...claim, fn_name: 'gulp' })])]), /no rule for gulp/);
  assert.match(unknown([rule(1, [spending], { contract: XLM })]), /up to 100 XLM every 17280 ledgers, to anyone/);
  assert.match(unknown([rule(1, [], { context: 'CreateContract', contract: null })]), /deployments/);
  assert.match(unknown([rule(1, [guard(claim)])], { missing: ['9 of 10 permissions were found'] }), /9 of 10/);
});

test('a problem and a gap are both reported', () => {
  const result = check([rule(1, [rate]), rule(2, [stranger], { contract: 'C-OTHER' })]);
  assert.equal(result.findings.length, 1);
  assert.equal(result.unknown.length, 1);
});

test('two keys that share a permission give one finding that names both', () => {
  const { findings } = check([rule(1, [rate], { signers: [BOT, OWNER] })]);
  assert.ok(findings.length > 0);
  assert.equal(new Set(findings.map(({ text }) => text)).size, findings.length);
  for (const { keys } of findings) assert.equal(keys.length, 2);
});

test('the answer says for each permission why it was not judged, and names the ones without a signer', () => {
  const result = check([rule(1, [rate]), rule(2, [stranger]), rule(3, [stranger], { signers: [] }), rule(4, [rate], { signers: [] })]);
  assert.deepEqual(result.keys[0].permissions.map(({ unjudged }) => unjudged), [null, 'these checks cannot judge that']);
  assert.deepEqual(result.signerless.map(({ id, open }) => [id, open]), [[3, true], [4, false]]);
});

test('a permission without a signer is never passed over when its policy is unknown', () => {
  const open = rule(2, [stranger], { signers: [] });
  for (const options of [{}, { key: BOT.publicKey }]) assert.match(check([rule(1, [guard(claim)]), open], options).unknown.join('\n'), /permission 2 lists no signer/);
  assert.deepEqual(check([rule(1, [guard(claim)]), rule(2, [rate], { signers: [] })]).unknown, [], 'known policies refuse a call nobody signed');
});
