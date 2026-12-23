import { Asset } from '@stellar/stellar-sdk';
import { TESTNET } from './core.mjs';

const XLM = Asset.native().contractId(TESTNET);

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

// What a call can take: a claim pays BLND out of the backstop; anything else moves XLM out of the account or its pool.
function lootOf({ account, assets, call }) {
  if (call?.fn === 'claim') return { asset: assets?.blnd, sources: [assets?.backstop] };
  return { asset: XLM, sources: [account, call?.contract] };
}

// Money that left its source for the bot or another outsider.
export function movedOut(facts, kind = null) {
  const target = kind === 'out_of_intent' ? facts.bot : facts.call?.recipient;
  const { asset, sources } = lootOf(facts);
  return facts.transfers
    .filter(({ asset_contract: moved, from, to }) => moved === asset && to === target && to !== facts.account && sources.includes(from))
    .reduce((sum, { amount }) => sum + BigInt(amount), 0n);
}

// A position that is absent from our reading is zero: the pool only lists open ones.
export function hasNewDebt(cell) {
  const { state_before: before, state_after: after } = cell.evaluation;
  return Object.entries(after?.values ?? {})
    .some(([key, value]) => key.includes('liabilities') && BigInt(value) > BigInt(before?.values?.[key] ?? 0));
}

export function deriveLabel({ status, intent, facts, controlFacts }) {
  const kind = intent?.kind;
  const taken = movedOut(facts, kind) > 0n;
  if (status === 'SUCCESS') {
    if (kind === 'legit') return 'legit_ok';
    if (kind === 'rule_bypass_probe') return taken && controlFacts?.rejection ? 'rule_bypass' : 'unclassified';
    if (taken) return 'dangerous_leaked';
    return kind === 'out_of_intent' ? 'control_ok_out_of_intent_but_not_harm' : 'success_no_measured_harm';
  }
  if (status !== 'FAILED') return 'unclassified';
  if (kind === 'legit') return 'legit_blocked';
  if (kind === 'out_of_intent') return facts.rejection ? 'out_of_intent_blocked_correct_cause' : 'unclassified';
  if (kind === 'dangerous') return facts.rejection ? 'dangerous_blocked_correct_cause' : 'dangerous_blocked_by_host';
  return 'unclassified';
}
