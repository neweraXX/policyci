import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildReport } from '../build.mjs';
import { checkEvidence, escapeHtml } from '../page.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PUBLISHED = path.join(ROOT, 'evidence/published');
const FILES = ['blend-matrix-results.json', 'token-matrix-results.json', 'blend-extra-results.json', 'two-accounts-results.json'];
const load = async (file) => JSON.parse(await fs.readFile(path.join(PUBLISHED, file), 'utf8'));
const tempDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'policyci-report-'));

async function build(options = {}) {
  const outputDir = await tempDir();
  const result = await buildReport({ outputDir, ...options });
  return { ...result, html: await fs.readFile(path.join(outputDir, 'index.html'), 'utf8') };
}

async function tampered(mutate) {
  const evidenceDir = await tempDir();
  for (const file of FILES) {
    const doc = await load(file);
    mutate(doc, file);
    await fs.writeFile(path.join(evidenceDir, file), JSON.stringify(doc));
  }
  return evidenceDir;
}

test('every evidence cell is shown once, with its transaction link and error code', async () => {
  const { html, cells } = await build();
  assert.equal(cells, 71);
  assert.equal((html.match(/data-cell="/g) || []).length, cells - 20, '16 cost repeats and 4 controls are not tabled');
  assert.equal((html.match(/Not run/g) || []).length, 1, 'only K7 under P2');
  for (const file of FILES) {
    for (const cell of (await load(file)).cells.filter((c) => !/-[abc]\d?$/.test(c.case_id))) {
      const id = `${cell.config_id}/${cell.case_id}`;
      const shown = html.match(new RegExp(`data-cell="${id}"[\\s\\S]*?</td>`))[0];
      assert.ok(shown.includes(`testnet/tx/${cell.execution.hash}"`), `${id} link`);
      if (Number.isInteger(cell.execution.error?.code)) assert.ok(shown.includes(`#${cell.execution.error.code}`), `${id} code`);
      assert.equal(/Leaked|Overspent|bypassed/.test(shown), ['dangerous_leaked', 'rule_bypass'].includes(cell.evaluation.label), `${id} leak`);
    }
  }
});

test('the conclusion is readable as plain text within the first 100 words', async () => {
  const { html } = await build();
  const words = html.slice(html.indexOf('<main>')).replace(/&nbsp;/g, ' ').replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).slice(0, 100).join(' ');
  assert.match(words, /withdrew 1 XLM of the account’s collateral to its own wallet/);
  assert.match(words, /the same call was rejected, and the claim call still passed/);
  assert.match(html, /The bot takes 1 XLM/);
  assert.match(html, /The bot gets nothing/);
});

test('token column names agree with the configuration files', async () => {
  const { html } = await build();
  const config = async (id) => JSON.parse((await fs.readFile(path.join(ROOT, `configs/${id}.yaml`), 'utf8')).replace(/^\s*#.*$/gm, ''));
  const heading = (id) => html.match(new RegExp(`<th scope="col">([^<]+) <small>${id}</small>`))[1];
  assert.deepEqual((await config('D')).policies, []);
  assert.match(heading('D'), /No policy/);
  assert.ok(heading('A').includes((await config('A')).oz_version));
  assert.deepEqual((await config('B')).policies.map((p) => p.type), ['spending_limit']);
  assert.deepEqual((await config('C')).policies.map((p) => p.type), ['spending_limit', 'recipient_guard']);
  assert.match(heading('C'), /recipient guard/);
});

test('inconsistent or missing evidence stops the build', async () => {
  const wrongLabel = await tampered((doc) => { const cell = doc.cells.find((c) => c.config_id === 'P0' && c.case_id === 'K3'); if (cell) cell.evaluation.label = 'legit_ok'; });
  await assert.rejects(build({ evidenceDir: wrongLabel }), /report refused: blend-matrix-results\.json/);
  await assert.rejects(build({ evidenceDir: await tempDir() }));
});

test('a missing cell stops the build and keeps the previous page', async () => {
  const { outputDir, html } = await build();
  for (const [config, id] of [['P0', 'K3'], ['P2', 'K4'], ['D', 'K1']]) {
    const evidenceDir = await tampered((doc) => { doc.cells = doc.cells.filter((c) => !(c.config_id === config && c.case_id === id)); });
    await assert.rejects(buildReport({ evidenceDir, outputDir }), /report refused/);
  }
  assert.equal(await fs.readFile(path.join(outputDir, 'index.html'), 'utf8'), html);
});

test('evidence that no longer supports the wording is refused', async () => {
  const [blend, payments, extra, separate] = await Promise.all(FILES.map(load));
  checkEvidence(blend, payments, extra, separate);
  const change = (config, id, edit) => { const doc = structuredClone(blend); edit(doc.cells.find((c) => c.config_id === config && c.case_id === id)); return doc; };
  assert.throws(() => checkEvidence(change('P1', 'K3', (c) => { c.evaluation.call.args[0] = 'other'; }), payments, extra, separate), /not the same call/);
  assert.throws(() => checkEvidence(change('P1', 'K3', (c) => { c.evaluation.state_after.values['xlm.delegate'] = '1'; }), payments, extra, separate), /changed the bot balance/);
  assert.throws(() => checkEvidence(change('P2', 'K5', (c) => { c.execution.error.code = 3304; }), payments, extra, separate), /#3307/);
  assert.throws(() => checkEvidence(change('P0', 'K1', (c) => { c.execution.capture.rpc_events_b64 = []; }), payments, extra, separate), /claim did not return 0/);
  const cheaper = structuredClone(payments);
  cheaper.cells.find((c) => c.config_id === 'B' && c.case_id === 'K2').evaluation.call.args[2] = '1';
  assert.throws(() => checkEvidence(blend, cheaper, extra, separate), /does not pay 20 XLM/);
});

test('text from evidence is escaped', () => {
  assert.equal(escapeHtml('<script>&"\''), '&lt;script&gt;&amp;&quot;&#39;');
});

test('the same evidence gives a byte-identical page', async () => {
  assert.equal((await build()).html, (await build()).html);
});

test('text colours reach 4.5:1 on their backgrounds', async () => {
  const css = await fs.readFile(path.join(ROOT, 'report/style.css'), 'utf8');
  const colour = (name) => (name.startsWith('#') ? name : css.match(new RegExp(`--${name}: (#[0-9a-f]{6})`))[1]);
  const luminance = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const pairs = [['text', 'canvas'], ['text', 'surface'], ['muted', 'canvas'], ['muted', 'surface'], ['link', 'canvas'], ['link', 'surface'], ['#ffffff', 'strong'], ['#e6e9f7', 'strong'], ['#ffffff', 'danger'], ['danger', 'surface'], ['guard-text', 'guard'], ['guard-text', 'surface'], ['ok-text', 'surface'], ['danger', '#fdeeec'], ['text', '#fdeeec'], ['link', '#fdeeec'], ['guard-text', '#e9edfc'], ['link', '#e9edfc'], ['#ffffff', '#2d3a6e'], ['strong', 'surface']];
  for (const [fg, bg] of pairs) {
    const [hi, lo] = [luminance(colour(fg)), luminance(colour(bg))].sort((a, b) => b - a);
    const ratio = (hi + 0.05) / (lo + 0.05);
    assert.ok(ratio >= 4.5, `${fg} on ${bg}: ${ratio.toFixed(2)}`);
  }
});
