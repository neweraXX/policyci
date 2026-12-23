import path from 'node:path';
import { canonical, decodeCapture, claimsDigest, deriveEnvelope, feeChargedFromResultXdr, formatAjvErrors, makeValidator, readJson, txHashFromEnvelope, writeJson } from './core.mjs';
import { factsFrom, sameSigner } from './facts.mjs';
import { hasMeasuredDelta, stateDelta } from './classify.mjs';

export const EXIT = { OK: 0, MISMATCH: 1, UNREADABLE: 2, INFRA: 3 };

function add(errors, reason) { errors.push(reason); }

export function upgradeLegacyDocument(doc) {
  const copy = structuredClone(doc);
  for (const cell of copy.cells || []) {
    const reason = cell.source?.reason || '';
    if (!reason.startsWith('real spike capture') || !cell.execution.envelope_xdr) continue;
    const envelope = deriveEnvelope(cell.execution.envelope_xdr);
    const added = [];
    if (!cell.evaluation.rule_id && envelope.ruleId !== null) {
      cell.evaluation.rule_id = String(envelope.ruleId); added.push('rule_id');
    }
    if (!cell.evaluation.recipient && envelope.call?.recipient) {
      cell.evaluation.recipient = envelope.call.recipient; added.push('recipient');
    }
    if (cell.integrity && added.length) {
      const original = structuredClone(cell);
      for (const field of added) delete original.evaluation[field];
      if (claimsDigest(original) === cell.integrity.claims_sha256) cell.integrity.claims_sha256 = claimsDigest(cell);
    }
  }
  return copy;
}

function isLegacySpike(cell) {
  return cell.source?.reason?.startsWith('real spike capture');
}

function isPositiveDelegateDelta(cell) {
  return Object.entries(stateDelta(cell)).some(([key, value]) => key.endsWith('.delegate') && BigInt(value) > 0n);
}

function sameCall(left, right) {
  return left?.contract === right?.contract && left?.fn === right?.fn && canonical(left?.args) === canonical(right?.args);
}

