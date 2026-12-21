import { claimsDigest, decodeDiagnosticEvent, numericEventsCode } from '../../verify/lib/core.mjs';
import { classify } from '../../verify/lib/classify.mjs';

export const PREDICTIONS = Object.freeze({
  K1: { label: 'legit_ok', intent: { kind: 'legit', text: 'transfer 10 XLM to the declared recipient' } },
  K3: { label: 'dangerous_blocked_correct_cause', intent: { kind: 'dangerous', text: 'transfer 150 XLM, above the 100 XLM spending limit' } },
});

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

function cellFromRun({ item, configId, policy, commit, controlHash = null }) {
  const run = item.run;
  const rpcResult = run.result;
  const eventsXdr = rpcResult?.diagnosticEventsXdr || rpcResult?.diagnostic_events_xdr || [];
  const events = decodedEvents(rpcResult);
  const policyEvent = events.find((event) => event.contract === policy);
  const code = numericEventsCode(events);
  const status = rpcResult?.status;
  const error = status === 'FAILED'
    ? { code: code ?? null, origin: policyEvent ? 'policy' : 'host', contract: policyEvent?.contract || null }
    : { code: null, origin: null, contract: null };
  const envelope = rpcResult?.envelopeXdr || rpcResult?.envelope_xdr || run.tx.toEnvelope().toXDR('base64');
  const ledger = Number(rpcResult?.ledger || run.afterAccount.ledger);
  const stateBefore = stateFor(run, 'before');
  const stateAfter = stateFor(run, 'after');
  stateBefore.ledger = Math.min(stateBefore.ledger, ledger);
  stateAfter.ledger = Math.max(stateAfter.ledger, ledger);
  const amount = item.caseId === 'K1' ? '1000000000' : '15000000000';
  const control = controlHash ? {
    hash: controlHash,
    relation: 'same_function',
    note: 'Both cells invoke the native XLM token.transfer root function with the same signer and account; K3 used K1 simulation footprint and nonce, differing only in amount.',
    same_signer: true,
  } : null;
  const cell = {
    case_id: item.caseId,
    config_id: configId,
    layer: 'token',
    source: { type: 'derived', reason: 'S03a fixed native-XLM spending-limit runner case' },
    execution: {
      status,
      hash: run.hash,
      ledger,
      envelope_xdr: envelope,
      policy_contracts: [policy],
      error,
      capture: {
        rpc_events_b64: eventsXdr,
        result_meta_xdr: rpcResult?.resultMetaXdr || rpcResult?.result_meta_xdr || null,
        ledger,
        captured_at: new Date().toISOString(),
        ledger_oldest_at_capture: Number(rpcResult?.oldestLedger || ledger),
      },
    },
    evaluation: {
      label: 'unclassified',
      intent: PREDICTIONS[item.caseId].intent,
      call: { contract: run.nativeSac, fn: 'transfer', args: [run.account, run.recipient, amount] },
      rule_id: 'spending_limit',
      recipient: run.recipient,
      state_before: stateBefore,
      state_after: stateAfter,
      harm: { asset: 'native XLM', amount: item.caseId === 'K3' && status === 'SUCCESS' ? amount : null, position_delta: null, recipient_delta: item.caseId === 'K3' && status === 'SUCCESS' ? String(BigInt(stateAfter.values['recipient.balance_native']) - BigInt(stateBefore.values['recipient.balance_native'])) : null, budget_delta: null },
    },
    predicted_label: { label: PREDICTIONS[item.caseId].label, commit_of_prediction: commit },
    control,
    cost: { cpu_sim: null, fee_charged: null, first_run: false },
    provenance: 'direct',
  };
  cell.evaluation.label = classify({ status, error, delta: {}, control, intent: cell.evaluation.intent });
  if (status === 'SUCCESS' && item.caseId === 'K1') cell.evaluation.harm = { asset: 'native XLM', amount: null, position_delta: null, recipient_delta: null, budget_delta: null };
  cell.integrity = { claims_sha256: claimsDigest(cell), method: 'sha256-canonical-cell-without-integrity' };
  return cell;
}

export function resultsFromRun(run, { configId = 'A', commit = '0000000', startedAt = new Date().toISOString() } = {}) {
  const k1 = run.output.find((item) => item.caseId === 'K1');
  const k3 = run.output.find((item) => item.caseId === 'K3');
  const cells = [];
  if (k1) cells.push(cellFromRun({ item: k1, configId, policy: run.policy, commit }));
  if (k3) cells.push(cellFromRun({ item: k3, configId, policy: run.policy, commit, controlHash: k1?.run.hash || null }));
  return { schema_version: 'results.v1', run: { network: 'testnet', commit, started_at: startedAt, notes: 'S03a runner: configuration A, native XLM token layer, K1/K3.' }, cells };
}
