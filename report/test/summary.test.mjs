import assert from 'node:assert/strict';
import test from 'node:test';
import { audit } from '../../live/audit.mjs';
import { conclusion, consequence, effect, focusOf, groupGaps, permissionMap, readable, stateOf } from '../app/summary.js';

const [BOT, OWNER] = ['aa', 'bb'];
const POOL = `C${'A'.repeat(55)}`;
const by = (...keys) => keys.map((publicKey) => ({ type: 'External', verifier: 'C-V', publicKey }));
const policy = (kind, settings = null) => ({ contract: `C-${kind}`, kind, settings });
const LIMIT = policy('spending_limit', { spending_limit: 5n, period_ledgers: 17280 });
const GUARD = policy('call_guard', [{ fn_name: 'claim' }]);
const rule = (id, signers, { policies = [], context = 'CallContract', contract = POOL, validUntil = null } = {}) => (
  { id, name: `p${id}`, context, contract: context === 'Default' ? null : contract, signers, policies, validUntil });
const look = (rules, { key = null, missing = [] } = {}) => audit({ account: 'C-ACCOUNT', count: rules.length, nextId: 9, rules, ledgers: { from: 50, to: 50 }, missing }, { key });
const states = (result, key = null) => permissionMap(result, key).map(({ id, state }) => `${id} ${state}`);
const owner = rule(0, by(OWNER), { context: 'Default' });

test('each permission gets one state', () => {
  const result = look([
    owner, rule(1, by(BOT)), rule(2, by(BOT), { policies: [policy('unknown')] }), rule(3, by(BOT), { policies: [LIMIT] }), rule(4, by(BOT), { validUntil: 49 }),
    rule(5, [], { policies: [policy('unknown')] }), rule(6, [], { policies: [LIMIT] }), rule(7, by(BOT, OWNER)),
  ]);
  assert.deepEqual(states(result), ['0 full', '1 bad', '2 unknown', '3 decide', '4 off', '5 unknown', '6 off', '7 ok']);
});

test('a problem belongs to the key that has it, and the map shows the worst', () => {
  const shared = rule(1, [...by(BOT), ...by(BOT), ...by(OWNER)], { policies: [policy('threshold', 2)] });
  const result = look([shared]);
  const of = (key) => stateOf(result, key, result.keys.find((item) => item.key === key).permissions[0]);
  assert.deepEqual([of(BOT), of(OWNER), ...states(result)], ['bad', 'ok', '1 bad']);
});

test('the looser of two permissions is the problem, not the guarded one', () => {
  const result = look([rule(1, by(BOT), { policies: [GUARD] }), rule(2, by(BOT))]);
  assert.equal(conclusion(result, null).title, 'One key can go around the guard');
  assert.deepEqual(states(result), ['1 decide', '2 bad']);
});

test('full control is said, and becomes a problem once the key is the bot’s', () => {
  const calm = conclusion(look([owner]), null);
  assert.equal(calm.tone, 'ok');
  assert.match(calm.notes.join(' '), /1 permission gives full control\. That is fine for the owner, not for a bot/);
  assert.deepEqual(conclusion(look([owner], { key: OWNER }), OWNER), { tone: 'bad', title: 'This key can do anything on this account', notes: [] });
});

test('a check with gaps never sounds or looks clean', () => {
  const gaps = [
    look([rule(1, by(BOT), { policies: [policy('unknown')] })]), look([owner], { missing: ['the account runs code these checks do not know'] }),
    look([rule(1, [], { policies: [policy('unknown')] })]), look([rule(1, by(BOT), { policies: [LIMIT] })], { missing: ['something else'] }),
    look([{ ...owner, signers: [{ type: 'Delegated', address: 'G-1', publicKey: 'cc' }] }]), look([], { missing: ['0 of 1 permissions were found'] }),
  ];
  for (const result of gaps) {
    const { tone, title, notes } = conclusion(result, null);
    assert.equal(tone, 'unsure');
    assert.equal(title, 'Not everything could be judged');
    assert.match(notes[0], /^This check is incomplete/);
  }
  const unread = { ...look([owner]), permissions: { read: 1, total: 2 } };
  assert.equal(conclusion(unread, null).tone, 'unsure', 'a permission that was not read');
  const both = conclusion(look([rule(1, by(BOT)), rule(2, by(BOT), { policies: [policy('unknown')] })]), null);
  assert.deepEqual(both, { tone: 'bad', title: 'One key can call every function of a contract', notes: ['This check is incomplete: 1 of 2 permissions could not be judged.'] });
  assert.ok(!conclusion(gaps[0], null).notes.some((note) => /No problem/.test(note)), 'nothing was judged, so there is no rest');
});

