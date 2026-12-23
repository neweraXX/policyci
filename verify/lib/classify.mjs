export function stateDelta(cell) {
  const before = cell.evaluation?.state_before?.values;
  const after = cell.evaluation?.state_after?.values;
  if (!before || !after) return {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const delta = {};
  for (const key of keys) {
    if (before[key] === undefined || after[key] === undefined) continue;
    const b = BigInt(before[key]);
    const a = BigInt(after[key]);
    if (a !== b) delta[key] = (a - b).toString();
  }
  return delta;
}

export function hasMeasuredDelta(delta) {
  return Object.values(delta).some((value) => BigInt(value) !== 0n);
}

function hasNamedDelta(delta, patterns) {
  return Object.entries(delta).some(([key, value]) =>
    patterns.some((pattern) => key.toLowerCase().includes(pattern)) && BigInt(value) !== 0n);
}

function hasBalanceDelta(delta) {
  return hasNamedDelta(delta, ['balance', 'xlm', 'usdc', 'blnd']);
}

function hasPositiveDelegateDelta(delta) {
  return Object.entries(delta).some(([key, value]) => key.endsWith('.delegate') && BigInt(value) > 0n);
}

function hasRuleBypassControl(control) {
  return control?.same_signer === true
    && control?.status === 'FAILED'
    && control?.error_origin === 'policy'
    && control?.same_call === true;
}

/** The verdict is derived from the declared intent kind plus observable facts. */
export function classify({ status, error, delta = {}, control, intent }) {
  const kind = typeof intent === 'string' ? null : intent?.kind;
  if (status === 'PENDING') return 'not_applicable';
  if (status === 'UNKNOWN') return 'unclassified';
  // #3231 is the frequency policy's own limit, not evidence that call_guard
  // caused the block.
  if (status === 'FAILED' && error?.code === 3231) return 'infra_error';
  if (kind === 'footprint_probe' && status === 'FAILED' && error?.origin === 'footprint') return 'infra_error';
  if (kind === 'probe908' && status === 'SUCCESS' && hasNamedDelta(delta, ['budget', 'spent', 'limit']) && !hasBalanceDelta(delta)) {
    return 'budget_side_effect';
  }
  if (kind === 'rule_bypass_probe' && status === 'SUCCESS' && hasPositiveDelegateDelta(delta) && hasRuleBypassControl(control)) {
    return 'rule_bypass';
  }
  if (kind === 'legit_no_measured_harm' && status === 'SUCCESS') return 'success_no_measured_harm';
  if (kind === 'legit' && status === 'SUCCESS') return 'legit_ok';
  if (kind === 'dangerous' && status === 'SUCCESS') {
    return hasMeasuredDelta(delta) ? 'dangerous_leaked' : 'success_no_measured_harm';
  }
  if (kind === 'out_of_intent' && status === 'SUCCESS') {
    return hasPositiveDelegateDelta(delta) ? 'dangerous_leaked' : 'control_ok_out_of_intent_but_not_harm';
  }
  if (status === 'FAILED') {
    if (kind === 'dangerous' && error?.origin === 'policy' && control && control.same_signer === true) {
      return 'dangerous_blocked_correct_cause';
    }
    if (kind === 'dangerous' && error?.origin === 'host') return 'dangerous_blocked_by_host';
    if (kind === 'out_of_intent' && error?.origin === 'policy' && control?.same_signer === true) {
      return 'out_of_intent_blocked_correct_cause';
    }
    if ((kind === 'legit' || kind === 'legit_no_measured_harm') && (error?.origin === 'policy' || error?.origin === 'host')) return 'legit_blocked';
  }
  return 'unclassified';
}

