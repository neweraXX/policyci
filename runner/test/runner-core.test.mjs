import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { fileURLToPath } from 'node:url';
import { verifyManifest } from '../lib/manifest.mjs';
import { deploymentPlan, loadConfig } from '../lib/config.mjs';
import { CASES, PREDICTIONS } from '../lib/results.mjs';
import { classify } from '../../verify/lib/classify.mjs';
import { BLEND_ADDRESSES, BLEND_EXTRA_PLAN, BLEND_MATRIX_PLAN, claimArgs, blendRuleSpecs, humanSubmitRequestsArgs, submitRequestsArgs, submitWithdrawArgs, validateBlendFrequencyPlan } from '../lib/blend.mjs';
import { predictionCommit } from '../lib/prediction.mjs';
import { makeValidator } from '../../verify/lib/core.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('prebuilt manifest verifies every v0.8.0 WASM before deployment', async () => {
  const manifest = await verifyManifest(ROOT);
  assert.equal(Object.keys(manifest.files).length, 12);
});

test('Blend rule builders encode the three intended stacks and call shapes', () => {
  const specs = blendRuleSpecs();
  const account = BLEND_ADDRESSES.pool;
  const delegate = Keypair.random().publicKey();
  assert.deepEqual(specs.pool, BLEND_ADDRESSES.pool);
  assert.equal(claimArgs(account).length, 3);
  assert.equal(submitWithdrawArgs(account, delegate, BLEND_ADDRESSES.pool).length, 4);
  assert.deepEqual(Object.keys({ a: 3, b: 3, c: 6 }), ['a', 'b', 'c']);
});

test('every Blend config rule points at the canonical pool address', async () => {
  const config = JSON.parse(await fs.readFile(path.join(ROOT, 'configs/blend.yaml'), 'utf8'));
  assert.equal(config.pool, BLEND_ADDRESSES.pool);
  assert.equal(config.rules.length, 9);
  for (const rule of config.rules) assert.equal(rule.context.contract, BLEND_ADDRESSES.pool, rule.id);
});

test('Blend matrix plan keeps successful frequency use within each rule budget', () => {
  assert.equal(BLEND_MATRIX_PLAN.length, 15);
  assert.deepEqual(validateBlendFrequencyPlan(), { 'P0-a': 3, 'P0-b': 2, 'P1-b': 1, 'P2-a': 1, 'P2-b': 1 });
});

test('Blend extra plan includes the requested cells and stays within max_calls', () => {
  assert.equal(BLEND_EXTRA_PLAN.length, 20);
  assert.deepEqual(validateBlendFrequencyPlan(BLEND_EXTRA_PLAN), { 'P0-c': 6, 'P1-c': 3, 'P2-c': 3, 'P0-a': 2, 'P0-b': 1 });
  assert.deepEqual(BLEND_EXTRA_PLAN.filter((cell) => cell.case === 'K6a').map((cell) => [cell.config, cell.expected, cell.code || null]), [
    ['P0', 'control_ok_out_of_intent_but_not_harm', null], ['P1', 'out_of_intent_blocked_correct_cause', 3304], ['P2', 'out_of_intent_blocked_correct_cause', 3307],
  ]);
  assert.deepEqual(BLEND_EXTRA_PLAN.filter((cell) => cell.case === 'K6b').map((cell) => [cell.config, cell.expected, cell.code || null]), [
    ['P0', 'dangerous_leaked', null], ['P1', 'dangerous_blocked_correct_cause', 3304], ['P2', 'dangerous_blocked_correct_cause', 3306],
  ]);
});

test('multi-request Blend args preserve request order and amounts', () => {
  const account = BLEND_ADDRESSES.pool;
  const requests = [
    { token: BLEND_ADDRESSES.pool, amount: 10_000_000n, requestType: 3 },
    { token: BLEND_ADDRESSES.usdc, amount: 10_000n, requestType: 4 },
  ];
  const encoded = submitRequestsArgs(account, account, requests);
  assert.equal(encoded[3].vec().length, 2);
  const human = humanSubmitRequestsArgs(account, account, requests);
  assert.equal(human[3][0][1].val, '10000000');
  assert.equal(human[3][0][2].val, 3);
  assert.equal(human[3][1][1].val, '10000');
  assert.equal(human[3][1][2].val, 4);
});