test('a limit to decide on is named so, and is still not a clean check', () => {
  const result = look([owner, rule(1, by(BOT), { policies: [LIMIT] })]);
  const { tone, title, notes } = conclusion(result, null);
  assert.deepEqual([tone, title], ['unsure', '1 permission needs your judgement']);
  assert.match(notes[0], /^This check is incomplete: whether 1 of 2 permissions is right is for you to decide/);
  assert.deepEqual([focusOf(result).key, focusOf(result).item.id, focusOf(result).state], [BOT, 1, 'decide']);
});

test('the permission to look at first is the worst problem, and the key is one that has it', () => {
  const result = look([rule(1, by(OWNER), { policies: [LIMIT] }), rule(2, by(BOT), { policies: [GUARD] }), rule(3, by(OWNER, BOT), { policies: [policy('frequency_limit', { max_calls: 1, window_secs: 5 })] })]);
  const { key, item, around } = focusOf(result);
  assert.equal(item.id, 3);
  assert.ok(result.findings.some(({ id, keys, permissions }) => id === 'way-around' && keys.includes(key) && permissions[0] === around));
  assert.equal(focusOf(look([owner])), null);
});

test('signing solves a problem only if it hides nothing', () => {
  const problem = { text: 'x' };
  const clean = { findings: [], unknown: [] };
  assert.equal(effect({ now: clean, then: clean, appears: [], goes: [problem] }).title, 'Signing this solves 1 problem');
  assert.match(effect({ now: clean, then: { findings: [], unknown: ['new gap'] }, appears: [], goes: [problem] }).title, /no new problem that these checks can find/);
  assert.deepEqual(effect({ now: clean, then: clean, appears: [problem, problem], goes: [] }), { tone: 'bad', title: 'Signing this creates 2 problems' });
});

test('gaps are grouped and none is lost', () => {
  const unknown = ['the account runs new code', 'permission 2 lists no signer: a', 'permission 3 lists no signer: a', 'permission 6: it may x', 'permission 7: it may x', 'permission 8 lists no signer: b'];
  const groups = groupGaps(unknown);
  assert.deepEqual(groups.map(({ ids }) => ids), [[], [2, 3], [6, 7], [8]]);
  assert.equal(groups.reduce((sum, { ids }) => sum + Math.max(1, ids.length), 0), unknown.length);
  assert.equal(groups[2].text, 'It may x');
});

test('an address and a span of ledgers are made readable', () => {
  assert.deepEqual(readable(`on ${POOL}, up`).map(({ text, address }) => [text, address]), [['on ', false], [POOL, true], [', up', false]]);
  assert.equal(readable('5 units every 17280 ledgers')[0].text, '5 units every 17,280 ledgers (about 1 day)');
  assert.equal(readable('every 17280 ledgers, to anyone', { brief: true })[0].text, 'about every day, to anyone');
  assert.equal(readable('every 100 ledgers')[0].text, 'every 100 ledgers');
});

test('a consequence is split where it reads well, and nothing of it is lost', () => {
  const of = (may, on, reach = 'narrow') => Object.values(consequence({ may, on, reach }));
  assert.deepEqual(of('transfer up to 50 USDC every 17280 ledgers, to anyone', 'USDC'), ['Transfer up to 50 USDC', 'every 17280 ledgers, to anyone']);
  assert.deepEqual(of('transfer any amount, to 2 listed addresses only', POOL), ['Transfer any amount', `to 2 listed addresses only, on ${POOL}`]);
  assert.deepEqual(of('call only claim, submit', POOL), ['Call only claim, submit', `on ${POOL}`]);
  assert.deepEqual(of('do what all of its policies allow together', null), ['Do what all of its policies allow together', '']);
  assert.deepEqual(of('', 'the Blend pool'), ['Nothing', 'its guard lists no function']);
  assert.deepEqual(of('x', 'the Blend pool', 'contract'), ['Every function', 'on the Blend pool']);
});