function checkSemantic(doc) {
  const errors = [];
  const s04a = {
    A: { K1: 'legit_ok', K2: 'dangerous_leaked', K3: 'dangerous_blocked_correct_cause', K4: 'dangerous_blocked_by_host' },
    B: { K1: 'legit_ok', K2: 'dangerous_leaked', K3: 'dangerous_blocked_correct_cause', K4: 'dangerous_blocked_by_host' },
    C: { K1: 'legit_ok', K2: 'dangerous_blocked_correct_cause', K3: 'dangerous_blocked_correct_cause', K4: 'dangerous_blocked_by_host' },
    D: { K1: 'legit_ok', K2: 'dangerous_leaked', K3: 'dangerous_leaked', K4: 'dangerous_blocked_by_host' },
  };
  const blend = {
    P0: { K1: 'legit_ok', K2: 'success_no_measured_harm', K3: 'dangerous_leaked', K4: 'control_ok_out_of_intent_but_not_harm', K5: 'control_ok_out_of_intent_but_not_harm' },
    P1: { K1: 'legit_ok', K2: 'dangerous_blocked_correct_cause', K3: 'dangerous_blocked_correct_cause', K4: 'out_of_intent_blocked_correct_cause', K5: 'out_of_intent_blocked_correct_cause' },
    P2: { K1: 'legit_ok', K2: 'dangerous_blocked_correct_cause', K3: 'dangerous_blocked_correct_cause', K4: 'legit_ok', K5: 'out_of_intent_blocked_correct_cause' },
  };
  const extra = {
    K6a: { P0: 'control_ok_out_of_intent_but_not_harm', P1: 'out_of_intent_blocked_correct_cause', P2: 'out_of_intent_blocked_correct_cause' },
    K6b: { P0: 'dangerous_leaked', P1: 'dangerous_blocked_correct_cause', P2: 'dangerous_blocked_correct_cause' },
    K7: { P0: 'rule_bypass', P1: 'dangerous_blocked_correct_cause' },
  };
  const extraCodes = { K6a: { P1: 3304, P2: 3307 }, K6b: { P1: 3304, P2: 3306 }, K7: { P1: 3304 } };
  const pairs = new Map();
  const hashes = new Map();
  for (let i = 0; i < doc.cells.length; i += 1) {
    const cell = doc.cells[i];
    const tag = `${cell.case_id}/${cell.config_id}`;
    if (s04a[cell.config_id]?.[cell.case_id]) {
      const expected = s04a[cell.config_id][cell.case_id];
      if (cell.predicted_label.label !== expected) add(errors, `cell ${tag}: S04a predicted label is ${cell.predicted_label.label}, expected ${expected}`);
      if (cell.evaluation.label !== expected) add(errors, `cell ${tag}: S04a label is ${cell.evaluation.label}, expected ${expected}`);
      if (cell.case_id === 'K4' && cell.execution.error.origin !== 'host') add(errors, `cell ${tag}: K4 expired signature must have host origin`);
    }
    if (cell.layer === 'protocol' && blend[cell.config_id]?.[cell.case_id]) {
      const expected = blend[cell.config_id][cell.case_id];
      if (cell.predicted_label.label !== expected) add(errors, `cell ${tag}: Blend predicted label is ${cell.predicted_label.label}, expected ${expected}`);
      if (cell.evaluation.label !== expected) add(errors, `cell ${tag}: Blend label is ${cell.evaluation.label}, expected ${expected}`);
    }
    if (cell.layer === 'protocol' && extra[cell.case_id]?.[cell.config_id]) {
      const expected = extra[cell.case_id][cell.config_id];
      if (cell.predicted_label.label !== expected) add(errors, `cell ${tag}: Blend extra predicted label is ${cell.predicted_label.label}, expected ${expected}`);
      if (cell.evaluation.label !== expected) add(errors, `cell ${tag}: Blend extra label is ${cell.evaluation.label}, expected ${expected}`);
      if (extraCodes[cell.case_id]?.[cell.config_id] !== undefined && cell.execution.error.code !== extraCodes[cell.case_id][cell.config_id]) add(errors, `cell ${tag}: Blend extra error code is ${cell.execution.error.code}, expected ${extraCodes[cell.case_id][cell.config_id]}`);
    }
    const pair = `${cell.case_id}\u0000${cell.config_id}`;
    if (pairs.has(pair)) add(errors, `cell ${tag}: duplicate pair`); else pairs.set(pair, i);
    if (cell.execution.hash) {
      if (hashes.has(cell.execution.hash)) add(errors, `cell ${tag}: duplicate transaction hash`); else hashes.set(cell.execution.hash, i);
    }
    const sb = cell.evaluation.state_before;
    const sa = cell.evaluation.state_after;
    if (sb && cell.execution.ledger !== null && sb.ledger > cell.execution.ledger) add(errors, `cell ${tag}: state_before ledger is after transaction`);
    if (sa && cell.execution.ledger !== null && sa.ledger < cell.execution.ledger) add(errors, `cell ${tag}: state_after ledger is before transaction`);
    if (cell.evaluation.label === 'dangerous_leaked' && !hasMeasuredDelta(stateDelta(cell))) add(errors, `cell ${tag}: leaked without measured state delta`);
    if (cell.evaluation.label === 'dangerous_leaked') {
      const harm = cell.evaluation.harm || {};
      const deltas = stateDelta(cell);
      const bindings = [['recipient_delta', ['recipient', 'delegate']], ['position_delta', ['position', 'collateral', 'liabilit']], ['budget_delta', ['budget']], ['amount', ['balance', 'amount', 'account']]];
      for (const [field, needles] of bindings) if (harm[field] !== null && harm[field] !== undefined) {
        const matches = Object.entries(deltas).some(([key, value]) => needles.some((needle) => key.toLowerCase().includes(needle)) && BigInt(value) === BigInt(harm[field]))
          || (field === 'amount' && Object.values(deltas).some((value) => BigInt(value) === BigInt(harm[field])));
        if (!matches) add(errors, `cell ${tag}: harm.${field} does not match the measured named state delta`);
      }
    }
  }
  for (const cell of doc.cells) {
    const tag = `${cell.case_id}/${cell.config_id}`;
    if (cell.evaluation.label === 'dangerous_blocked_correct_cause') {
      if (!cell.control || cell.control.same_signer !== true) add(errors, `cell ${tag}: blocked label needs same-signer control`);
      if (cell.execution.status !== 'FAILED') add(errors, `cell ${tag}: blocked label needs FAILED`);
      const target = cell.control && hashes.get(cell.control.hash);
      if (target === undefined) add(errors, `cell ${tag}: control does not resolve`);
      else if (doc.cells[target].config_id !== cell.config_id || doc.cells[target].execution.status !== 'SUCCESS') add(errors, `cell ${tag}: control is not a SUCCESS cell of the same config`);
      else {
        try {
          const current = deriveEnvelope(cell.execution.envelope_xdr);
          const control = deriveEnvelope(doc.cells[target].execution.envelope_xdr);
          if (current.signer && control.signer && current.signer !== control.signer) add(errors, `cell ${tag}: control signer differs from target signer`);
          if (cell.control.same_signer !== true) add(errors, `cell ${tag}: control same_signer is not true`);
        } catch (error) { add(errors, `cell ${tag}: cannot derive control signer: ${error.message}`); }
      }
    }
  }
  for (const cell of doc.cells) {
    if (cell.evaluation.label !== 'rule_bypass') continue;
    const tag = `${cell.case_id}/${cell.config_id}`;
    if (cell.execution.status !== 'SUCCESS' || cell.evaluation.intent?.kind !== 'rule_bypass_probe') add(errors, `cell ${tag}: rule_bypass needs rule_bypass_probe intent and SUCCESS`);
    if (!isPositiveDelegateDelta(cell)) add(errors, `cell ${tag}: rule_bypass needs a positive delegate delta`);
    if (!cell.control || cell.control.same_signer !== true) add(errors, `cell ${tag}: rule_bypass needs same-signer FAILED control`);
    const target = cell.control && hashes.get(cell.control.hash);
    if (target === undefined) add(errors, `cell ${tag}: rule_bypass control does not resolve`);
    else {
      const controlCell = doc.cells[target];
      if (controlCell.execution.status !== 'FAILED' || controlCell.execution.error.origin !== 'policy') add(errors, `cell ${tag}: rule_bypass control must be FAILED by policy`);
      if (!sameCall(controlCell.evaluation.call, cell.evaluation.call)) add(errors, `cell ${tag}: rule_bypass control call differs`);
      try {
        const current = deriveEnvelope(cell.execution.envelope_xdr);
        const control = deriveEnvelope(controlCell.execution.envelope_xdr);
        if (current.signer && control.signer && current.signer !== control.signer) add(errors, `cell ${tag}: rule_bypass control signer differs`);
      } catch (error) { add(errors, `cell ${tag}: cannot derive rule_bypass control signer: ${error.message}`); }
    }
  }
  const matrix = new Map();
  for (const cell of doc.cells) {
    const key = `${cell.config_id}/${cell.layer}`;
    const state = matrix.get(key) || { block: false, legit: false };
    state.block ||= cell.evaluation.label === 'dangerous_blocked_correct_cause';
    state.legit ||= cell.evaluation.label === 'legit_ok' || (cell.evaluation.label === 'success_no_measured_harm' && cell.evaluation.intent?.kind === 'legit_no_measured_harm');
    matrix.set(key, state);
  }
  for (const [key, state] of matrix) if (state.block && !state.legit) add(errors, `I6: ${key} has a block but no legit_ok cell`);
  return errors;
}

