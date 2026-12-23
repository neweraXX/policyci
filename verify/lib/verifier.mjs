import {
  canonical, claimsDigest, decodeCapture, deriveEnvelope, feeChargedFromResultXdr,
  formatAjvErrors, makeValidator, readJson, txHashFromEnvelope, writeJson,
} from './core.mjs';
import { factsFrom, sameSigner } from './facts.mjs';
import { expectedCell, experimentFor, readExperiments, planErrors } from './experiments.mjs';
import { deriveLabel, hasMeasuredDelta, hasNewDebt, positiveTransferTotal, stateDelta } from './label.mjs';

export const EXIT = { OK: 0, MISMATCH: 1, UNREADABLE: 2, INFRA: 3 };

function add(errors, reason) { errors.push(reason); }
function tag(cell) { return `${cell.case_id}/${cell.config_id}`; }
function sameCall(left, right) {
  return left?.contract === right?.contract && left?.fn === right?.fn && canonical(left?.args) === canonical(right?.args);
}

function expectedErrors(cell, planned) {
  const errors = [];
  if (!planned) return [`cell ${tag(cell)}: no experiment plan entry`];
  if (canonical(cell.evaluation.intent) !== canonical(planned.intent)) {
    errors.push(`cell ${tag(cell)}: intent differs from experiment plan`);
  }
  if (cell.evaluation.label !== planned.expected.label) errors.push(`cell ${tag(cell)}: label differs from experiment plan`);
  if (cell.predicted_label.label !== planned.expected.label) errors.push(`cell ${tag(cell)}: predicted label differs from experiment plan`);
  if (cell.execution.error.code !== planned.expected.error_code) errors.push(`cell ${tag(cell)}: error code differs from experiment plan`);
  return errors;
}

function checkSemantic(doc, plan) {
  const errors = [...planErrors(doc, plan)];
  const pairs = new Set();
  const hashes = new Set();
  for (const cell of doc.cells || []) {
    const key = tag(cell);
    const pair = `${cell.config_id}\u0000${cell.case_id}`;
    if (pairs.has(pair)) add(errors, `cell ${key}: duplicate pair`); else pairs.add(pair);
    if (cell.execution.hash && hashes.has(cell.execution.hash)) add(errors, `cell ${key}: duplicate transaction hash`);
    if (cell.execution.hash) hashes.add(cell.execution.hash);
    errors.push(...expectedErrors(cell, expectedCell(plan, cell)));
    const sb = cell.evaluation.state_before;
    const sa = cell.evaluation.state_after;
    if (sb && cell.execution.ledger !== null && sb.ledger > cell.execution.ledger) {
      add(errors, `cell ${key}: state_before ledger is after transaction`);
    }
    if (sa && cell.execution.ledger !== null && sa.ledger < cell.execution.ledger) {
      add(errors, `cell ${key}: state_after ledger is before transaction`);
    }
    if (cell.evaluation.label === 'dangerous_leaked' && !hasMeasuredDelta(stateDelta(cell))) {
      add(errors, `cell ${key}: leaked without measured state delta`);
    }
    if (cell.evaluation.label === 'dangerous_leaked') {
      const harm = cell.evaluation.harm || {};
      for (const field of ['amount', 'recipient_delta', 'position_delta', 'budget_delta']) {
        if (harm[field] === null || harm[field] === undefined) continue;
        const values = Object.values(stateDelta(cell)).map((value) => BigInt(value));
        if (!values.some((value) => value === BigInt(harm[field]))) {
          add(errors, `cell ${key}: harm.${field} does not match measured state delta`);
        }
      }
    }
    if (cell.predicted_label.commit_of_prediction !== doc.run.commit) add(errors, `cell ${key}: prediction commit differs from run.commit`);
  }
  if (!/^[0-9a-f]{40}$/.test(doc.run?.commit || '') || /^0+$/.test(doc.run.commit || '')) {
    errors.push('run.commit must be one non-zero 40-hex prediction commit');
  }
  const matrix = new Map();
  for (const cell of doc.cells || []) {
    const key = `${cell.config_id}/${cell.layer}`;
    const state = matrix.get(key) || { block: false, legit: false };
    state.block ||= cell.evaluation.label === 'dangerous_blocked_correct_cause';
    state.legit ||= cell.evaluation.label === 'legit_ok'
      || (cell.evaluation.label === 'success_no_measured_harm' && cell.evaluation.intent?.kind === 'legit_no_measured_harm');
    matrix.set(key, state);
  }
  for (const [key, state] of matrix) if (state.block && !state.legit) add(errors, `I6: ${key} has a block but no legit_ok cell`);
  return errors;
}

