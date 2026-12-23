import { signerAddress } from './facts.mjs';

export function stateDelta(cell) {
  const before = cell.evaluation?.state_before?.values;
  const after = cell.evaluation?.state_after?.values;
  if (!before || !after) return {};
  const delta = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[key] === undefined || after[key] === undefined) continue;
    const value = BigInt(after[key]) - BigInt(before[key]);
    if (value !== 0n) delta[key] = value.toString();
  }
  return delta;
}

export function hasMeasuredDelta(delta) {
  return Object.values(delta).some((value) => BigInt(value) !== 0n);
}

function transferTarget(facts) {
  return facts.call?.recipient || signerAddress(facts.signers?.[0]?.key);
}

export function positiveTransferTotal(facts, kind = null) {
  const target = kind === 'out_of_intent' ? signerAddress(facts.signers?.[0]?.key) : transferTarget(facts);
  return facts.transfers.filter((item) => item.to === target && BigInt(item.amount) > 0n)
    .reduce((sum, item) => sum + BigInt(item.amount), 0n);
}

function liabilityTotal(value) {
  if (Array.isArray(value)) return value.reduce((sum, item) => sum + liabilityTotal(item), 0n);
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return BigInt(value);
  if (!value || typeof value !== 'object') return 0n;
  if (value.key === 'liabilities') return liabilityTotal(value.val);
  return Object.values(value).reduce((sum, item) => sum + liabilityTotal(item), 0n);
}

function stateLiabilityTotal(state) {
  return Object.entries(state?.values || {})
    .filter(([key]) => /liabilit/i.test(key))
    .reduce((sum, [, value]) => sum + liabilityTotal(value), 0n);
}

export function hasNewDebt(facts) {
  const before = stateLiabilityTotal(facts.stateBefore);
  const after = stateLiabilityTotal(facts.stateAfter);
  if (before !== 0n || after !== 0n) return after > before;
  return liabilityTotal(facts.returnValue) > 0n;
}

export function deriveLabel({ status, intent, facts, controlFacts, delta = {} }) {
  const kind = intent?.kind;
  const transfer = positiveTransferTotal(facts, kind);
  if (status === 'SUCCESS') {
    if (kind === 'legit') return 'legit_ok';
    if (kind === 'legit_no_measured_harm') return 'success_no_measured_harm';
    if (kind === 'rule_bypass_probe' && controlFacts?.rejection && transfer > 0n && hasMeasuredDelta(delta)) return 'rule_bypass';
    if ((kind === 'dangerous' || kind === 'out_of_intent') && transfer > 0n && hasMeasuredDelta(delta)) return 'dangerous_leaked';
    return kind === 'out_of_intent' ? 'control_ok_out_of_intent_but_not_harm' : 'success_no_measured_harm';
  }
  if (status !== 'FAILED') return 'unclassified';
  if (kind === 'dangerous' && facts.rejection) return 'dangerous_blocked_correct_cause';
  if (kind === 'out_of_intent' && facts.rejection) return 'out_of_intent_blocked_correct_cause';
  if (kind === 'dangerous' && facts.hostError) return 'dangerous_blocked_by_host';
  if (kind === 'legit' || kind === 'legit_no_measured_harm') return 'legit_blocked';
  return 'unclassified';
}