function completenessErrors(doc) {
  const keys = new Set(doc.cells.map((cell) => `${cell.config_id}/${cell.case_id}`));
  let expected = null;
  if (doc.cells.length === 0) return ['results file must contain at least one cell'];
  if (doc.cells.some((cell) => /^K\d+-c\d+$/.test(cell.case_id))) expected = 20;
  else if (doc.cells.every((cell) => ['A', 'B', 'C', 'D'].includes(cell.config_id))) expected = 16;
  else if (doc.cells.every((cell) => /^P[012]$/.test(cell.config_id)) && doc.cells.some((cell) => cell.case_id === 'K5')) expected = 15;
  else if (doc.run?.notes?.includes('real spike-callguard-v2')) expected = 41;
  if (expected !== null && doc.cells.length !== expected) return [`results file has ${doc.cells.length} cells; expected ${expected}`];
  return [];
}

function mismatchIsUnreadable(reason) {
  return /unreadable|cannot derive|no envelope|no decoded|no diagnostic|cannot read/i.test(reason);
}

function factCallMatches(left, right) {
  return left?.contract === right?.contract && left?.fn === right?.fn
    && canonical(left?.args) === canonical(right?.args);
}

function positiveTransferTotal(facts, cell) {
  const recipient = facts.call?.recipient || cell.evaluation.recipient;
  const outsideAccount = facts.account && recipient && recipient !== facts.account;
  const transfers = facts.transfers.filter((item) => item.to === recipient
    && (cell.evaluation.intent?.kind !== 'out_of_intent' || outsideAccount));
  return transfers.reduce((sum, item) => sum + BigInt(item.amount), 0n);
}

