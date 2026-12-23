import {
  canonical, claimsDigest, decodeCapture, deriveEnvelope, feeChargedFromResultXdr,
  formatAjvErrors, makeValidator, readJson, txHashFromEnvelope, writeJson,
} from './core.mjs';
import { callErrors, experimentFor, inventoryErrors, plannedCell } from './experiments.mjs';
import { factsFrom, sameSigner } from './facts.mjs';
import { deriveLabel, hasNewDebt, movedOut, stateDelta } from './label.mjs';

export const EXIT = { OK: 0, MISMATCH: 1, UNREADABLE: 2, INFRA: 3 };
// Per layer: what a theft takes, and the saved balance it lands in.
const THEFT = {
  token: { asset: 'native XLM', balance: 'recipient.balance_native' },
  protocol: { asset: 'XLM collateral', balance: 'xlm.delegate' },
};
const REWARD_THEFT = { asset: 'BLND rewards', balance: 'blnd.delegate' };

export const cellId = (cell) => `${cell.case_id}/${cell.config_id}`;
const same = (left, right) => canonical(left) === canonical(right);

/** Facts of every cell, read from its envelope and events. `eventsOf` chooses saved or network events. */
export function collectFacts(cells, { assets }, eventsOf = (cell) => cell.execution.capture.rpc_events_b64) {
  const facts = new Map();
  const errors = new Map();
  for (const cell of cells) {
    const { hash, envelope_xdr: envelope } = cell.execution;
    try {
      const capture = decodeCapture({ rpc_events_b64: eventsOf(cell) });
      if (capture.error) throw new Error(capture.error);
      facts.set(hash, factsFrom({ envelope_xdr: envelope, events: capture.events, assets }));
    } catch (error) { errors.set(hash, `transaction is unreadable: ${error.message}`); }
  }
  return { facts, errors };
}

// Who is who, per configuration: the account and key that signed, and the two recipients the plan names.
function rolesFor(plan, configId, cells, facts) {
  const recipientOf = (role) => {
    const planned = plan.cells.find((item) => item.config === configId && item.call.recipient === role);
    const cell = planned && cells.find((item) => item.config_id === configId && item.case_id === planned.case);
    return cell ? facts.get(cell.execution.hash)?.call?.recipient : null;
  };
  const first = facts.get(cells.find((cell) => cell.config_id === configId).execution.hash);
  return { account: first?.account, bot: first?.bot, destination: recipientOf('destination'), attacker: recipientOf('attacker') };
}

/** Cells planned under one rule must have used one rule on the ledger, and no other rule group may share it. */
function ruleErrors(doc, plan, facts) {
  const errors = [];
  const [groupOf, ruleOf] = [new Map(), new Map()];
  for (const cell of doc.cells) {
    const fact = facts.get(cell.execution.hash);
    const planned = plannedCell(plan, cell);
    if (!fact || !planned) continue;
    const group = `${cell.config_id}-${planned.rule ?? ''}`;
    const rule = `${fact.account}/${fact.ruleId}`;
    if ((ruleOf.get(group) ?? rule) !== rule || (groupOf.get(rule) ?? group) !== group) {
      errors.push(`${cellId(cell)}: rule ${fact.ruleId} does not fit the planned rule ${group}`);
    }
    ruleOf.set(group, ruleOf.get(group) ?? rule);
    groupOf.set(rule, groupOf.get(rule) ?? group);
  }
  return errors;
}

function planReasons(cell, facts, plan, roles) {
  const planned = plannedCell(plan, cell);
  if (!planned) return [];
  const reasons = [];
  if (!same(cell.evaluation.intent, planned.intent)) reasons.push('intent differs from experiment plan');
  if (cell.predicted_label.label !== planned.expected.label) reasons.push('predicted label differs from experiment plan');
  if (cell.evaluation.label !== planned.expected.label) reasons.push('label differs from experiment plan');
  if (cell.execution.error.code !== planned.expected.error_code) reasons.push('error code differs from experiment plan');
  if (facts.account !== roles.account) reasons.push('account differs within the configuration');
  if (facts.bot !== roles.bot) reasons.push('signing key differs within the configuration');
  if (facts.policiesInstalled.length !== plan.configurations[cell.config_id].policies.length) {
    reasons.push(`${facts.policiesInstalled.length} installed policies differ from configuration ${cell.config_id}`);
  }
  if (facts.call) reasons.push(...callErrors(facts.call, planned.call, plan, roles));
  return reasons;
}