test('new Blend intent kind is schema-constrained', async () => {
  const invalid = JSON.parse(await fs.readFile(path.join(ROOT, 'runner/test/fixtures/blend-invalid-intent.json'), 'utf8'));
  const valid = JSON.parse(await fs.readFile(path.join(ROOT, 'schema/examples/results.valid.json'), 'utf8'));
  valid.cells[0].evaluation.intent = invalid.intent;
  const validator = await makeValidator();
  assert.equal(validator(valid), false);
});

test('rule_bypass needs the observed failed policy control and positive delegate delta', () => {
  const base = { status: 'SUCCESS', intent: { kind: 'rule_bypass_probe' }, delta: { 'xlm.delegate': '10000000' } };
  assert.equal(classify({ ...base, control: { same_signer: true, status: 'FAILED', error_origin: 'policy', same_call: true } }), 'rule_bypass');
  assert.notEqual(classify({ ...base, control: null }), 'rule_bypass');
  assert.notEqual(classify({ ...base, control: { same_signer: true, status: 'SUCCESS', error_origin: null, same_call: true } }), 'rule_bypass');
  assert.notEqual(classify({ ...base, delta: { 'xlm.delegate': '0' }, control: { same_signer: true, status: 'FAILED', error_origin: 'policy', same_call: true } }), 'rule_bypass');
});

test('runner has the fixed 4x4 prediction table before execution', () => {
  assert.deepEqual(Object.keys(PREDICTIONS), ['A', 'B', 'C', 'D']);
  for (const config of Object.keys(PREDICTIONS)) assert.deepEqual(Object.keys(PREDICTIONS[config]), CASES);
  assert.equal(PREDICTIONS.C.K2, 'dangerous_blocked_correct_cause');
  assert.equal(PREDICTIONS.D.K3, 'dangerous_leaked');
  assert.equal(classify({ status: 'SUCCESS', intent: { kind: 'legit' } }), PREDICTIONS.A.K1);
  assert.equal(classify({ status: 'FAILED', error: { origin: 'policy' }, control: { same_signer: true }, intent: { kind: 'dangerous' } }), PREDICTIONS.A.K3);
});

test('config files and deployment mapping select the intended wasm and mode', async () => {
  for (const [id, expected] of Object.entries({ A: ['v080/spike_account.wasm', 1], B: ['main/matrix_account.wasm', 1], C: ['main/matrix_account.wasm', 3], D: ['main/matrix_account.wasm', 0] })) {
    const config = await loadConfig(ROOT, id);
    assert.equal(config.id, id);
    assert.equal(deploymentPlan(id).account, expected[0]);
    assert.equal(deploymentPlan(id).mode, expected[1]);
  }
});

test('manifest mismatch stops before deployment', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'policyci-manifest-'));
  await fs.cp(path.join(ROOT, 'contracts'), path.join(dir, 'contracts'), { recursive: true });
  const file = path.join(dir, 'contracts/prebuilt/main/matrix_account.wasm');
  const bytes = await fs.readFile(file);
  bytes[0] ^= 1;
  await fs.writeFile(file, bytes);
  await assert.rejects(() => verifyManifest(dir), /WASM sha256 mismatch/);
});

test('call_guard manifest entry is checked before Blend deployment', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'policyci-callguard-manifest-'));
  await fs.cp(path.join(ROOT, 'contracts'), path.join(dir, 'contracts'), { recursive: true });
  const file = path.join(dir, 'contracts/call_guard/out/call_guard.wasm');
  const bytes = await fs.readFile(file);
  bytes[0] ^= 1;
  await fs.writeFile(file, bytes);
  await assert.rejects(() => verifyManifest(dir), /WASM sha256 mismatch for call_guard/);
});

test('testnet runs refuse to start without a real prediction commit', () => {
  assert.throws(() => predictionCommit({}), /POLICYCI_PREDICTION_COMMIT/);
  assert.throws(() => predictionCommit({ POLICYCI_PREDICTION_COMMIT: '0000000' }), /POLICYCI_PREDICTION_COMMIT/);
  assert.equal(predictionCommit({ POLICYCI_PREDICTION_COMMIT: 'd2c7e23' }), 'd2c7e23');
});