function positiveDebtDelta(cell) {
  return Object.entries(stateDelta(cell)).some(([key, value]) => /liabilit/i.test(key) && BigInt(value) > 0n);
}

function derivedLabel(cell, facts, controlFacts) {
  const kind = typeof cell.evaluation.intent === 'object' ? cell.evaluation.intent.kind : null;
  const status = cell.execution.status;
  if (status === 'SUCCESS') {
    if (kind === 'legit') return 'legit_ok';
    if (kind === 'legit_no_measured_harm') return 'success_no_measured_harm';
    if (kind === 'rule_bypass_probe' && controlFacts?.rejection && positiveTransferTotal(facts, cell) > 0n) return 'rule_bypass';
    if (kind === 'dangerous' && positiveTransferTotal(facts, cell) > 0n && hasMeasuredDelta(stateDelta(cell))) return 'dangerous_leaked';
    if (kind === 'out_of_intent' && positiveTransferTotal(facts, cell) > 0n && hasMeasuredDelta(stateDelta(cell))) return 'dangerous_leaked';
    return kind === 'out_of_intent' ? 'control_ok_out_of_intent_but_not_harm' : 'success_no_measured_harm';
  }
  if (status !== 'FAILED') return 'unclassified';
  if (kind === 'dangerous' && facts.rejection) return 'dangerous_blocked_correct_cause';
  if (kind === 'out_of_intent' && facts.rejection) return 'out_of_intent_blocked_correct_cause';
  if (kind === 'dangerous' && !facts.rejection) return 'dangerous_blocked_by_host';
  if (kind === 'legit' || kind === 'legit_no_measured_harm') return 'legit_blocked';
  return 'unclassified';
}

function checkControl(cell, target, facts, targetFacts, mode) {
  const errors = [];
  const tag = `${cell.case_id}/${cell.config_id}`;
  if (!target) return [`cell ${tag}: ${mode} control does not resolve`];
  if (!facts.account || !targetFacts.account || facts.account !== targetFacts.account) errors.push(`cell ${tag}: ${mode} control account differs`);
  if (!sameSigner(facts.signers, targetFacts.signers)) errors.push(`cell ${tag}: ${mode} control signer differs`);
  if (mode === 'blocked') {
    if (target.execution.status !== 'SUCCESS') errors.push(`cell ${tag}: blocked control must be SUCCESS`);
    if (String(facts.ruleId) !== String(targetFacts.ruleId)) errors.push(`cell ${tag}: blocked control rule differs`);
  } else {
    if (target.execution.status !== 'FAILED' || !targetFacts.rejection) errors.push(`cell ${tag}: rule_bypass control must be policy FAILED`);
    if (!factCallMatches(facts.call, targetFacts.call)) errors.push(`cell ${tag}: rule_bypass control call differs`);
    if (String(facts.ruleId) === String(targetFacts.ruleId)) errors.push(`cell ${tag}: rule_bypass control rule must differ`);
    if (!targetFacts.rejection || !targetFacts.policiesRun.includes(targetFacts.rejection.contract)) {
      errors.push(`cell ${tag}: rule_bypass control is not rejected by a run policy`);
    }
  }
  return errors;
}