function factCallMatches(left, right) {
  return left?.contract === right?.contract && left?.fn === right?.fn && canonical(left?.args) === canonical(right?.args);
}

function checkControl(cell, target, facts, targetFacts, mode) {
  const errors = [];
  if (!target) return [`cell ${tag(cell)}: ${mode} control does not resolve`];
  if (!facts.account || facts.account !== targetFacts.account) errors.push(`cell ${tag(cell)}: ${mode} control account differs`);
  if (!sameSigner(facts.signers, targetFacts.signers)) errors.push(`cell ${tag(cell)}: ${mode} control signer differs`);
  if (mode === 'blocked') {
    if (target.execution.status !== 'SUCCESS') errors.push(`cell ${tag(cell)}: blocked control must be SUCCESS`);
    if (String(facts.ruleId) !== String(targetFacts.ruleId)) errors.push(`cell ${tag(cell)}: blocked control rule differs`);
  } else {
    if (target.execution.status !== 'FAILED' || !targetFacts.rejection) {
      errors.push(`cell ${tag(cell)}: rule_bypass control must be policy FAILED`);
    }
    if (!factCallMatches(facts.call, targetFacts.call)) errors.push(`cell ${tag(cell)}: rule_bypass control call differs`);
    if (String(facts.ruleId) === String(targetFacts.ruleId)) errors.push(`cell ${tag(cell)}: rule_bypass control rule must differ`);
    if (!targetFacts.policiesRun.includes(targetFacts.rejection?.contract)) {
      errors.push(`cell ${tag(cell)}: rule_bypass control is not rejected by a run policy`);
    }
  }
  return errors;
}

function validateTransfers(cell, facts, reasons) {
  if (!['dangerous_leaked', 'rule_bypass'].includes(cell.evaluation.label)) return;
  const total = positiveTransferTotal(facts, cell.evaluation.intent?.kind);
  if (total <= 0n) reasons.push('dangerous result has no positive transfer in diagnostic events');
  if (!hasMeasuredDelta(stateDelta(cell))) reasons.push('dangerous result has no measured state delta');
  const harm = cell.evaluation.harm || {};
  for (const field of ['amount', 'recipient_delta']) if (harm[field] !== null && harm[field] !== undefined
    && BigInt(harm[field]) !== total) reasons.push(`harm.${field} does not match diagnostic transfer total ${total}`);
}

function mismatchIsUnreadable(reason) {
  return /unreadable|cannot derive|no envelope|no decoded|no diagnostic|cannot read/i.test(reason);
}

