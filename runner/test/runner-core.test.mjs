import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { verifyManifest } from '../lib/manifest.mjs';
import { PREDICTIONS } from '../lib/results.mjs';
import { classify } from '../../verify/lib/classify.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('prebuilt manifest verifies every v0.8.0 WASM before deployment', async () => {
  const manifest = await verifyManifest(ROOT);
  assert.equal(Object.keys(manifest.files).length, 4);
});

test('runner predictions are fixed before execution and classifier remains the source of verdicts', () => {
  assert.equal(PREDICTIONS.K1.label, classify({ status: 'SUCCESS', intent: PREDICTIONS.K1.intent }));
  assert.equal(PREDICTIONS.K3.label, classify({ status: 'FAILED', error: { origin: 'policy' }, control: { same_signer: true }, intent: PREDICTIONS.K3.intent }));
});