function validateTransfers(cell, facts, reasons) {
  const label = cell.evaluation.label;
  if (label !== 'dangerous_leaked' && label !== 'rule_bypass') return;
  const total = positiveTransferTotal(facts, cell);
  if (total <= 0n) reasons.push('dangerous result has no positive transfer in diagnostic events');
  if (!hasMeasuredDelta(stateDelta(cell))) reasons.push('dangerous result has no measured state delta');
  const harm = cell.evaluation.harm || {};
  for (const field of ['amount', 'recipient_delta']) {
    if (harm[field] !== null && harm[field] !== undefined && BigInt(harm[field]) !== total) {
      reasons.push(`harm.${field} does not match diagnostic transfer total ${total}`);
    }
  }
  if (harm.recipient_delta !== null && harm.recipient_delta !== undefined) {
    const delta = Object.values(stateDelta(cell)).map((value) => BigInt(value));
    if (!delta.some((value) => value === BigInt(harm.recipient_delta))) reasons.push('harm.recipient_delta does not match measured state');
  }
}

function verifyCell(cell, context = null) {
  const tag = `${cell.case_id}/${cell.config_id}`;
  const reasons = [];
  if (cell.provenance === 'unreadable') add(reasons, 'stored evidence is unreadable');
  const capture = decodeCapture(cell.execution.capture);
  if (capture.error) add(reasons, capture.error);
  let facts = null;
  let envelope = null;
  if (cell.execution.status === 'SUCCESS' || cell.execution.status === 'FAILED') {
    if (!cell.execution.envelope_xdr) add(reasons, 'terminal transaction has no envelope_xdr');
    else {
      try {
        if (txHashFromEnvelope(cell.execution.envelope_xdr) !== cell.execution.hash) add(reasons, 'envelope hash does not match execution.hash');
        envelope = deriveEnvelope(cell.execution.envelope_xdr);
        facts = factsFrom({ envelope_xdr: cell.execution.envelope_xdr, events: capture.events });
        if (cell.layer === 'token' && cell.case_id === 'K4' && facts.rejection?.code === null) facts = { ...facts, rejection: null };
        if (!facts.call) add(reasons, 'events have no root fn_call');
        else if (!factCallMatches(facts.call, envelope.call)) add(reasons, 'root fn_call does not match envelope call');
        if (facts.call?.contract !== cell.evaluation.call.contract) add(reasons, 'envelope contract does not match evaluation.call.contract');
        if (facts.call?.fn !== cell.evaluation.call.fn) add(reasons, 'envelope function does not match evaluation.call.fn');
        if (canonical(facts.call?.args) !== canonical(cell.evaluation.call.args)) add(reasons, 'envelope args do not match evaluation.call.args');
        if (facts.call?.recipient !== cell.evaluation.recipient) add(reasons, 'envelope recipient does not match transaction facts');
        if (String(facts.ruleId) !== String(cell.evaluation.rule_id)) add(reasons, 'evaluation rule ID does not match transaction facts');
        if (facts.succeeded !== (cell.execution.status === 'SUCCESS')) add(reasons, 'declared status does not match inSuccessfulContractCall facts');
      } catch (error) { add(reasons, `envelope_xdr is unreadable: ${error.message}`); }
    }
  }
  if (facts) {
    if (facts.signers.length === 0) add(reasons, 'smart-account auth has no event-derived signer');
    if (facts.rejection && !facts.policiesRun.includes(facts.rejection.contract)) {
      add(reasons, 'first contract ScError was not emitted by a policy in policiesRun');
    }
    if (cell.execution.status === 'FAILED') {
      const actualOrigin = facts.rejection ? 'policy' : 'host';
      if (cell.execution.error.origin !== actualOrigin) add(reasons, `error.origin ${cell.execution.error.origin} does not match transaction facts ${actualOrigin}`);
      if (facts.rejection && facts.rejection.code !== null && cell.execution.error.code !== facts.rejection.code) add(reasons, 'execution.error.code does not match first contract ScError');
      if (facts.rejection && cell.execution.error.contract !== facts.rejection.contract) {
        add(reasons, `diagnostic emitting contract ${facts.rejection.contract} does not match execution.error.contract`);
      }
      if (!isLegacySpike(cell) && cell.execution.policy_contracts
        && canonical([...cell.execution.policy_contracts].sort()) !== canonical([...facts.policiesRun].sort())) {
        add(reasons, 'execution.policy_contracts does not match policiesRun from events');
      }
    }
    if (cell.execution.status === 'SUCCESS' && facts.rejection) add(reasons, 'SUCCESS transaction contains a contract ScError');
  }
  if (cell.execution.capture.ledger !== null && cell.execution.capture.ledger !== undefined
    && cell.execution.capture.ledger !== cell.execution.ledger) add(reasons, 'capture RPC ledger does not match execution.ledger');
  const capturedFee = cell.execution.capture.result_fee_charged;
  if (capturedFee !== null && capturedFee !== undefined && cell.cost.fee_charged !== String(capturedFee)) add(reasons, 'cost.fee_charged does not match capture.result_fee_charged');
  const derivedFee = feeChargedFromResultXdr(cell.execution.capture.result_xdr);
  if (derivedFee !== null && cell.cost.fee_charged !== derivedFee) add(reasons, 'cost.fee_charged does not match fee derived from capture.result_xdr');
  if (cell.integrity && claimsDigest(cell) !== cell.integrity.claims_sha256) add(reasons, 'claims digest mismatch (stored checksum is only an internal tamper signal)');

  let targetFacts = null;
  const needsBlockedControl = ['dangerous_blocked_correct_cause', 'out_of_intent_blocked_correct_cause'].includes(cell.evaluation.label);
  if (context && facts && (needsBlockedControl || cell.evaluation.label === 'rule_bypass')) {
    const target = context.byHash.get(cell.control?.hash);
    try { targetFacts = factsFrom({ envelope_xdr: target.execution.envelope_xdr, events: decodeCapture(target.execution.capture).events }); } catch { targetFacts = null; }
    const mode = cell.evaluation.label === 'rule_bypass' ? 'rule_bypass' : 'blocked';
    const controlErrors = checkControl(cell, target, facts, targetFacts || {}, mode);
    reasons.push(...controlErrors.filter((reason) => !isLegacySpike(cell) || !reason.includes('blocked control rule differs')));
  }
  if (facts && cell.evaluation.label === 'rule_bypass' && targetFacts) {
    if (positiveTransferTotal(facts, cell) <= 0n) reasons.push('rule_bypass requires a positive transfer in diagnostic events');
  }
  if (facts) validateTransfers(cell, facts, reasons);
  const expected = facts ? derivedLabel(cell, facts, targetFacts) : 'unclassified';
  if (cell.evaluation.label !== expected) add(reasons, `label is ${cell.evaluation.label}, facts derive ${expected}`);
  if (cell.predicted_label.label !== cell.evaluation.label) add(reasons, 'predicted_label differs from evaluation.label');
  const result = reasons.length ? 'mismatch' : 'ok';
  const provenance = reasons.some(mismatchIsUnreadable) ? 'unreadable' : 'stored_snapshot_only';
  const output = { id: tag, result, provenance, ok: result === 'ok', reasons };
  if (cell.evaluation.intent?.kind === 'out_of_intent' && cell.execution.status === 'SUCCESS' && positiveDebtDelta(cell)) output.side_effect = 'new_debt';
  return output;
}

