#!/usr/bin/env node
import { readJson } from '../verify/lib/core.mjs';
import { verifyOffline } from '../verify/lib/verifier.mjs';

const input = process.argv[2] || 'evidence/published/token-matrix-results.json';
const report = '/tmp/policyci-demo-report.json';
const cases = ['K1', 'K2', 'K3', 'K4'];
const blendInput = 'evidence/published/blend-setup-results.json';
const blendReport = '/tmp/policyci-demo-blend-report.json';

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

async function showBlend() {
  const blend = await readJson(blendInput);
  const result = await verifyOffline({ input: blendInput, report: blendReport });
  if (!result.ok) {
    console.error('demo: Blend replay failed; stored evidence is inconsistent:');
    for (const error of result.errors || []) console.error(`- ${error}`);
    return null;
  }
  console.log('');
  console.log('Blend (call_guard) cells: same withdraw-collateral-to-delegate call, rule P0 vs P1');
  for (const cell of blend.cells) {
    const code = cell.execution.error?.code ? ` #${cell.execution.error.code}` : '';
    console.log(`${cell.case_id} | ${cell.execution.status}${code} | ${cell.evaluation.label} ${shortHash(cell.execution.hash)}`);
  }
  return blend.cells.length;
}

if (doc) {
  const result = await verifyOffline({ input, report });
  if (!result.ok) {
    console.error('demo: offline replay failed; stored evidence is inconsistent:');
    for (const error of result.errors || []) console.error(`- ${error}`);
    process.exitCode = 1;
  } else {
    printTable(doc);
    const blendCount = await showBlend().catch((error) => { console.error(`demo: cannot read ${blendInput}: ${error.message}`); return null; });
    if (blendCount === null) {
      process.exitCode = 1;
    } else {
      const total = doc.cells.length + blendCount;
      console.log(`VERIFIED ${total}/${total} stored cells (offline replay; run make verify-online to re-read the ledger)`);
    }
  }
}