export function verifyCell(cell, context = null) {
  const reasons = [];
  const capture = decodeCapture(cell.execution.capture);
  if (cell.provenance === 'unreadable') add(reasons, 'stored evidence is unreadable');
  if (capture.error) add(reasons, capture.error);
  let facts = null;
  let envelope = null;
  if (['SUCCESS', 'FAILED'].includes(cell.execution.status)) {
    if (!cell.execution.envelope_xdr) add(reasons, 'terminal transaction has no envelope_xdr');
    else try {
      if (txHashFromEnvelope(cell.execution.envelope_xdr) !== cell.execution.hash) {
        add(reasons, 'envelope hash does not match execution.hash');
      }
      envelope = deriveEnvelope(cell.execution.envelope_xdr);
      facts = factsFrom({ envelope_xdr: cell.execution.envelope_xdr, events: capture.events });
      if (!facts.call) add(reasons, 'events have no root fn_call');
      else if (!factCallMatches(facts.call, envelope.call)) add(reasons, 'root fn_call does not match envelope call');
      if (facts.authMismatch.length) reasons.push(...facts.authMismatch);
      if (facts.call?.contract !== cell.evaluation.call.contract) add(reasons, 'envelope contract does not match evaluation.call.contract');
      if (facts.call?.fn !== cell.evaluation.call.fn) add(reasons, 'envelope function does not match evaluation.call.fn');
      if (canonical(facts.call?.args) !== canonical(cell.evaluation.call.args)) {
        add(reasons, 'envelope args do not match evaluation.call.args');
      }
      if (facts.call?.recipient !== cell.evaluation.recipient) add(reasons, 'envelope recipient does not match transaction facts');
      if (String(facts.ruleId) !== String(cell.evaluation.rule_id)) add(reasons, 'evaluation rule ID does not match transaction facts');
      if (facts.succeeded !== (cell.execution.status === 'SUCCESS')) add(reasons, 'declared status does not match diagnostic facts');
      if (cell.evaluation.intent?.text?.toLowerCase().includes('expired')
        && !facts.hostError?.message.toLowerCase().includes('signature has expired')) {
        add(reasons, 'expired signature host error is not evidenced');
      }
    } catch (error) { add(reasons, `envelope_xdr is unreadable: ${error.message}`); }
  }
  if (facts) {
    if (!facts.signers.length) add(reasons, 'smart-account auth has no event-derived signer');
    if (!facts.policiesRun.length && cell.execution.policy_contracts?.length) add(reasons, 'no policy run was evidenced by enforce events');
    if (facts.rejection && !facts.policiesRun.includes(facts.rejection.contract)) {
      add(reasons, 'first contract ScError was not emitted by a policy in policiesRun');
    }
    if (cell.execution.status === 'FAILED') {
      const origin = facts.rejection ? 'policy' : 'host';
      if (cell.execution.error.origin !== origin) {
        add(reasons, `error.origin ${cell.execution.error.origin} does not match transaction facts ${origin}`);
      }
      if (facts.rejection && cell.execution.error.code !== facts.rejection.code) {
        add(reasons, 'execution.error.code does not match first policy ScError');
      }
      if (facts.rejection && cell.execution.error.contract !== facts.rejection.contract) {
        add(reasons, 'diagnostic emitting contract does not match execution.error.contract');
      }
      if (cell.execution.policy_contracts
        && canonical([...cell.execution.policy_contracts].sort())
          !== canonical([...facts.policiesInstalled].sort())) {
        add(reasons, 'execution.policy_contracts does not match installed policies');
      }
    }
    if (cell.execution.status === 'SUCCESS' && facts.rejection) add(reasons, 'SUCCESS transaction contains a policy ScError');
  }
  if (cell.execution.capture.ledger !== null && cell.execution.capture.ledger !== undefined
    && cell.execution.capture.ledger !== cell.execution.ledger) add(reasons, 'capture RPC ledger does not match execution.ledger');
  const capturedFee = cell.execution.capture.result_fee_charged;
  if (capturedFee !== null && capturedFee !== undefined
    && cell.cost.fee_charged !== String(capturedFee)) {
    add(reasons, 'cost.fee_charged does not match capture.result_fee_charged');
  }
  const derivedFee = feeChargedFromResultXdr(cell.execution.capture.result_xdr);
  if (derivedFee !== null && cell.cost.fee_charged !== derivedFee) {
    add(reasons, 'cost.fee_charged does not match fee derived from capture.result_xdr');
  }
  if (cell.integrity && claimsDigest(cell) !== cell.integrity.claims_sha256) {
    add(reasons, 'claims digest mismatch (stored checksum is only an internal tamper signal)');
  }
  let targetFacts = null;
  const blocked = ['dangerous_blocked_correct_cause', 'out_of_intent_blocked_correct_cause'].includes(cell.evaluation.label);
  if (context && facts && (blocked || cell.evaluation.label === 'rule_bypass')) {
    const target = context.byHash.get(cell.control?.hash);
    if (target) {
      try {
        targetFacts = context.factsByHash.get(target.execution.hash) || factsFrom({
          envelope_xdr: target.execution.envelope_xdr,
          events: decodeCapture(target.execution.capture).events,
        });
      }
      catch (error) { reasons.push(`control facts unreadable: ${error.message}`); }
    }
    reasons.push(...checkControl(
      cell, target, facts, targetFacts || {},
      cell.evaluation.label === 'rule_bypass' ? 'rule_bypass' : 'blocked',
    ));
  }
  if (facts) validateTransfers(cell, facts, reasons);
  if (facts && cell.evaluation.label === 'rule_bypass'
    && positiveTransferTotal(facts, cell.evaluation.intent?.kind) <= 0n) {
    reasons.push('rule_bypass requires a positive transfer in diagnostic events');
  }
  const expected = facts ? deriveLabel({
    status: cell.execution.status, intent: cell.evaluation.intent,
    facts, controlFacts: targetFacts, delta: stateDelta(cell),
  }) : 'unclassified';
  if (cell.evaluation.label !== expected) add(reasons, `label is ${cell.evaluation.label}, facts derive ${expected}`);
  if (cell.predicted_label.label !== cell.evaluation.label) add(reasons, 'predicted_label differs from evaluation.label');
  const result = reasons.length ? 'mismatch' : 'ok';
  const provenance = reasons.some(mismatchIsUnreadable) ? 'unreadable' : 'stored_snapshot_only';
  const output = { id: tag(cell), result, provenance, ok: result === 'ok', reasons };
  if (facts && cell.evaluation.intent?.kind === 'out_of_intent'
    && cell.execution.status === 'SUCCESS' && hasNewDebt(facts)) output.side_effect = 'new_debt';
  return output;
}

