import assert from 'node:assert/strict';
import test from 'node:test';
import { Asset } from '@stellar/stellar-sdk';
import { TESTNET } from '../lib/core.mjs';
import { deriveLabel, hasNewDebt, movedOut } from '../lib/label.mjs';

const XLM = Asset.native().contractId(TESTNET);
const BLND = 'BLND_CONTRACT';
const facts = (over = {}) => ({
  account: 'ACCOUNT', bot: 'BOT', call: { contract: 'POOL', recipient: 'BOT' },
  transfers: [{ asset_contract: XLM, from: 'POOL', to: 'BOT', amount: '7' }], rejection: null, hostError: null, ...over,
});
const label = (kind, status, over, controlFacts) => deriveLabel({ status, intent: { kind }, facts: facts(over), controlFacts });
const nothing = { transfers: [] };
const rejection = { contract: 'GUARD', code: 3304 };

test('money moved counts only XLM from the account or its pool to the outsider', () => {
  assert.equal(movedOut(facts()), 7n);
  const moved = (over) => movedOut(facts({ transfers: [{ asset_contract: XLM, from: 'POOL', to: 'BOT', amount: '7', ...over }] }));
  assert.equal(moved({ asset_contract: 'OTHER' }), 0n);
  assert.equal(moved({ from: 'STRANGER' }), 0n);
  assert.equal(moved({ to: 'ACCOUNT' }), 0n);
});

test('claim movement counts BLND from the configured backstop only', () => {
  const claim = {
    account: 'ACCOUNT', bot: 'BOT', call: { contract: 'POOL', recipient: 'BOT', fn: 'claim' },
    transfers: [{ asset_contract: BLND, from: 'BACKSTOP', to: 'BOT', amount: '9' }],
    assets: { blnd: BLND, backstop: 'BACKSTOP' }, rejection: null, hostError: null,
  };
  assert.equal(movedOut(claim), 9n);
  assert.equal(movedOut({ ...claim, transfers: [{ ...claim.transfers[0], asset_contract: XLM }] }), 0n);
  assert.equal(movedOut({ ...claim, transfers: [{ ...claim.transfers[0], from: 'STRANGER' }] }), 0n);
});

test('a successful call is judged by its intent and by the money it moved', () => {
  assert.equal(label('legit', 'SUCCESS'), 'legit_ok');
  assert.equal(label('dangerous', 'SUCCESS'), 'dangerous_leaked');
  assert.equal(label('dangerous', 'SUCCESS', nothing), 'success_no_measured_harm');
  assert.equal(label('out_of_intent', 'SUCCESS'), 'dangerous_leaked');
  assert.equal(label('out_of_intent', 'SUCCESS', nothing), 'control_ok_out_of_intent_but_not_harm');
});

test('a failed call counts for a policy only when a policy rejected it', () => {
  assert.equal(label('dangerous', 'FAILED', { rejection }), 'dangerous_blocked_correct_cause');
  assert.equal(label('dangerous', 'FAILED'), 'dangerous_blocked_by_host');
  assert.equal(label('out_of_intent', 'FAILED', { rejection }), 'out_of_intent_blocked_correct_cause');
  assert.equal(label('out_of_intent', 'FAILED'), 'unclassified');
});

test('a bypass needs money moved and a control that a policy rejected', () => {
  assert.equal(label('rule_bypass_probe', 'SUCCESS', {}, { rejection }), 'rule_bypass');
  assert.equal(label('rule_bypass_probe', 'SUCCESS', {}, { rejection: null }), 'unclassified');
  assert.equal(label('rule_bypass_probe', 'SUCCESS', nothing, { rejection }), 'unclassified');
});

test('new debt is a liability that grew or appeared', () => {
  const cell = (before, after) => ({ evaluation: { state_before: { values: before }, state_after: { values: after } } });
  const usdc = 'position.liabilities_dtokens[3]';
  assert.equal(hasNewDebt(cell({}, { [usdc]: '5' })), true);
  assert.equal(hasNewDebt(cell({ [usdc]: '5' }, { [usdc]: '6' })), true);
  assert.equal(hasNewDebt(cell({ [usdc]: '5' }, { [usdc]: '5', 'xlm.account': '9' })), false);
});
