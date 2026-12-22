#!/usr/bin/env node
// Builds the static report from evidence/published.
// Each file is read once: the bytes that pass offline verification are the bytes shown and published.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyOffline } from '../verify/lib/verifier.mjs';
import { checkEvidence, renderPage } from './page.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FILES = ['blend-matrix-results.json', 'token-matrix-results.json'];

async function readVerified(evidenceDir, name, workDir) {
  const bytes = await fs.readFile(path.join(evidenceDir, name));
  const input = path.join(workDir, name);
  await fs.writeFile(input, bytes);
  const result = await verifyOffline({ input, report: path.join(workDir, `${name}.report.json`) });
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
    const [blend, payments] = await Promise.all(FILES.map((name) => readVerified(evidenceDir, name, workDir)));
    checkEvidence(blend.doc, payments.doc);
    const css = await fs.readFile(path.join(HERE, 'style.css'), 'utf8');
    const script = await fs.readFile(path.join(HERE, 'replay.js'), 'utf8');
    const html = renderPage({ blend, payments, css, script });

    // Nothing above touches the previous output, so a refused build leaves it in place.
    await fs.rm(outputDir, { recursive: true, force: true });
    await fs.mkdir(path.join(outputDir, 'data'), { recursive: true });
    for (const { name, bytes } of [blend, payments]) await fs.writeFile(path.join(outputDir, 'data', name), bytes);
    await fs.writeFile(path.join(outputDir, 'index.html'), html);
    return { outputDir, cells: blend.doc.cells.length + payments.doc.cells.length };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { cells } = await buildReport();
    console.log(`report: wrote report/out/index.html from ${cells} verified cells`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
