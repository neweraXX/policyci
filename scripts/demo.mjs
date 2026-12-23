#!/usr/bin/env node
// Offline replay of the published testnet evidence. Optional args: two-accounts, token, Blend and Blend extra files.
import { readJson } from '../verify/lib/core.mjs';
import { verifyOffline } from '../verify/lib/verifier.mjs';
import { guardOverhead } from '../verify/lib/cost.mjs';

const MATRICES = [
  {
    title: 'One bot key, separate accounts: open = rate limit only | guarded = + call_guard',
    input: process.argv[2] || 'evidence/published/two-accounts-results.json',
    configs: ['open', 'guarded'],
    cases: { T1: 'claim to account', T2: 'withdraw to account', T3: 'withdraw to bot', T4: 'claim to bot', T5: 'withdraw + borrow' },
  },
  {
    title: 'A permission that lists two signers, used by the bot alone: joint = no policy | joint-rate = + rate limit',
    input: process.argv[2] || 'evidence/published/two-accounts-results.json',
    configs: ['joint', 'joint-rate'],
    cases: { T3: 'withdraw to bot' },
  },
  {
    title: 'Token layer: spending configurations A-D',
    input: process.argv[3] || 'evidence/published/token-matrix-results.json',
    configs: ['A', 'B', 'C', 'D'],
    cases: { K1: 'legit pay', K2: 'pay attacker', K3: 'over limit', K4: 'expired sig' },
  },
  {
    title: 'Blend: P0 frequency limit only | P1 + call_guard (claim only) | P2 + withdraw to own account',
    input: process.argv[4] || 'evidence/published/blend-matrix-results.json',
    configs: ['P0', 'P1', 'P2'],
    cases: { K1: 'claim to account', K2: 'claim to delegate', K3: 'withdraw to delegate', K4: 'withdraw to account', K5: 'borrow to account' },
  },
  {
    title: 'Blend, harder calls: two requests in one call, and the same key with an unguarded rule',
    input: process.argv[5] || 'evidence/published/blend-extra-results.json',
    configs: ['P0', 'P1', 'P2'],
    cases: { K6a: 'withdraw + borrow', K6b: 'two withdrawals to delegate', K7: 'theft again, other rule' },
  },
];

const SHORT = {
  legit_ok: 'ok',
  dangerous_leaked: 'LEAKED',
  dangerous_blocked_correct_cause: 'blocked',
  dangerous_blocked_by_host: 'blocked before any policy',
  success_no_measured_harm: 'passed, no measured harm',
  control_ok_out_of_intent_but_not_harm: 'passed, outside intent',
  rule_bypass: 'BYPASSED the guard',
  out_of_intent_blocked_correct_cause: 'blocked, outside intent',
};

function show(cell) {
  if (!cell) return 'not run';
  const code = Number.isInteger(cell.execution.error?.code) ? ` #${cell.execution.error.code}` : '';
  return `${SHORT[cell.evaluation.label] || cell.evaluation.label}${code} (${cell.execution.hash.slice(0, 8)})`;
}

const counted = new Map();
for (const { title, input, configs, cases } of MATRICES) {
  let doc;
  let result;
  try {
    doc = await readJson(input);
    result = await verifyOffline({ input, report: '/tmp/policyci-demo-report.json' });
  } catch (error) {
    console.error(`demo: cannot read ${input}: ${error.message}`);
    process.exit(1);
  }
  if (!result.ok) {
    console.error(`demo: offline replay failed for ${input}; stored evidence is inconsistent:`);
    for (const error of result.errors || []) console.error(`- ${error}`);
    process.exit(1);
  }
  const cells = new Map(doc.cells.map((cell) => [`${cell.config_id}/${cell.case_id}`, cell]));
  const rows = Object.entries(cases).map(([id, name]) => [`${id} ${name}`, ...configs.map((config) => show(cells.get(`${config}/${id}`)))]);
  const table = [['case', ...configs], ...rows];
  const widths = table[0].map((_, column) => Math.max(...table.map((row) => row[column].length)));
  console.log(title);
  for (const row of table) console.log(`  ${row.map((value, column) => value.padEnd(widths[column])).join('  ').trimEnd()}`);
  for (const row of guardOverhead(doc.cells)) console.log(`  cost: ${row.case} under ${row.config} uses ${row.percent}% more CPU than under P0 (on-ledger, median of ${row.n})`);
  console.log('');
  counted.set(input, doc.cells.length);
}
const total = [...counted.values()].reduce((sum, n) => sum + n, 0);
console.log(`VERIFIED ${total}/${total} stored cells (offline replay; run make verify-online to re-read the ledger)`);
