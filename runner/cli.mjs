#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTestnet } from './lib/stellar.mjs';
import { configIds } from './lib/config.mjs';
import { CASES, resultsFromRuns } from './lib/results.mjs';
import { predictionCommit } from './lib/prediction.mjs';
import { writeJson } from '../verify/lib/core.mjs';
import { runBlendMatrix, runBlendExtra } from './lib/blend.mjs';
import { runTwoAccounts } from './lib/two-accounts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : fallback; };
const mode = process.argv[2];
if (mode !== 'run') {
  if (mode === 'run-blend') {
    const out = path.resolve(ROOT, arg('--out', 'evidence/blend-matrix.json'));
    const journal = path.join(ROOT, 'evidence/blend-matrix-journal.jsonl');
    await runBlendMatrix({ root: ROOT, journal, out, resume: process.argv.includes('--resume') });
  } else if (mode === 'run-blend-extra') {
    const out = path.resolve(ROOT, arg('--out', 'evidence/blend-extra.json'));
    const journal = path.join(ROOT, 'evidence/blend-extra-journal.jsonl');
    await runBlendExtra({ root: ROOT, journal, out, resume: process.argv.includes('--resume') });
  } else if (mode === 'run-two-accounts') {
    const out = path.resolve(ROOT, arg('--out', 'evidence/two-accounts.json'));
    const journal = path.join(ROOT, 'evidence/two-accounts-journal.jsonl');
    await runTwoAccounts({ root: ROOT, journal, out });
  } else {
    console.error('usage: node runner/cli.mjs run --config A,B,C,D --cases K1,K2,K3,K4 --out evidence/results.json');
    console.error('   or: node runner/cli.mjs run-blend --out evidence/blend-matrix.json');
    console.error('   or: node runner/cli.mjs run-blend-extra --out evidence/blend-extra.json');
    console.error('   or: node runner/cli.mjs run-two-accounts --out evidence/two-accounts.json');
    process.exitCode = 2;
  }
} else {
  const configs = configIds(arg('--config', 'A'));
  const cases = arg('--cases', CASES.join(',')).split(',').map((item) => item.trim()).filter(Boolean);
  if (!cases.length || cases.some((item) => !CASES.includes(item))) throw new Error(`cases must be a subset of ${CASES.join(',')}`);
  const out = path.resolve(ROOT, arg('--out', 'evidence/results.json'));
  const journal = path.join(ROOT, 'evidence/journal.jsonl');
  const startedAt = new Date().toISOString();
  const commit = predictionCommit();
  const runs = [];
  for (const configId of configs) {
    const run = await runTestnet({ root: ROOT, journal, cases, configId });
    if (run.output.some((item) => item.run.result?.status === 'UNKNOWN')) throw new Error(`UNKNOWN cell in config ${configId}; stopping the matrix`);
    runs.push(run);
  }
  const document = resultsFromRuns(runs, { commit, startedAt });
  await writeJson(out, document);
  console.log(`wrote ${path.relative(ROOT, out)} (${document.cells.length} cells)`);
  for (const cell of document.cells) console.log(`${cell.config_id}/${cell.case_id}: ${cell.execution.status} ${cell.execution.hash} ledger=${cell.execution.ledger} label=${cell.evaluation.label} predicted=${cell.predicted_label.label}`);
}