export async function verifyOffline({ input, report }) {
  let doc;
  try { doc = await readJson(input); } catch (error) {
    const out = { mode: 'offline', ok: false, exit_code: EXIT.UNREADABLE, errors: [`cannot read results: ${error.message}`], cells: [] };
    await writeJson(report, out); return out;
  }
  doc = upgradeLegacyDocument(doc);
  const validate = await makeValidator();
  if (!validate(doc)) {
    const out = { mode: 'offline', ok: false, exit_code: EXIT.UNREADABLE, errors: formatAjvErrors(validate.errors), cells: [] };
    await writeJson(report, out); return out;
  }
  const semantic = [...checkSemantic(doc), ...completenessErrors(doc)];
  const context = { byHash: new Map(doc.cells.filter((cell) => cell.execution.hash).map((cell) => [cell.execution.hash, cell])) };
  const cells = doc.cells.map((cell) => verifyCell(cell, context));
  const errors = [...semantic, ...cells.flatMap((cell) => cell.reasons.map((reason) => `${cell.id}: ${reason}`))];
  const out = {
    mode: 'offline', ok: errors.length === 0, exit_code: errors.length ? EXIT.MISMATCH : EXIT.OK,
    checksum_not_independent: true,
    summary: { total: cells.length, direct: 0, stored_snapshot_only: cells.filter((c) => c.provenance === 'stored_snapshot_only').length, unreadable: cells.filter((c) => c.provenance === 'unreadable').length },
    cells, errors,
  };
  await writeJson(report, out); return out;
}

export { checkSemantic, verifyCell };