function callReasons(cell, facts) {
  const { call, recipient, rule_id: ruleId } = cell.evaluation;
  const reasons = [...facts.authMismatch];
  if (txHashFromEnvelope(cell.execution.envelope_xdr) !== cell.execution.hash) reasons.push('envelope hash does not match execution.hash');
  const { recipient: actualRecipient, ...actual } = facts.call ?? {};
  const { recipient: _, ...signed } = deriveEnvelope(cell.execution.envelope_xdr).call ?? {};
  if (!same(actual, signed)) reasons.push('root fn_call does not match envelope call');
  if (actual.contract !== call.contract) reasons.push('envelope contract does not match evaluation.call.contract');
  if (actual.fn !== call.fn) reasons.push('envelope function does not match evaluation.call.fn');
  if (!same(actual.args, call.args)) reasons.push('envelope args do not match evaluation.call.args');
  if (actualRecipient !== recipient) reasons.push('envelope recipient does not match evaluation.recipient');
  if (facts.ruleId !== ruleId) reasons.push('rule ID does not match evaluation.rule_id');
  if (!facts.signers.length) reasons.push('no signer in the smart-account authorization');
  return reasons;
}

function outcomeReasons(cell, facts) {
  const { status, error, policy_contracts: policies } = cell.execution;
  const reasons = [];
  if (facts.succeeded !== (status === 'SUCCESS')) reasons.push('declared status does not match diagnostic facts');
  if (policies && !same([...policies].sort(), [...facts.policiesInstalled].sort())) {
    reasons.push('execution.policy_contracts does not match installed policies');
  }
  if (status !== 'FAILED') return reasons;
  const origin = facts.rejection ? 'policy' : 'host';
  if (error.origin !== origin) reasons.push(`error.origin ${error.origin} does not match transaction facts ${origin}`);
  if (error.contract !== (facts.rejection?.contract ?? null)) {
    reasons.push('diagnostic emitting contract does not match execution.error.contract');
  }
  if (facts.rejection && error.code !== facts.rejection.code) reasons.push('execution.error.code does not match the policy error');
  if (error.code === 'Auth:InvalidInput' && !/signature has expired/i.test(facts.hostError?.message ?? '')) {
    reasons.push('expired signature is not in the events');
  }
  return reasons;
}

function accountingReasons(cell) {
  const { execution: { capture, ledger }, cost, evaluation: { state_before: before, state_after: after } } = cell;
  const reasons = [];
  if (capture.ledger != null && capture.ledger !== ledger) reasons.push('capture ledger does not match execution.ledger');
  if (before && before.ledger > ledger) reasons.push('state_before ledger is after transaction');
  if (after && after.ledger < ledger) reasons.push('state_after ledger is before transaction');
  for (const fee of [capture.result_fee_charged, feeChargedFromResultXdr(capture.result_xdr)]) {
    if (fee != null && cost.fee_charged !== String(fee)) reasons.push('cost.fee_charged does not match the saved transaction result');
  }
  if (cell.integrity && claimsDigest(cell) !== cell.integrity.claims_sha256) reasons.push('claims digest mismatch (internal tamper signal)');
  return reasons;
}

function controlReasons(cell, facts, control, controlFacts) {
  if (!control || !controlFacts) return ['control does not resolve'];
  const reasons = [];
  if (facts.account !== controlFacts.account) reasons.push('control account differs');
  if (!sameSigner(facts.signers, controlFacts.signers)) reasons.push('control signer differs');
  if (cell.evaluation.label === 'rule_bypass') {
    if (!controlFacts.rejection) reasons.push('rule_bypass control was not rejected by a policy');
    if (!same(facts.call, controlFacts.call)) reasons.push('rule_bypass control call differs');
    if (facts.ruleId === controlFacts.ruleId) reasons.push('rule_bypass control rule must differ');
  } else {
    if (!controlFacts.succeeded) reasons.push('blocked control did not succeed');
    if (facts.ruleId !== controlFacts.ruleId) reasons.push('blocked control rule differs');
  }
  return reasons;
}

function harmReasons(cell, facts) {
  const { harm, intent } = cell.evaluation;
  const reasons = [];
  const taken = movedOut(facts, intent.kind);
  const expected = facts.call?.fn === 'claim' ? REWARD_THEFT : THEFT[cell.layer];
  const saved = BigInt(stateDelta(cell)[expected.balance] ?? 0);
  if (harm.asset !== expected.asset) reasons.push('harm.asset does not match the transferred asset');
  if (saved !== taken) reasons.push(`saved recipient balance changed by ${saved}, events transfer ${taken}`);
  for (const field of ['amount', 'recipient_delta']) {
    if (harm[field] != null && BigInt(harm[field]) !== taken) reasons.push(`harm.${field} does not match the ${taken} transferred`);
  }
  return reasons;
}

