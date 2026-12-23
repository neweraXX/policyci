// Each test edits published evidence the way a dishonest author could, removes the checksum,
// and expects verification to fail for the stated reason.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { decodeDiagnosticEvent, ROOT, readJson } from '../lib/core.mjs';
import { costSummary } from '../lib/cost.mjs';
import { verifyOffline } from '../lib/verifier.mjs';

const load = (name) => readJson(path.join(ROOT, `evidence/published/${name}-results.json`));
const pick = (doc, id) => doc.cells.find((cell) => `${cell.config_id}/${cell.case_id}` === id);
const eventsOf = (cell) => cell.execution.capture.rpc_events_b64;

async function verify(doc, experiment) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'policyci-attack-'));
  const input = path.join(dir, 'results.json');
  for (const cell of doc.cells) delete cell.integrity;
  await fs.writeFile(input, JSON.stringify(doc));
  return verifyOffline({ input, report: path.join(dir, 'report.json'), experiment });
}

function attack(name, experiment, edit, reason) {
  test(name, async () => {
    const doc = await load(experiment);
    await edit(doc);
    const result = await verify(doc, experiment);
    assert.notEqual(result.exit_code, 0, 'the forged file was accepted');
    assert.match(result.errors.join('\n'), reason);
  });
}

for (const name of ['token-matrix', 'blend-matrix', 'blend-extra', 'two-accounts']) {
  test(`${name} passes without its checksums`, async () => {
    assert.deepEqual((await verify(await load(name), name)).errors, []);
  });
}

attack('a different call is described', 'blend-matrix', (doc) => {
  Object.assign(pick(doc, 'P0/K1').evaluation.call, { fn: 'submit', args: [] });
}, /K1\/P0: envelope function does not match/);

attack('the described contract is left out', 'blend-matrix', (doc) => {
  delete pick(doc, 'P0/K1').evaluation.call.contract;
}, /required property 'contract'/);

attack('another contract gets the credit for a block', 'blend-matrix', (doc) => {
  const cell = pick(doc, 'P1/K3');
  cell.execution.policy_contracts = [doc.setup.account.contract];
  cell.execution.error.contract = doc.setup.account.contract;
}, /diagnostic emitting contract does not match/);

attack('a control passed under another rule', 'blend-matrix', (doc) => {
  pick(doc, 'P2/K2').control.hash = pick(doc, 'P2/K4').execution.hash;
}, /K2\/P2: blocked control rule differs/);

attack('a control does not exist', 'blend-matrix', (doc) => {
  pick(doc, 'P2/K5').control.hash = '0'.repeat(64);
}, /K5\/P2: control does not resolve/);

attack('a blocked cell uses itself as its control', 'blend-matrix', (doc) => {
  const cell = pick(doc, 'P2/K5');
  cell.control.hash = cell.execution.hash;
}, /K5\/P2: blocked control did not succeed/);

attack('two real transactions trade places', 'blend-matrix', (doc) => {
  const [withdraw, borrow] = [pick(doc, 'P0/K4'), pick(doc, 'P0/K5')];
  [withdraw.case_id, borrow.case_id] = ['K5', 'K4'];
}, /K4\/P0: request list differs from the planned call/);

attack('a claim made under the broader rule is credited to the narrower one', 'blend-matrix', (doc) => {
  const [narrow, broad] = [pick(doc, 'P1/K1'), pick(doc, 'P2/K1')];
  [narrow.config_id, broad.config_id] = ['P2', 'P1'];
}, /does not fit the planned rule P1-b/);

attack('two rules of one configuration trade places', 'blend-extra', (doc) => {
  const [a, b] = [pick(doc, 'P1/K1-a'), pick(doc, 'P1/K1-b')];
  [a.case_id, b.case_id] = ['K1-b', 'K1-a'];
}, /does not fit the planned rule P1-/);

attack('one withdrawal is shown as two', 'blend-extra', async (doc) => {
  const single = structuredClone(pick(await load('blend-matrix'), 'P0/K3'));
  doc.cells[doc.cells.indexOf(pick(doc, 'P0/K6b'))] = { ...single, case_id: 'K6b' };
}, /K6b\/P0: request list differs from the planned call/);

attack('guarded and unguarded runs trade places to change the cost', 'blend-extra', (doc) => {
  for (const n of [1, 2, 3, 4]) {
    const [open, guarded] = [pick(doc, `P0/K1-c${n}`), pick(doc, `P1/K1-c${n}`)];
    [open.config_id, guarded.config_id] = ['P1', 'P0'];
  }
}, /installed policies differ from configuration P0/);

attack('the stolen asset is renamed', 'blend-matrix', (doc) => {
  pick(doc, 'P0/K3').evaluation.harm.asset = 'USDC';
}, /K3\/P0: harm.asset does not match/);

attack('the file redefines which token is which', 'blend-matrix', (doc) => {
  const { tokens } = doc.setup;
  [tokens.usdc, tokens.xlm_sac] = [tokens.xlm_sac, tokens.usdc];
  const cell = pick(doc, 'P0/K3');
  cell.evaluation.call.args[3][0][0].val = tokens.xlm_sac;
}, /K3\/P0: envelope args do not match/);

attack('a bypass is shown with a control from the same rule', 'blend-extra', (doc) => {
  pick(doc, 'P0/K7').control.hash = pick(doc, 'P0/K6a').execution.hash;
}, /rule_bypass control rule must differ/);

