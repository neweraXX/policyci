import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import * as sdk from '@stellar/stellar-sdk';
import { blendRuleSpecs } from '../../runner/lib/blend.mjs';
import { guardedPermission } from '../guard-rule.mjs';
import { BLEND_POOL } from '../known.mjs';

test('the example permission has the settings that were tested on testnet', async () => {
  const { verifier, policies } = JSON.parse(await fs.readFile(new URL('../accounts.json', import.meta.url), 'utf8'));
  const args = guardedPermission(sdk, {
    name: 'bot', pool: BLEND_POOL, botKey: sdk.Keypair.random().rawPublicKey(), verifier, callsPerHour: 1000,
    callGuard: policies.call_guard, rateLimit: policies.frequency_limit,
  });
  const specs = blendRuleSpecs();
  const settings = new Map(args[4].map().map((entry) => [sdk.scValToNative(entry.key()), entry.val().toXDR('base64')]));
  assert.equal(settings.get(policies.call_guard), specs.guard([specs.claim(), specs.submit()]).toXDR('base64'));
  assert.equal(settings.get(policies.frequency_limit), specs.frequency(1000).toXDR('base64'));
});
