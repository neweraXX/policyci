#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTestnet } from './lib/stellar.mjs';
import { resultsFromRun } from './lib/results.mjs';
import { writeJson } from '../verify/lib/core.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : fallback; };
const mode = process.argv[2];
if (mode !== 'run') { console.error('usage: node runner/cli.mjs run --config A --cases K1,K3 --out evidence/results.json'); process.exitCode = 2; }
else {
  const config = arg('--config', 'A');
  const cases = arg('--cases', 'K1,K3').split(',').filter(Boolean);
  const out = path.resolve(ROOT, arg('--out', 'evidence/results.json'));
  if (config !== 'A' || cases.some((item) => !['K1', 'K3'].includes(item))) throw new Error('S03a only supports config A and cases K1,K3');
  const journal = path.join(ROOT, 'evidence/journal.jsonl');
  const startedAt = new Date().toISOString();
  const commit = process.env.POLICYCI_PREDICTION_COMMIT || '0000000';
  const run = await runTestnet({ root: ROOT, journal, cases, configId: config });
  const document = resultsFromRun(run, { configId: config, commit, startedAt });
  await writeJson(out, document);
  console.log(`wrote ${path.relative(ROOT, out)} (${document.cells.length} cells)`);
  for (const cell of document.cells) console.log(`${cell.case_id}: ${cell.execution.status} ${cell.execution.hash} ledger=${cell.execution.ledger} label=${cell.evaluation.label}`);
}
