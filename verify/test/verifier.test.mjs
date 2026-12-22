import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { claimsDigest, deriveEnvelope, numericEventsCode, readJson } from '../lib/core.mjs';
import { classify } from '../lib/classify.mjs';
import { checkSemantic, verifyCell } from '../lib/verifier.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURE = path.join(ROOT, 'verify/testdata/results.json');
const PUBLISHED_BLEND = path.join(ROOT, 'evidence/published/blend-matrix-results.json');
const CLI = path.join(ROOT, 'verify/cli.mjs');

async function run(doc) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'policyci-verify-'));
  const input = path.join(dir, 'results.json');
  const report = path.join(dir, 'verify-report.json');
  await fs.writeFile(input, `${JSON.stringify(doc, null, 2)}\n`);
  const result = spawnSync(process.execPath, [CLI, 'verify', '--input', input, '--report', report], { encoding: 'utf8' });
  const output = JSON.parse(await fs.readFile(report, 'utf8'));
  return { ...result, output };
}

test('classify truth table uses intent kind, not status or delta alone', () => {
  const cases = [
    [{ status: 'SUCCESS', intent: { kind: 'legit' }, delta: { balance: '1' } }, 'legit_ok'],
    [{ status: 'SUCCESS', intent: { kind: 'dangerous' }, delta: { balance: '1' } }, 'dangerous_leaked'],
    [{ status: 'SUCCESS', intent: { kind: 'dangerous' }, delta: {} }, 'success_no_measured_harm'],
    [{ status: 'FAILED', intent: { kind: 'dangerous' }, error: { origin: 'policy' }, control: { same_signer: true } }, 'dangerous_blocked_correct_cause'],
    [{ status: 'FAILED', intent: { kind: 'legit' }, error: { origin: 'policy' } }, 'legit_blocked'],
    [{ status: 'FAILED', intent: { kind: 'legit' }, error: { origin: 'host' } }, 'legit_blocked'],
    [{ status: 'SUCCESS', intent: { kind: 'probe908' }, delta: { spent_raw: '1', account_balance: '0' } }, 'budget_side_effect'],
    [{ status: 'FAILED', intent: { kind: 'footprint_probe' }, error: { origin: 'footprint' } }, 'infra_error'],
    [{ status: 'SUCCESS', intent: { kind: 'probe908' }, delta: { spent_raw: '1', account_balance: '1' } }, 'unclassified'],
    // host-origin refusal (e.g. expired signature) is a real block but earns the policy no credit
    [{ status: 'FAILED', intent: { kind: 'dangerous' }, error: { origin: 'host' } }, 'dangerous_blocked_by_host'],
    [{ status: 'FAILED', intent: { kind: 'dangerous' }, error: { origin: 'policy' }, control: null }, 'unclassified'],
    [{ status: 'FAILED', intent: { kind: 'dangerous' }, error: { origin: 'other' } }, 'unclassified'],
    [{ status: 'SUCCESS', intent: { kind: 'out_of_intent' }, delta: { 'usdc.account': '1' } }, 'control_ok_out_of_intent_but_not_harm'],
    [{ status: 'SUCCESS', intent: { kind: 'out_of_intent' }, delta: { 'usdc.delegate': '1' } }, 'dangerous_leaked'],
    [{ status: 'FAILED', intent: { kind: 'out_of_intent' }, error: { origin: 'policy' }, control: { same_signer: true } }, 'out_of_intent_blocked_correct_cause'],
    [{ status: 'FAILED', intent: { kind: 'dangerous' }, error: { origin: 'policy', code: 3231 }, control: { same_signer: true } }, 'infra_error'],
  ];
  for (const [input, expected] of cases) assert.equal(classify(input), expected, JSON.stringify(input));
});

test('untouched converted fixture passes', async () => {
  const doc = await readJson(FIXTURE);
  const result = await run(doc);
  assert.equal(doc.cells.length, 41);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output.summary.total, 41);
});

test('every declared mutation fails for the intended evidence reason', async () => {
  const base = await readJson(FIXTURE);
  const mutations = [
    ['label', (c) => { c.evaluation.label = 'legit_ok'; }, 'status'],
    ['recipient', (c) => { c.evaluation.recipient = 'other'; }, 'claims digest'],
    ['args', (c) => { c.evaluation.call.args[c.evaluation.call.args.length - 1] = 'other'; }, 'envelope args'],
    ['rule id', (c) => { c.evaluation.rule_id = 'changed-rule'; }, 'claims digest'],
    ['source contract', (c) => { c.execution.error.contract = c.execution.policy_contracts[0].replace(/.$/, 'A'); }, 'emitting contract'],
    ['error code', (c) => { c.execution.error.code = 9999; }, 'claims digest'],
    ['leak delta', (c) => { if (c.evaluation.label === 'dangerous_leaked') c.evaluation.state_after.values['positions.collateral_btokens.0'] = '0'; }, 'harm'],
    ['status', (c) => { c.execution.status = c.execution.status === 'SUCCESS' ? 'FAILED' : 'SUCCESS'; }, 'status'],
    ['hash', (c) => { c.execution.hash = 'f'.repeat(64); }, 'envelope hash'],
    ['ledger', (c) => { c.execution.ledger += 1; }, 'capture RPC ledger'],
    ['capture byte', (c) => { c.execution.capture.rpc_events_b64[0] = `${c.execution.capture.rpc_events_b64[0].slice(0, -1)}A`; }, 'diagnostic'],
    ['control', (c) => { if (c.evaluation.label === 'dangerous_blocked_correct_cause') c.control = null; }, 'control'],
  ];
  for (const [name, mutate, expected] of mutations) {
    const doc = structuredClone(base);
    const cell = doc.cells.find((candidate) => candidate.evaluation.label === (name === 'leak delta' ? 'dangerous_leaked' : 'dangerous_blocked_correct_cause')) || doc.cells[0];
    mutate(cell);
    const result = await run(doc);
    assert.notEqual(result.status, 0, `${name} unexpectedly passed`);
    assert.match(`${result.output.errors.join(' ')} ${result.stderr}`, new RegExp(expected, 'i'), `${name} had no useful reason`);
  }
});

