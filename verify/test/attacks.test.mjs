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
const TOKEN = path.join(ROOT, 'evidence/published/token-matrix-results.json');
const pick = (doc, config, id) => doc.cells.find((cell) => cell.config_id === config && cell.case_id === id);

async function verify(doc, experiment) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'policyci-attacks-'));
  const input = path.join(dir, 'results.json');
  const report = path.join(dir, 'report.json');
  for (const cell of doc.cells || []) delete cell.integrity;
  await fs.writeFile(input, JSON.stringify(doc));
  return verifyOffline({ input, report, experiment });
}

const errors = (result) => result.errors.join(' ');

test('empty file, forged commit, forged fee, and forged cost table fail or stay irrelevant', async () => {
  const base = await readJson(BLEND);
  let result = await verify({}, 'blend-matrix');
  assert.notEqual(result.exit_code, 0);
  const commit = structuredClone(base); commit.run.commit = 'f'.repeat(40);
  result = await verify(commit, 'blend-matrix');
  assert.match(errors(result), /prediction commit|ancestor|commit/i);
  const fee = structuredClone(base); const feeCell = pick(fee, 'P0', 'K1');
  feeCell.execution.capture.result_fee_charged = '1';
  result = await verify(fee, 'blend-matrix');
  assert.match(errors(result), /fee_charged/i);
  const table = structuredClone(base); table.run.cost_summary = [{ metric: 'cpu_insn', value: -1 }];
  result = await verify(table, 'blend-matrix');
  assert.equal(result.exit_code, 0, errors(result));
});

test('one-event splice and whole-event splice are rejected', async () => {
  const one = await readJson(BLEND);
  pick(one, 'P1', 'K3').execution.capture.rpc_events_b64[0] = pick(one, 'P0', 'K1').execution.capture.rpc_events_b64[0];
  let result = await verify(one, 'blend-matrix');
  assert.match(errors(result), /root fn_call|auth|rule/i);
  const all = await readJson(BLEND);
  const target = pick(all, 'P1', 'K3');
  target.execution.capture.rpc_events_b64 = [...pick(all, 'P0', 'K1').execution.capture.rpc_events_b64];
  result = await verify(all, 'blend-matrix');
  assert.match(errors(result), /root fn_call|auth|rule|status/i);
});

test('changed signer, same-rule bypass control, missing and extra cells fail', async () => {
  const signer = await readJson(TOKEN);
  pick(signer, 'A', 'K1').execution.capture.rpc_events_b64[1] = pick(signer, 'C', 'K1').execution.capture.rpc_events_b64[1];
  let result = await verify(signer, 'token-matrix');
  assert.match(errors(result), /auth|account|signer|root/i);
  const bypass = await readJson(EXTRA);
  pick(bypass, 'P0', 'K7').control.hash = pick(bypass, 'P0', 'K1-c1').execution.hash;
  result = await verify(bypass, 'blend-extra');
  assert.match(errors(result), /rule|control/i);
  const missing = await readJson(BLEND);
  missing.cells = missing.cells.filter((cell) => !(cell.config_id === 'P2' && cell.case_id === 'K5'));
  result = await verify(missing, 'blend-matrix');
  assert.match(errors(result), /missing|expected 15/i);
  const extra = await readJson(BLEND);
  extra.cells.push(structuredClone(extra.cells[0]));
  result = await verify(extra, 'blend-matrix');
  assert.match(errors(result), /duplicate|not in|expected/i);
});

test('five blend-extra cells are intentionally rejected as control rule differs', async () => {
  const doc = await readJson(EXTRA);
  const cells = doc.cells.filter((cell) => ['P1', 'P2'].includes(cell.config_id) && cell.case_id === 'K6a');
  assert.equal(cells.length, 2);
  for (const cell of cells) cell.control.hash = pick(doc, 'P0', 'K6a').execution.hash;
  const result = await verify(doc, 'blend-extra');
  assert.notEqual(result.exit_code, 0);
  assert.ok(result.errors.filter((error) => /control rule differs/i.test(error)).length >= 2);
});
