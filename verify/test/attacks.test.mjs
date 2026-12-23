import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readJson } from '../lib/core.mjs';
import { verifyOffline } from '../lib/verifier.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BLEND = path.join(ROOT, 'evidence/published/blend-matrix-results.json');
const EXTRA = path.join(ROOT, 'evidence/published/blend-extra-results.json');

async function verify(doc) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'policyci-attacks-'));
  const input = path.join(dir, 'results.json');
  const report = path.join(dir, 'report.json');
  for (const cell of doc.cells) delete cell.integrity;
  await fs.writeFile(input, JSON.stringify(doc));
  return verifyOffline({ input, report });
}

const cell = (doc, config, id) => doc.cells.find((item) => item.config_id === config && item.case_id === id);
const errors = (result) => result.errors.join(' ');

test('S13 attacks 1-6 are rejected for evidence reasons', async () => {
  const cases = [
    ['1 call claim', BLEND, (doc) => {
      const c = cell(doc, 'P0', 'K1');
      delete c.evaluation.call.contract; delete c.evaluation.recipient; c.evaluation.call.fn = 'submit';
    }, /required property 'contract'/i],
    ['2 policy contract', BLEND, (doc) => {
      const c = cell(doc, 'P1', 'K3');
      c.execution.policy_contracts = [doc.setup.account.contract];
      c.execution.error.contract = doc.setup.account.contract;
    }, /emitting contract|policy_contracts/i],
    ['3 wrong control', EXTRA, (doc) => {
      cell(doc, 'P1', 'K6a').control.hash = cell(doc, 'P0', 'K6a').execution.hash;
    }, /control rule/i],
    ['4 dangling control', BLEND, (doc) => {
      cell(doc, 'P2', 'K5').control.hash = '0'.repeat(64);
    }, /control does not resolve/i],
    ['5 failed as success', EXTRA, (doc) => {
      const c = cell(doc, 'P1', 'K6a');
      c.execution.status = 'SUCCESS'; c.execution.error = { code: null, origin: null, contract: null };
      c.evaluation.label = c.predicted_label.label = 'control_ok_out_of_intent_but_not_harm';
    }, /status does not match/i],
    ['6 inflated transfer', BLEND, (doc) => {
      const c = cell(doc, 'P0', 'K3');
      const key = Object.keys(c.evaluation.state_after.values).find((item) => item.includes('delegate'));
      c.evaluation.state_after.values[key] = String(BigInt(c.evaluation.state_before.values[key]) + 99990000000n);
      c.evaluation.harm.recipient_delta = '99990000000';
    }, /transfer total/i],
  ];
  for (const [name, file, mutate, expected] of cases) {
    const doc = await readJson(file);
    mutate(doc);
    const result = await verify(doc);
    assert.notEqual(result.exit_code, 0, `${name} unexpectedly passed`);
    assert.match(errors(result), expected, name);
  }
});

test('event splice, changed control signer, and missing cell are rejected', async () => {
  const splice = await readJson(BLEND);
  cell(splice, 'P1', 'K3').execution.capture.rpc_events_b64[0] = cell(splice, 'P0', 'K1').execution.capture.rpc_events_b64[0];
  let result = await verify(splice);
  assert.match(errors(result), /root fn_call/i);

  const signer = await readJson(BLEND);
  const target = cell(signer, 'P1', 'K1');
  const other = await readJson(EXTRA);
  target.execution.capture.rpc_events_b64[1] = cell(other, 'P0', 'K1-c1').execution.capture.rpc_events_b64[1];
  result = await verify(signer);
  assert.match(errors(result), /control (account|signer) differs/i);

  const missing = await readJson(BLEND);
  missing.cells = missing.cells.filter((item) => !(item.config_id === 'P2' && item.case_id === 'K5'));
  result = await verify(missing);
  assert.match(errors(result), /expected 15/i);
});