function checkCell(cell, { plan, roles, facts: allFacts, byHash }) {
  const facts = allFacts.get(cell.execution.hash);
  const { label } = cell.evaluation;
  const reasons = [
    ...planReasons(cell, facts, plan, roles.get(cell.config_id)),
    ...callReasons(cell, facts), ...outcomeReasons(cell, facts), ...accountingReasons(cell),
  ];
  const control = byHash.get(cell.control?.hash);
  const controlFacts = allFacts.get(cell.control?.hash);
  if (label.endsWith('_blocked_correct_cause') || label === 'rule_bypass') {
    reasons.push(...controlReasons(cell, facts, control, controlFacts));
  }
  if (['dangerous_leaked', 'rule_bypass'].includes(label)) reasons.push(...harmReasons(cell, facts));
  const derived = deriveLabel({ status: cell.execution.status, intent: cell.evaluation.intent, facts, controlFacts });
  if (label !== derived) reasons.push(`label is ${label}, facts derive ${derived}`);
  return reasons;
}

function documentErrors(doc, plan) {
  const errors = inventoryErrors(doc, plan);
  const hashes = doc.cells.map((cell) => cell.execution.hash);
  if (new Set(hashes).size !== hashes.length) errors.push('a transaction hash is used by more than one cell');
  for (const cell of doc.cells) {
    if (cell.predicted_label.commit_of_prediction !== doc.run.commit) {
      errors.push(`${cellId(cell)}: prediction commit differs from run.commit`);
    }
  }
  return errors;
}

/** Judges every cell against the plan and one shared set of facts. `observed` adds reasons found on the network. */
export function judge(doc, plan, { facts, errors: unreadable }, observed = new Map()) {
  const byHash = new Map(doc.cells.map((cell) => [cell.execution.hash, cell]));
  const roles = new Map(doc.cells.map(({ config_id: id }) => [id, rolesFor(plan, id, doc.cells, facts)]));
  const context = { plan, roles, facts, byHash };
  const cells = doc.cells.map((cell) => {
    const { hash } = cell.execution;
    const failure = unreadable.get(hash);
    const reasons = [...(observed.get(hash) ?? []), ...(failure ? [failure] : checkCell(cell, context))];
    const result = { id: cellId(cell), ok: !reasons.length, provenance: failure ? 'unreadable' : 'stored_snapshot_only', reasons };
    if (cell.evaluation.intent.kind === 'out_of_intent' && hasNewDebt(cell)) result.side_effect = 'new_debt';
    return result;
  });
  const errors = [...documentErrors(doc, plan), ...ruleErrors(doc, plan, facts), ...cells.flatMap(({ id, reasons }) => reasons.map((reason) => `${id}: ${reason}`))];
  return { cells, errors };
}

export function summarize(cells) {
  const count = (provenance) => cells.filter((cell) => cell.provenance === provenance).length;
  return {
    total: cells.length, direct: count('direct'),
    stored_snapshot_only: count('stored_snapshot_only'), unreadable: count('unreadable'),
  };
}

/** Reads the document and its plan, or returns the errors that make checking impossible. */
export async function loadRun(input, experiment) {
  try {
    const doc = await readJson(input);
    const validate = await makeValidator();
    if (!validate(doc)) return { errors: formatAjvErrors(validate.errors) };
    const plan = await experimentFor(input, experiment);
    return plan ? { doc, plan } : { errors: ['no experiment plan for this file; pass --experiment'] };
  } catch (error) { return { errors: [`cannot read results: ${error.message}`] }; }
}

export async function finish(report, out) {
  await writeJson(report, out);
  return out;
}

export async function verifyOffline({ input, report, experiment = null }) {
  const mode = 'offline';
  const { doc, plan, errors: unusable } = await loadRun(input, experiment);
  if (unusable) return finish(report, { mode, ok: false, exit_code: EXIT.UNREADABLE, errors: unusable, cells: [] });
  const { cells, errors } = judge(doc, plan, collectFacts(doc.cells, plan));
  return finish(report, {
    mode, ok: !errors.length, exit_code: errors.length ? EXIT.MISMATCH : EXIT.OK,
    checksum_not_independent: true, summary: summarize(cells), cells, errors,
  });
}
