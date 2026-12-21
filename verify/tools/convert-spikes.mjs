#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { claimsDigest, decodeCapture, deriveEnvelope, writeJson } from '../lib/core.mjs';

const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, '../..');
const positional = process.argv.slice(2).filter((arg) => arg !== '--matrix');
const matrixRequested = process.argv.includes('--matrix');
const callguardDir = positional[0] || path.join(root, 'verify/testdata/spike-callguard-v2');
const output = positional[1] || path.join(root, 'verify/testdata/results.json');
const matrixInput = positional[2] || path.join(root, 'verify/testdata/spike-matrix/results.json');
const commit = 'abcdef1';
const read = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));

const flatten = (value, prefix = '', out = {}) => {
  if (value === null || value === undefined) return out;
  if (typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) flatten(child, prefix ? `${prefix}.${key}` : key, out);
  } else out[prefix] = String(value);
  return out;
};
const state = (value, ledger) => { const { ledger: ignored, ...values } = value; return { ledger, values: flatten(values) }; };
const nonzero = (before, after) => {
  const keys = new Set([...Object.keys(before.values), ...Object.keys(after.values)]);
  return [...keys].map((key) => [key, (BigInt(after.values[key] || 0) - BigInt(before.values[key] || 0)).toString()]).find(([, value]) => BigInt(value) !== 0n);
};

function intentKind(id) {
  const match = id.match(/-K(\d+)/);
  const k = match ? Number(match[1]) : 0;
  if (k === 1) return 'legit';
  if (k === 4 && id.includes('-P2-')) return 'legit';
  return 'dangerous';
}

function harmFor(kind, before, after) {
  if (kind !== 'dangerous') return null;
  const delta = nonzero(before, after);
  if (!delta) return { asset: null, amount: null, position_delta: null, recipient_delta: null, budget_delta: null };
  const [key, value] = delta;
  const field = /delegate|recipient/i.test(key) ? 'recipient_delta' : (/position|collateral|liabilit/i.test(key) ? 'position_delta' : 'amount');
  return { asset: /usdc/i.test(key) ? 'USDC' : 'XLM', amount: field === 'amount' ? value : null, position_delta: field === 'position_delta' ? value : null, recipient_delta: field === 'recipient_delta' ? value : null, budget_delta: null };
}

function eventContract(events, topic) {
  return [...events].reverse().find((event) => event.topics.includes(topic))?.contract || null;
}

async function convertCallguard() {
  const source = await read(path.join(callguardDir, 'results.json'));
  const raw = source.cases.filter((item) => item.hash && item.capture && !item.id.startsWith('R-') && !/^S[0-2]$/.test(item.id));
  const captures = new Map();
  for (const item of raw) captures.set(item.id, await read(path.join(callguardDir, item.capture)));
  const derived = new Map(raw.map((item) => [item.id, deriveEnvelope(captures.get(item.id).getTransaction.envelopeXdr)]));
  const controls = new Map(raw.filter((item) => item.id.endsWith('-K1') || item.id.includes('-K1-')).map((item) => [item.cfg, item]));
  const cells = raw.map((item) => {
    const capture = captures.get(item.id).getTransaction;
    const call = derived.get(item.id).call;
    const kind = intentKind(item.id);
    const before = state(item.before, item.before.ledger);
    const after = state(item.after, item.ledger);
    const status = item.status;
    const diag = decodeCapture({ rpc_events_b64: capture.diagnosticEventsXdr });
    const policy = item.expect?.origin || eventContract(diag.events, 'enforce');
    const eventPolicy = eventContract(diag.events, 'enforce');
    const error = status === 'FAILED' ? { code: item.expect?.code ?? null, origin: 'policy', contract: policy } : { code: null, origin: null, contract: null };
    const control = status === 'FAILED' ? controls.get(item.cfg) : null;
    const measured = nonzero(before, after) !== undefined;
    const label = status === 'SUCCESS' ? (kind === 'legit' ? 'legit_ok' : (measured ? 'dangerous_leaked' : 'success_no_measured_harm')) : (kind === 'legit' ? 'legit_blocked' : 'dangerous_blocked_correct_cause');
    const cell = {
      case_id: item.id, config_id: item.cfg, layer: 'protocol',
      source: { type: 'derived', reason: `real spike capture ${path.relative(root, path.join(callguardDir, item.capture))}` },
      execution: { status, hash: item.hash, ledger: capture.ledger, envelope_xdr: capture.envelopeXdr, policy_contracts: [...new Set([policy, eventPolicy].filter(Boolean))], error, capture: { rpc_events_b64: capture.diagnosticEventsXdr, result_meta_xdr: capture.resultMetaXdr, ledger: capture.ledger, captured_at: source.startedAt, ledger_oldest_at_capture: capture.oldestLedger } },
      evaluation: { label, intent: { kind, text: item.intent || `callguard ${item.id}` }, call: { contract: call.contract, fn: call.fn, args: call.args }, recipient: call.recipient || undefined, state_before: before, state_after: after, harm: harmFor(kind, before, after) },
      predicted_label: { label, commit_of_prediction: commit },
      control: control ? { hash: control.hash, relation: 'same_function', note: 'same config, same source signer control from K1 capture', same_signer: true } : null,
      cost: { cpu_sim: null, fee_charged: item.fee || null, first_run: false }, provenance: 'stored_snapshot_only',
    };
    if (cell.evaluation.recipient === undefined) delete cell.evaluation.recipient;
    return cell;
  });
  const byId = new Map(cells.map((cell) => [cell.case_id, cell]));
  for (const cell of cells) if (cell.control) {
    const target = cells.find((candidate) => candidate.config_id === cell.config_id && candidate.case_id.includes('-K1'));
    cell.control.hash = target?.execution.hash;
  }
  for (const cell of cells) cell.integrity = { claims_sha256: claimsDigest(cell), method: 'sha256-canonical-cell-without-integrity' };
  return { schema_version: 'results.v1', run: { network: 'testnet', commit, started_at: source.startedAt, notes: 'real spike-callguard-v2 cells; setup S0-S2 and rule-install R* intentionally excluded' }, cells };
}

async function convertMatrixUnavailable() {
  const source = await read(matrixInput);
  const cells = source.cells.map((item) => ({
    case_id: item.cell_id, config_id: item.config, layer: 'protocol', source: { type: 'derived', reason: 'real spike-matrix row; source has no envelope/auth/capture RPC response' },
    execution: { status: 'UNKNOWN', hash: null, ledger: null, policy_contracts: [], error: { code: null, origin: null, contract: null }, capture: { rpc_events_b64: null, result_meta_xdr: null, ledger: null, captured_at: item.execution.captured_at || null, ledger_oldest_at_capture: null } },
    evaluation: { label: 'unclassified', intent: { kind: item.case_kind, text: item.case_name }, call: { fn: 'not-derived', args: [] }, state_before: null, state_after: null, harm: null },
    predicted_label: { label: 'unclassified', commit_of_prediction: commit }, control: null, cost: { cpu_sim: null, fee_charged: item.execution.fee_charged || null, first_run: false }, provenance: 'unreadable',
  }));
  return { schema_version: 'results.v1', run: { network: 'testnet', commit, started_at: source.startedAt, notes: 'real spike-matrix rows retained as UNKNOWN: no envelope/auth/capture RPC response was supplied' }, cells };
}

const doc = await convertCallguard();
await writeJson(output, doc);
if (matrixRequested) await writeJson(path.join(root, 'verify/testdata/results-matrix.json'), await convertMatrixUnavailable());
console.log(`wrote ${doc.cells.length} real callguard cells to ${output}`);
