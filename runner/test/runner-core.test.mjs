import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { verifyManifest } from '../lib/manifest.mjs';
import { deploymentPlan, loadConfig } from '../lib/config.mjs';
import { CASES, PREDICTIONS } from '../lib/results.mjs';
import { classify } from '../../verify/lib/classify.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('prebuilt manifest verifies every v0.8.0 WASM before deployment', async () => {
  const manifest = await verifyManifest(ROOT);
  assert.equal(Object.keys(manifest.files).length, 9);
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
