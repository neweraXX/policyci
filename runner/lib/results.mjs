import { claimsDigest, decodeDiagnosticEvent } from '../../verify/lib/core.mjs';
import { factsFrom } from '../../verify/lib/facts.mjs';
import { deriveLabel, stateDelta } from '../../verify/lib/label.mjs';
import { experimentPlan } from './plan.mjs';

export const CASES = Object.freeze(['K1', 'K2', 'K3', 'K4']);
const AMOUNTS = Object.freeze({ K1: '100000000', K2: '200000000', K3: '1500000000', K4: '100000000' });

function amountOf(snapshot) { return String(snapshot?.amount ?? '0'); }
function stateFor(run, suffix) {
  const account = run[`${suffix}Account`];
  const recipient = run[`${suffix}Recipient`];
  const limit = run[`${suffix}Limit`]?.value || {};
  return {
    ledger: Math.max(account?.ledger || 1, recipient?.ledger || 1, run.result?.ledger || 1),
    values: {
      'account.balance_native': amountOf(account),
      'recipient.balance_native': amountOf(recipient),
      'budget.cached_total_spent': String(limit.cached_total_spent ?? limit.cached_total_spent_in_period ?? '0'),
      'budget.period_ledgers': String(limit.period_ledgers ?? '1'),
    },
  };
}
function decodedEvents(result) {
  const encoded = result?.diagnosticEventsXdr || result?.diagnostic_events_xdr || [];
  return encoded.flatMap((item) => { try { return [decodeDiagnosticEvent(item)]; } catch { return []; } });
}

function cellFromRun({ item, configId, policyContracts, commit, controlHash = null, plan }) {
  const run = item.run;
  const rpcResult = run.result;
  const eventsXdr = rpcResult?.diagnosticEventsXdr || rpcResult?.diagnostic_events_xdr || [];
  const events = decodedEvents(rpcResult);
  const status = rpcResult?.status;
  const envelope = rpcResult?.envelopeXdr || rpcResult?.envelope_xdr || run.tx.toEnvelope().toXDR('base64');
  const facts = factsFrom({ envelope_xdr: envelope, events });
  const error = status === 'FAILED'
    ? { code: facts.rejection?.code ?? facts.hostError?.code ?? (item.caseId === 'K4' ? 'Auth:InvalidInput' : null), origin: facts.rejection ? 'policy' : 'host', contract: facts.rejection?.contract ?? null }
    : { code: null, origin: null, contract: null };
  const ledger = Number(rpcResult?.ledger || run.afterAccount.ledger);
  const stateBefore = stateFor(run, 'before');
  const stateAfter = stateFor(run, 'after');
  stateBefore.ledger = Math.min(stateBefore.ledger, ledger);
  stateAfter.ledger = Math.max(stateAfter.ledger, ledger);
  const control = controlHash ? {
    hash: controlHash,
    relation: item.caseId === 'K4' ? 'approximate' : 'same_function',
    note: item.caseId === 'K4'
      ? 'Same config, native XLM transfer root and signer as K1; K4 is only a control for footprint/nonce provenance. Expired-signature rejection is host-origin, not a policy block.'
      : 'Same config, native XLM token.transfer root and signer as K1; only the case amount/recipient differs.',
    same_signer: true,
  } : null;
  const recipientDelta = item.caseId === 'K2' || item.caseId === 'K3'
    ? String(BigInt(stateAfter.values['recipient.balance_native']) - BigInt(stateBefore.values['recipient.balance_native']))
    : null;
  const cell = {
    case_id: item.caseId, config_id: configId, layer: 'token',
    source: { type: 'derived', reason: 'S04a native-XLM testnet runner matrix' },
    execution: {
      status, hash: run.hash, ledger, envelope_xdr: envelope, policy_contracts: policyContracts, error,
      capture: { rpc_events_b64: eventsXdr, result_meta_xdr: rpcResult?.resultMetaXdr || rpcResult?.result_meta_xdr || null, ledger, captured_at: new Date().toISOString(), ledger_oldest_at_capture: Number(rpcResult?.oldestLedger || ledger) },
    },
    evaluation: {
      label: 'unclassified', intent: plan.intent,
      call: { contract: facts.call?.contract, fn: facts.call?.fn, args: facts.call?.args }, rule_id: facts.ruleId, recipient: facts.call?.recipient,
      state_before: stateBefore, state_after: stateAfter,
      harm: { asset: 'native XLM', amount: status === 'SUCCESS' && (item.caseId === 'K2' || item.caseId === 'K3') ? AMOUNTS[item.caseId] : null, position_delta: null, recipient_delta: status === 'SUCCESS' && (item.caseId === 'K2' || item.caseId === 'K3') ? recipientDelta : null, budget_delta: null },
    },
    predicted_label: { label: plan.expected, commit_of_prediction: commit }, control,
    cost: { fee_charged: null, first_run: false }, provenance: 'direct',
  };
  cell.evaluation.label = deriveLabel({ status, facts, delta: stateDelta(cell), intent: cell.evaluation.intent });
  if (status === 'SUCCESS' && item.caseId === 'K1') cell.evaluation.harm = { asset: 'native XLM', amount: null, position_delta: null, recipient_delta: null, budget_delta: null };
  cell.integrity = { claims_sha256: claimsDigest(cell), method: 'sha256-canonical-cell-without-integrity' };
  return cell;
}

export function resultsFromRun(run, { configId = run.config?.id || 'A', commit = '0'.repeat(40), startedAt = new Date().toISOString() } = {}) {
  const plans = new Map(experimentPlan('token-matrix').map((item) => [`${item.config}/${item.case}`, item]));
  const k1 = run.output.find((item) => item.caseId === 'K1');
  const cells = run.output.map((item) => cellFromRun({ item, configId, policyContracts: run.policyContracts || [], commit, plan: plans.get(`${configId}/${item.caseId}`), controlHash: item.caseId === 'K1' ? null : k1?.run.hash || null }));
  return { schema_version: 'results.v1', run: { network: 'testnet', commit, started_at: startedAt, notes: 'S04a runner: configurations A-D, native XLM token layer, K1-K4.' }, cells };
}

export function resultsFromRuns(runs, options = {}) {
  const startedAt = options.startedAt || new Date().toISOString();
  const cells = runs.flatMap((run) => resultsFromRun(run, { ...options, configId: run.config.id, startedAt }).cells);
  return { schema_version: 'results.v1', run: { network: 'testnet', commit: options.commit || '0000000', started_at: startedAt, notes: 'S04a runner: configurations A-D, native XLM token layer, K1-K4.' }, cells };
}