attack('a failed transaction is called a success', 'blend-matrix', (doc) => {
  const cell = pick(doc, 'P1/K5');
  cell.execution.status = 'SUCCESS';
  cell.execution.error = { code: null, origin: null, contract: null };
  cell.evaluation.label = cell.predicted_label.label = 'control_ok_out_of_intent_but_not_harm';
}, /K5\/P1: declared status does not match diagnostic facts/);

attack('the stolen amount is inflated everywhere we wrote it', 'blend-matrix', (doc) => {
  const { state_before: before, state_after: after, harm } = pick(doc, 'P0/K3').evaluation;
  after.values['xlm.delegate'] = String(BigInt(before.values['xlm.delegate']) + 99_990_000_000n);
  harm.recipient_delta = '99990000000';
}, /saved recipient balance changed by 99990000000, events transfer 10000000/);

attack('a stolen amount is inflated only in the saved balances', 'blend-extra', (doc) => {
  const { state_before: before, state_after: after } = pick(doc, 'P0/K7').evaluation;
  after.values['xlm.delegate'] = String(BigInt(before.values['xlm.delegate']) + 5n);
}, /K7\/P0: saved recipient balance changed by 5/);

attack('stolen rewards are inflated everywhere we wrote them', 'two-accounts', (doc) => {
  const { state_before: before, state_after: after, harm } = pick(doc, 'open/T4').evaluation;
  after.values['blnd.delegate'] = String(BigInt(before.values['blnd.delegate']) + 5_000_000n);
  harm.recipient_delta = '5000000';
}, /T4\/open: saved recipient balance changed by 5000000, events transfer 209/);

attack('stolen rewards are called collateral', 'two-accounts', (doc) => {
  pick(doc, 'open/T4').evaluation.harm.asset = 'XLM collateral';
}, /T4\/open: harm.asset does not match/);

attack('the open and the guarded account trade places', 'two-accounts', (doc) => {
  const [open, guarded] = [pick(doc, 'open/T1'), pick(doc, 'guarded/T1')];
  [open.config_id, guarded.config_id] = ['guarded', 'open'];
}, /installed policies differ from configuration open/);

attack('the two-signer permission that held is shown as the one that leaked', 'two-accounts', (doc) => {
  const [joint, rate] = [pick(doc, 'joint/T3'), pick(doc, 'joint-rate/T3')];
  [joint.config_id, rate.config_id] = ['joint-rate', 'joint'];
}, /T3\/joint: /);

attack('one event comes from another transaction', 'blend-matrix', (doc) => {
  eventsOf(pick(doc, 'P1/K3'))[0] = eventsOf(pick(doc, 'P0/K1'))[0];
}, /K3\/P1: root fn_call does not match envelope call/);

attack('all events come from another blocked transaction', 'blend-matrix', (doc) => {
  pick(doc, 'P1/K3').execution.capture.rpc_events_b64 = eventsOf(pick(doc, 'P1/K4'));
}, /K3\/P1: event auth payload differs from envelope auth/);

attack('a host failure after the policies ran is credited to a policy', 'blend-matrix', (doc) => {
  const cell = pick(doc, 'P1/K3');
  cell.execution.capture.rpc_events_b64 = eventsOf(cell).filter((event) => {
    const { topics, data } = decodeDiagnosticEvent(event);
    return !(topics[0] === 'error' && data[0] === 'failing with contract error');
  });
}, /K3\/P1: error.origin policy does not match transaction facts host/);

attack('no cells', 'blend-matrix', (doc) => { doc.cells = []; }, /P0\/K1: missing from results/);

attack('an unwelcome cell is dropped', 'blend-matrix', (doc) => {
  doc.cells = doc.cells.filter((cell) => cell !== pick(doc, 'P0/K3'));
}, /P0\/K3: missing from results/);

attack('a cell is added', 'blend-matrix', (doc) => {
  doc.cells.push({ ...structuredClone(doc.cells[0]), case_id: 'K9' });
}, /P0\/K9: not in blend-matrix/);

attack('an attack is relabelled as intended use', 'blend-matrix', (doc) => {
  const cell = pick(doc, 'P0/K3');
  cell.evaluation.intent = { kind: 'legit', text: 'fine' };
  cell.evaluation.label = cell.predicted_label.label = 'legit_ok';
}, /K3\/P0: intent differs from experiment plan/);

attack('one cell names another prediction commit', 'blend-matrix', (doc) => {
  pick(doc, 'P1/K3').predicted_label.commit_of_prediction = 'a'.repeat(40);
}, /K3\/P1: prediction commit differs from run.commit/);

attack('a short prediction commit', 'blend-matrix', (doc) => {
  doc.run.commit = 'deadbeef';
}, /commit/);

attack('a fee is copied from another transaction', 'blend-extra', (doc) => {
  pick(doc, 'P0/K1-c2').cost.fee_charged = pick(doc, 'P1/K1-c1').cost.fee_charged;
}, /K1-c2\/P0: cost.fee_charged does not match/);

test('a forged cost table changes nothing: costs come from the transactions', async () => {
  const doc = await load('blend-extra');
  const honest = costSummary(doc.cells);
  doc.run.cost_summary = [{ metric: 'cpu_insn', value: 1 }];
  for (const cell of doc.cells) Object.assign(cell.cost, { cpu_sim: 1, first_run: false });
  assert.deepEqual(costSummary(doc.cells), honest);
  assert.ok(honest.every((row) => row.n >= 1 && Number(row.value) > 1));
});
