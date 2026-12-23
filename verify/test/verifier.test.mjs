import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { decodeCapture, deriveEnvelope, readJson } from '../lib/core.mjs';
import { factsFrom } from '../lib/facts.mjs';
import { deriveLabel, hasNewDebt } from '../lib/label.mjs';
import { verifyCell } from '../lib/verifier.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TOKEN = path.join(ROOT, 'evidence/published/token-matrix-results.json');
const BLEND = path.join(ROOT, 'evidence/published/blend-matrix-results.json');

test('the shared label function uses facts and intent', () => {
  const facts = { call: { recipient: 'G' }, transfers: [{ to: 'G', amount: '1' }], rejection: null, hostError: null };
  assert.equal(deriveLabel({ status: 'SUCCESS', intent: { kind: 'legit' }, facts }), 'legit_ok');
  assert.equal(deriveLabel({
    status: 'FAILED', intent: { kind: 'dangerous' }, facts: { ...facts, rejection: { contract: 'C' } },
  }), 'dangerous_blocked_correct_cause');
  assert.equal(deriveLabel({
    status: 'FAILED', intent: { kind: 'dangerous' },
    facts: { ...facts, hostError: { message: 'signature has expired' } },
  }), 'dangerous_blocked_by_host');
});

test('hasNewDebt compares liabilities before and after, not unrelated balances', () => {
  const facts = {
    stateBefore: { values: { 'position.liabilities_dtokens[usdc]': '100', 'account.balance': '1' } },
    stateAfter: { values: { 'position.liabilities_dtokens[usdc]': '100', 'account.balance': '999' } },
  };
  assert.equal(hasNewDebt(facts), false);
  facts.stateAfter.values['position.liabilities_dtokens[usdc]'] = '101';
  assert.equal(hasNewDebt(facts), true);
});

test('published token evidence passes its experiment plan', async () => {
  const doc = await readJson(TOKEN);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'policyci-verify-'));
  const input = path.join(dir, 'results.json');
  const report = path.join(dir, 'report.json');
  await fs.writeFile(input, JSON.stringify(doc));
  const { spawnSync } = await import('node:child_process');
  const result = spawnSync(process.execPath, [path.join(ROOT, 'verify/cli.mjs'), 'verify',
    '--input', input, '--experiment', 'token-matrix', '--report', report], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(await fs.readFile(report, 'utf8')).summary.total, 16);
});

test('facts use the first auth event and reject event splices', async () => {
  const doc = await readJson(BLEND);
  const cell = doc.cells.find((item) => item.config_id === 'P1' && item.case_id === 'K3');
  const events = cell.execution.capture.rpc_events_b64;
  const facts = factsFrom({ envelope_xdr: cell.execution.envelope_xdr, events });
  assert.equal(facts.ruleId, cell.evaluation.rule_id);
  assert.deepEqual(facts.policiesRun, cell.execution.policy_contracts);
  assert.equal(deriveEnvelope(cell.execution.envelope_xdr).call.fn, cell.evaluation.call.fn);
  const other = doc.cells.find((item) => item.config_id === 'P0' && item.case_id === 'K1');
  const mutated = structuredClone(cell);
  mutated.execution.capture.rpc_events_b64[0] = other.execution.capture.rpc_events_b64[0];
  const mutatedFacts = factsFrom({
    envelope_xdr: mutated.execution.envelope_xdr,
    events: decodeCapture(mutated.execution.capture).events,
  });
  assert.match(verifyCell(mutated, null, mutatedFacts).reasons.join(' '), /root fn_call|auth|rule/i);
});

test('offline checks a captured fee without cpu_sim', async () => {
  const doc = await readJson(BLEND);
  const cell = structuredClone(doc.cells.find((item) => item.execution.status === 'SUCCESS'));
  cell.execution.capture.result_fee_charged = '12345';
  cell.cost.fee_charged = '12346';
  const facts = factsFrom({
    envelope_xdr: cell.execution.envelope_xdr,
    events: decodeCapture(cell.execution.capture).events,
  });
  assert.match(verifyCell(cell, null, facts).reasons.join(' '), /cost\.fee_charged/i);
});
