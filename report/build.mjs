#!/usr/bin/env node
// Builds the static report from evidence/published.
// Each file is read once: the bytes that pass offline verification are the bytes shown and published.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyOffline } from '../verify/lib/verifier.mjs';
import { readJson } from '../verify/lib/core.mjs';
import { checkEvidence, evidencePage } from './evidence.mjs';
import { homePage } from './home.mjs';
import { protectPage } from './protect.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const SDK = path.join(ROOT, 'node_modules/@stellar/stellar-sdk');
// Served as they are. The page runs the same `live` files as `make check`.
const COPIES = [
  [path.join(HERE, 'style.css'), 'style.css'], [path.join(HERE, 'icon.svg'), 'icon.svg'], [path.join(HERE, 'app'), 'app'], [path.join(HERE, 'fonts'), 'fonts'],
  [path.join(SDK, 'dist/stellar-sdk-minimal.min.js'), 'sdk.js'], [path.join(SDK, 'dist/stellar-sdk-minimal.min.js.LICENSE.txt'), 'sdk.js.LICENSE.txt'],
  ...['attack', 'audit', 'chain', 'demo-key', 'known', 'networks', 'preview', 'retry'].map((name) => [path.join(ROOT, `live/${name}.mjs`), `live/${name}.mjs`]),
];
const FILES = ['blend-matrix-results.json', 'token-matrix-results.json', 'blend-extra-results.json', 'two-accounts-results.json'];

async function readVerified(evidenceDir, name, workDir) {
  const bytes = await fs.readFile(path.join(evidenceDir, name));
  const input = path.join(workDir, name);
  await fs.writeFile(input, bytes);
  const result = await verifyOffline({ input, report: path.join(workDir, `${name}.report.json`), experiment: name.replace('-results.json', '') });
  if (!result.ok) {
    throw new Error(`report refused: ${name} failed offline verification (${(result.errors || []).slice(0, 5).join('; ')})`);
  }
  return { name, bytes, doc: JSON.parse(bytes) };
}

export async function buildReport({
  evidenceDir = path.join(HERE, '../evidence/published'),
  outputDir = path.join(HERE, 'out'),
} = {}) {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'policyci-report-'));
  try {
    const files = []; // one at a time: a refusal must not leave another check writing into workDir
    for (const name of FILES) files.push(await readVerified(evidenceDir, name, workDir));
    const [blend, payments, extra, separate] = files;
    checkEvidence(...files.map(({ doc }) => doc));
    const { experiments } = await readJson(path.join(ROOT, 'configs/experiments.json'));
    const demo = await readJson(path.join(ROOT, 'live/accounts.json'));
    const pages = {
      'index.html': homePage({ separate: separate.doc, signature: await readJson(path.join(ROOT, 'evidence/published/signature.json')), field: await readJson(path.join(ROOT, 'evidence/published/field-results.json')), plan: experiments['two-accounts'], demo }),
      'evidence.html': evidencePage({ blend, payments, extra, separate, plan: experiments['two-accounts'], demo }),
      'protect.html': protectPage({ guardRule: await fs.readFile(path.join(ROOT, 'live/guard-rule.mjs'), 'utf8'), separate: separate.doc, extra: extra.doc, repair: await readJson(path.join(ROOT, 'evidence/published/repair.json')), demo }),
    };

    // Nothing above touches the previous output, so a refused build leaves it in place.
    await fs.rm(outputDir, { recursive: true, force: true });
    await fs.mkdir(path.join(outputDir, 'data'), { recursive: true });
    for (const { name, bytes } of files) await fs.writeFile(path.join(outputDir, 'data', name), bytes);
    for (const [name, html] of Object.entries(pages)) await fs.writeFile(path.join(outputDir, name), html);
    for (const [from, to] of COPIES) await fs.cp(from, path.join(outputDir, to), { recursive: true });
    return { outputDir, cells: files.reduce((sum, { doc }) => sum + doc.cells.length, 0) };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { cells } = await buildReport();
    console.log(`report: wrote report/out from ${cells} verified cells`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