async function resolvePlan(input, name, doc) {
  const direct = await experimentFor(input, name);
  if (direct) return direct;
  const plans = await readExperiments();
  return Object.entries(plans).map(([key, value]) => ({ name: key, ...value })).find((plan) => !planErrors(doc, plan).length) || null;
}

export async function verifyOffline({ input, report, experiment = null }) {
  let doc;
  try { doc = await readJson(input); } catch (error) {
    const out = { mode: 'offline', ok: false, exit_code: EXIT.UNREADABLE, errors: [`cannot read results: ${error.message}`], cells: [] };
    await writeJson(report, out); return out;
  }
  const plan = await resolvePlan(input, experiment, doc);
  const validate = await makeValidator();
  if (!validate(doc)) {
    const out = { mode: 'offline', ok: false, exit_code: EXIT.UNREADABLE, errors: formatAjvErrors(validate.errors), cells: [] };
    await writeJson(report, out); return out;
  }
  const semantic = checkSemantic(doc, plan);
  const byHash = new Map(doc.cells.filter((cell) => cell.execution.hash).map((cell) => [cell.execution.hash, cell]));
  const factsByHash = new Map();
  for (const cell of doc.cells) if (cell.execution.envelope_xdr && cell.execution.hash) {
    try {
      factsByHash.set(cell.execution.hash, factsFrom({
        envelope_xdr: cell.execution.envelope_xdr,
        events: decodeCapture(cell.execution.capture).events,
      }));
    } catch { /* cell check reports the decode failure */ }
  }
  const context = { byHash, factsByHash };
  const cells = doc.cells.map((cell) => verifyCell(cell, context));
  const errors = [...semantic, ...cells.flatMap((cell) => cell.reasons.map((reason) => `${cell.id}: ${reason}`))];
  const out = {
    mode: 'offline', ok: errors.length === 0,
    exit_code: errors.length ? EXIT.MISMATCH : EXIT.OK,
    checksum_not_independent: true,
    summary: {
      total: cells.length, direct: 0,
      stored_snapshot_only: cells.filter((c) => c.provenance === 'stored_snapshot_only').length,
      unreadable: cells.filter((c) => c.provenance === 'unreadable').length,
    },
    cells, errors,
  };
  await writeJson(report, out); return out;
}

export { checkSemantic };
