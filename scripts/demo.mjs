#!/usr/bin/env node
import { readJson } from '../verify/lib/core.mjs';
import { verifyOffline } from '../verify/lib/verifier.mjs';

const input = process.argv[2] || 'evidence/published/token-matrix-results.json';
const report = '/tmp/policyci-demo-report.json';
const cases = ['K1', 'K2', 'K3', 'K4'];

function shortHash(hash) {
  return hash ? hash.slice(0, 8) : '--------';
}

function printTable(doc) {
  const cells = new Map(doc.cells.map((cell) => [`${cell.config_id}/${cell.case_id}`, cell]));
  console.log('config | ' + cases.map((caseId) => `${caseId} (label tx)`).join(' | '));
  for (const config of ['A', 'B', 'C', 'D']) {
    const row = cases.map((caseId) => {
      const cell = cells.get(`${config}/${caseId}`);
      return `${cell.evaluation.label} ${shortHash(cell.execution.hash)}`;
    });
    console.log(`${config}      | ${row.join(' | ')}`);
  }
}

let doc;
try {
  doc = await readJson(input);
} catch (error) {
  console.error(`demo: cannot read ${input}: ${error.message}`);
  process.exitCode = 1;
}

if (doc) {
  const result = await verifyOffline({ input, report });
  if (!result.ok) {
    console.error('demo: offline replay failed; stored evidence is inconsistent:');
    for (const error of result.errors || []) console.error(`- ${error}`);
    process.exitCode = 1;
  } else {
    printTable(doc);
    console.log(`VERIFIED ${doc.cells.length}/${doc.cells.length} stored cells (offline replay; run make verify-online to re-read the ledger)`);
  }
}