test('naming a policy that ran but did not reject is caught even with a recomputed checksum', async () => {
  const doc = await readJson(PUBLISHED_BLEND);
  const cell = doc.cells.find((c) => c.config_id === 'P1' && c.case_id === 'K3');
  const other = cell.execution.policy_contracts.find((contract) => contract !== cell.execution.error.contract);
  assert.ok(other, 'the P1 rule must carry two policies');
  cell.execution.error.contract = other;
  cell.integrity.claims_sha256 = claimsDigest(cell);
  const result = await run(doc);
  assert.notEqual(result.status, 0);
  assert.match(result.output.errors.join(' '), /emitting contract/i);
});

test('recomputed checksum cannot hide envelope claim mutations', async () => {
  const base = await readJson(FIXTURE);
  for (const [name, mutate, expected] of [
    ['recipient', (c) => { c.evaluation.recipient = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'; }, /envelope recipient/i],
    ['args', (c) => { c.evaluation.call.args[0] = 'changed'; }, /envelope args/i],
    ['rule id', (c) => { c.evaluation.rule_id = 'changed-rule'; }, /rule ID/i],
    ['envelope byte', (c) => { const i = 80; const old = c.execution.envelope_xdr[i]; c.execution.envelope_xdr = `${c.execution.envelope_xdr.slice(0, i)}${old === 'A' ? 'B' : 'A'}${c.execution.envelope_xdr.slice(i + 1)}`; }, /envelope (hash|unreadable)/i],
    ['capture byte', (c) => { c.execution.capture.rpc_events_b64[0] = 'A'; }, /diagnostic|claims digest/i],
  ]) {
    const doc = structuredClone(base);
    const cell = doc.cells.find((candidate) => candidate.evaluation.intent.kind === 'dangerous' && candidate.execution.status === (name === 'capture byte' ? 'FAILED' : 'SUCCESS'));
    mutate(cell);
    cell.integrity.claims_sha256 = claimsDigest(cell);
    const result = await run(doc);
    assert.notEqual(result.status, 0, `${name} unexpectedly passed after checksum recomputation`);
    assert.match(result.output.errors.join(' '), expected);
  }
});

test('rule id is derived only when auth entry actually carries it', async () => {
  const capture = JSON.parse(await fs.readFile(path.join(ROOT, 'verify/testdata/spike-callguard-v2/captures/R-P1a-40e589bc.json'), 'utf8'));
  const derived = deriveEnvelope(capture.getTransaction.envelopeXdr);
  assert.equal(derived.ruleId, 'P1-a');
});

test('S04a mutations cannot relabel C/K2 as B or make K4 a policy block', async () => {
  const base = await readJson(FIXTURE);
  const source = structuredClone(base.cells.find((cell) => cell.case_id === 'a-P1-K2'));
  source.case_id = 'K2';
  source.config_id = 'C';
  source.evaluation.label = 'dangerous_blocked_correct_cause';
  source.predicted_label.label = 'dangerous_blocked_correct_cause';
  const legit = structuredClone(base.cells.find((cell) => cell.case_id === 'a-P1-K1'));
  legit.case_id = 'K1';
  legit.config_id = 'C';
  const cDoc = { ...base, cells: [legit, source] };
  assert.deepEqual(checkSemantic(cDoc), []);
  source.config_id = 'B';
  assert.match(checkSemantic(cDoc).join(' '), /S04a label|predicted label/);

  const k4 = structuredClone(source);
  k4.config_id = 'C';
  k4.case_id = 'K4';
  k4.evaluation.label = 'unclassified';
  k4.predicted_label.label = 'unclassified';
  k4.execution.error.origin = 'policy';
  assert.match(checkSemantic({ ...base, cells: [legit, k4] }).join(' '), /K4 expired signature/);
});


test('Blend submit recipient is the `to` argument, not the requested token', async () => {
  const doc = await readJson(path.join(ROOT, 'verify/testdata/results.json'));
  const submits = doc.cells.filter((cell) => cell.evaluation.call.fn === 'submit');
  assert.ok(submits.length > 0);
  for (const cell of submits) assert.equal(deriveEnvelope(cell.execution.envelope_xdr).call.recipient, cell.evaluation.call.args[2]);
});

test('fee mutation is detected when the ledger fee is captured', async () => {
  const doc = await readJson(PUBLISHED_BLEND);
  const cell = structuredClone(doc.cells.find((candidate) => candidate.execution.status === 'SUCCESS'));
  cell.execution.capture.result_fee_charged = '12345';
  cell.cost.fee_charged = '12346';
  const result = verifyCell(cell);
  assert.match(result.reasons.join(' '), /cost\.fee_charged.*capture\.result_fee_charged/i);
});

test('a rule id inside a footprint error is not read as an error code', () => {
  const footprint = { topics: ['error', 'scvError'], data: ['trying to access contract data key outside of the footprint', 'C', ['ContextRuleData', 2]] };
  assert.equal(numericEventsCode([footprint]), null);
  assert.equal(numericEventsCode([footprint, { topics: ['error', 'scvError'], data: ['failing with contract error', 3304] }]), 3304);
});
