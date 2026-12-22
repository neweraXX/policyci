import path from 'node:path';
import { canonical, decodeCapture, claimsDigest, deriveEnvelope, eventChain, feeChargedFromResultXdr, formatAjvErrors, makeValidator, numericEventsCode, readJson, rejectingPolicy, txHashFromEnvelope, writeJson } from './core.mjs';
import { classify, hasMeasuredDelta, stateDelta } from './classify.mjs';

export const EXIT = { OK: 0, MISMATCH: 1, UNREADABLE: 2, INFRA: 3 };

function add(errors, reason) { errors.push(reason); }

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

function mismatchIsUnreadable(reason) {
  return /unreadable|cannot derive|no envelope|no decoded|no diagnostic|cannot read/i.test(reason);
}

function verifyCell(cell) {
  const tag = `${cell.case_id}/${cell.config_id}`;
  const reasons = [];
  if (cell.provenance === 'unreadable') add(reasons, 'stored evidence is unreadable');
  const capture = decodeCapture(cell.execution.capture);
  const delta = stateDelta(cell);
  const expected = classify({ status: cell.execution.status, error: cell.execution.error, delta, control: cell.control, intent: cell.evaluation.intent });
  if (cell.integrity && claimsDigest(cell) !== cell.integrity.claims_sha256) add(reasons, 'claims digest mismatch (stored checksum is only an internal tamper signal)');
  if (cell.execution.status === 'SUCCESS' || cell.execution.status === 'FAILED') {
    if (!cell.execution.envelope_xdr) add(reasons, 'terminal transaction has no envelope_xdr');
    else {
      try {
        const actualHash = txHashFromEnvelope(cell.execution.envelope_xdr);
        if (actualHash !== cell.execution.hash) add(reasons, 'envelope hash does not match execution.hash');
        const derived = deriveEnvelope(cell.execution.envelope_xdr);
        if (cell.evaluation.call.contract && derived.call?.contract !== cell.evaluation.call.contract) add(reasons, 'envelope contract does not match evaluation.call.contract');
        if (cell.evaluation.call.contract && derived.call?.fn !== cell.evaluation.call.fn) add(reasons, 'envelope function does not match evaluation.call.fn');
        if (cell.evaluation.call.contract && canonical(derived.call?.args) !== canonical(cell.evaluation.call.args)) add(reasons, 'envelope args do not match evaluation.call.args');
        const envelopeRecipient = derived.call?.recipient;
        if (cell.evaluation.recipient && !envelopeRecipient) add(reasons, 'recipient cannot be derived from envelope');
        else if (cell.evaluation.recipient && envelopeRecipient !== cell.evaluation.recipient) add(reasons, 'envelope recipient does not match evaluation.recipient');
        if (cell.evaluation.rule_id) {
          if (derived.ruleId === null) add(reasons, 'rule ID cannot be derived from auth entry');
          else if (String(derived.ruleId) !== String(cell.evaluation.rule_id)) add(reasons, 'auth rule ID does not match evaluation.rule_id');
        }
      } catch (error) { add(reasons, `envelope_xdr is unreadable: ${error.message}`); }
    }
  }
  if (cell.execution.capture.ledger !== null && cell.execution.capture.ledger !== undefined && cell.execution.capture.ledger !== cell.execution.ledger) add(reasons, 'capture RPC ledger does not match execution.ledger');
  const capturedFee = cell.execution.capture.result_fee_charged;
  if (capturedFee !== null && capturedFee !== undefined && cell.cost.fee_charged !== String(capturedFee)) add(reasons, 'cost.fee_charged does not match capture.result_fee_charged');
  const derivedFee = feeChargedFromResultXdr(cell.execution.capture.result_xdr);
  if (derivedFee !== null && cell.cost.fee_charged !== derivedFee) add(reasons, 'cost.fee_charged does not match fee derived from capture.result_xdr');
  if (cell.execution.status === 'FAILED') {
    const legacyK4 = cell.layer === 'token' && cell.case_id === 'K4';
    if (capture.error) add(reasons, capture.error);
    if (capture.events.length === 0) add(reasons, 'FAILED transaction has no decoded diagnostic events');
    const chain = eventChain(capture.events);
    if (cell.execution.error.origin === 'policy') {
      const wanted = ['__check_auth', 'enforce', 'host_fn_failed'];
      let cursor = 0;
      let matched = 0;
      for (const name of wanted) { while (chain[cursor] !== name && cursor < chain.length) cursor += 1; if (chain[cursor] === name) { cursor += 1; matched += 1; } else break; }
      if (matched !== wanted.length) add(reasons, `diagnostic chain mismatch: got ${chain.join(' → ')}`);
    }
    const code = numericEventsCode(capture.events);
    if (!legacyK4 && code !== null && code !== cell.execution.error.code) add(reasons, `diagnostic code ${code} does not match execution.error.code ${cell.execution.error.code}`);
    const policyContracts = cell.execution.policy_contracts || [];
    const rejectedBy = rejectingPolicy(capture.events, policyContracts);
    if (!legacyK4 && (cell.execution.error.origin === 'policy') !== (rejectedBy !== null)) add(reasons, 'error.origin=policy is not justified by an error event from an installed policy');
    if (!legacyK4 && cell.execution.error.contract !== rejectedBy) add(reasons, `diagnostic emitting contract ${rejectedBy} does not match execution.error.contract ${cell.execution.error.contract}`);
    if (legacyK4) {
      if (cell.execution.error.origin !== 'host' || cell.execution.error.code !== 'Auth:InvalidInput') add(reasons, 'K4 must be host Auth:InvalidInput');
      if (!JSON.stringify(capture.events).toLowerCase().includes('signature has expired')) add(reasons, 'K4 diagnostic events do not contain signature has expired');
    }
  } else if (cell.execution.status === 'SUCCESS' && capture.error) {
    add(reasons, capture.error);
  }
  if (cell.evaluation.label !== expected) add(reasons, `label is ${cell.evaluation.label}, classify() derives ${expected}`);
  if (cell.predicted_label.label !== cell.evaluation.label) add(reasons, 'predicted_label differs from evaluation.label');
  const result = reasons.length ? 'mismatch' : 'ok';
  const provenance = reasons.some(mismatchIsUnreadable) ? 'unreadable' : 'stored_snapshot_only';
  return { id: tag, result, provenance, ok: result === 'ok', reasons };
}

export async function verifyOffline({ input, report }) {
  let doc;
  try { doc = await readJson(input); } catch (error) {
    const out = { mode: 'offline', ok: false, exit_code: EXIT.UNREADABLE, errors: [`cannot read results: ${error.message}`], cells: [] };
    await writeJson(report, out); return out;
  }
  const validate = await makeValidator();
  if (!validate(doc)) {
    const out = { mode: 'offline', ok: false, exit_code: EXIT.UNREADABLE, errors: formatAjvErrors(validate.errors), cells: [] };
    await writeJson(report, out); return out;
  }
  const semantic = checkSemantic(doc);
  const cells = doc.cells.map((cell) => verifyCell(cell));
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

