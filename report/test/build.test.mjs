import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildReport } from '../build.mjs';
import { GROUPS, outcome } from '../app/outcomes.js';
import { checkEvidence } from '../evidence.mjs';
import { readStory } from '../home.mjs';
import { escapeHtml } from '../shell.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PUBLISHED = path.join(ROOT, 'evidence/published');
const FILES = ['blend-matrix-results.json', 'token-matrix-results.json', 'blend-extra-results.json', 'two-accounts-results.json'];
const load = async (file) => JSON.parse(await fs.readFile(path.join(PUBLISHED, file), 'utf8'));
const tempDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'policyci-report-'));

async function build(options = {}) {
  const outputDir = await tempDir();
  const result = await buildReport({ outputDir, ...options });
  const read = (name) => fs.readFile(path.join(outputDir, name), 'utf8');
  return { ...result, home: await read('index.html'), html: await read('evidence.html'), protect: await read('protect.html') };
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

const textOf = (html) => html.slice(html.indexOf('<main')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('the first page says what it does and shows one signature before and after, without scripts', async () => {
  const { home } = await build();
  const words = textOf(home).split(' ').filter(Boolean).slice(0, 50).join(' ');
  assert.match(words, /Know what your bot’s key can do\. Before you sign\. .* a permission change nobody has signed yet and says whether the bot could take the money/);
  for (const verdict of ['The bot cannot pay itself', 'The bot can pay itself']) assert.ok(home.includes(verdict), verdict);
});

test('the first page shows the real-accounts numbers from the evidence file', async () => {
  const field = await load('field-results.json');
  const { home } = await build();
  for (const text of [`We ran it on ${field.answered} addresses`, `<b>${field.answered}</b>`, `<b>${field.problems['any-function']}</b>`, `${field.seconds_per_account.median}s`, `${field.complete_answer} of the ${field.answered} came back with nothing left unjudged`]) {
    assert.ok(home.includes(text), text);
  }
});

test('the before/after list on the first page reads its field-check numbers from the evidence file, and every row has its text in one wrapping span', async () => {
  const field = await load('field-results.json');
  const { home } = await build();
  const start = home.indexOf('class="before-after"');
  const listEnd = home.indexOf('</ul>', start) + '</ul>'.length;
  const section = home.slice(start, listEnd); // right up to the list's own closing tag, not the next section
  assert.ok(section.includes(`${field.answered} testnet addresses not identified as ours, checked by the same tool; ${field.problems['any-function']} flagged`), 'field-check row');
  const rows = section.split('<li class="comparison">').slice(1);
  assert.equal(rows.length, 5, 'five rows');
  // A flex child of .was/.now that is bare text (not wrapped in its own span) does not wrap as one
  // paragraph alongside a sibling <code> -- broke visibly in row 1 on mobile on 24/12. Require each
  // side to be EXACTLY <span class="mark">…</span><span>…</span>, nothing more, nothing bare.
  // The text span's own content may only be plain text, a <code>…</code> run or an <a …>…</a> run --
  // never another tag (a stray <span> would silently fall into a lazier capture instead of failing).
  const TEXT = '(?:[^<]|<code>[^<]*<\\/code>|<a [^>]*>[^<]*<\\/a>)*';
  const SIDE = new RegExp(`^<span class="(was|now)"><span class="mark" aria-hidden="true">[^<]+</span><span>(${TEXT})</span></span>`);
  for (const row of rows) {
    const was = SIDE.exec(row);
    assert.ok(was?.[1] === 'was', `row must open with a well-formed .was: ${row.slice(0, 60)}`);
    const afterWas = row.slice(was[0].length);
    const arrow = /^<span class="arrow" aria-hidden="true">[^<]+<\/span>/.exec(afterWas);
    assert.ok(arrow, `row must have an arrow right after .was: ${afterWas.slice(0, 60)}`);
    const afterArrow = afterWas.slice(arrow[0].length);
    const now = SIDE.exec(afterArrow);
    assert.ok(now?.[1] === 'now', `row must have a well-formed .now right after the arrow: ${afterArrow.slice(0, 60)}`);
    const rest = afterArrow.slice(now[0].length);
    // $ matters: without it, anything after a valid-looking </li> would silently pass (Codex review 3).
    // Every row ends either with the next row starting right away, or (the last row) the list's own </ul>.
    assert.match(rest, /^(<small>[\s\S]*?<\/small>)?<\/li>\s*(<\/ul>)?$/s, `row must end right after .now, with only an optional <small>, and nothing after </li> but whitespace and the list's own close: ${rest.slice(0, 80)}`);
  }
});

test('the first page is built only while the recorded story still says blocked, signed, paid', async () => {
  const record = await load('signature.json');
  const { policies: { call_guard: guard } } = JSON.parse(await fs.readFile(path.join(ROOT, 'live/accounts.json'), 'utf8'));
  const { home } = await build();
  for (const { hash } of record.steps.slice(2)) assert.ok(home.includes(`testnet/tx/${hash}"`), hash);
  readStory(record, guard);
  for (const edit of [
    (steps) => { steps[2].refused_by = 'another contract'; }, (steps) => { steps[4].paid_to = record.account; }, (steps) => { steps[4].paid = '1'; },
    (steps) => { steps[3].previewed.problems = []; }, (steps) => { [steps[2], steps[4]] = [steps[4], steps[2]]; },
    (steps) => { steps[2].error = 3231; }, (steps) => { steps[3].status = 'FAILED'; }, (steps) => { steps[3].bot.not_judged = ['something']; },
    (steps) => { steps[4].asked.args[3] = []; }, (steps) => { delete steps[2].asked; }, (steps) => { steps[0].bot.permissions = [1, 2]; },
  ]) {
    const changed = structuredClone(record);
    edit(changed.steps);
    assert.throws(() => readStory(changed, guard), /no longer shows/);
  }
});

test('the recorded story is told in the order it happened', async () => {
  const { home } = await build();
  const story = textOf(home.slice(home.indexOf('id="happened"'), home.indexOf('</ol>', home.indexOf('id="happened"'))).replace(/^/, '<main '));
  assert.match(story, /24 December 2026, in this order .*was blocked.*preview warned.*not a transaction.*owner signed.*bot was paid/);
  const { steps } = await load('signature.json');
  const places = steps.slice(2).map(({ hash }) => home.indexOf(hash, home.indexOf('id="happened"')));
  assert.deepEqual(places, places.toSorted((a, b) => a - b));
});

test('every section in the menu exists on the evidence page', async () => {
  const { home, html } = await build();
  const ids = [...home.matchAll(/<li><a href="evidence\.html#(\w+)"/g)].map(([, id]) => id);
  assert.equal(ids.length, 6);
  for (const id of ids) assert.ok(html.includes(`<section id="${id}"`), id);
});

test('the example changes in the repository are the ones the page previews', async () => {
  const demo = JSON.parse((await build()).home.match(/id="demo">(.*?)<\/script>/)[1]);
  for (const name of ['open', 'guarded']) assert.equal((await fs.readFile(path.join(ROOT, `examples/changes/${name}.xdr`), 'utf8')).trim(), demo.examples[name]);
});

test('the evidence page offers every planned call, each with its recorded transaction', async () => {
  const { html: home } = await build();
  const demo = JSON.parse(home.match(/id="demo">(.*?)<\/script>/)[1]);
  const separate = await load('two-accounts-results.json');
  for (const { cases } of GROUPS) for (const [id] of cases) {
    assert.ok(home.includes(`value="${id}"`), id);
    for (const name of ['open', 'guarded']) {
      const cell = separate.cells.find((item) => item.config_id === name && item.case_id === id);
      const recorded = demo.recorded[name][id];
      assert.equal(recorded.hash, cell.execution.hash);
      const expected = { dangerous_leaked: 'taken', control_ok_out_of_intent_but_not_harm: 'loan', legit_ok: 'fine' }[cell.evaluation.label] ?? 'blocked';
      assert.equal(outcome(id, recorded).state, expected, `${name}/${id}`);
    }
  }
});

test('a simulated call is never worded as something that happened', () => {
  for (const { cases } of GROUPS) for (const [id] of cases) {
    const { title, detail } = outcome(id, { passed: true, value: '1', live: true });
    assert.doesNotMatch(`${title} ${detail}`, /\b(took|went|added|ended|goes)\b/, id);
  }
  assert.doesNotMatch(outcome('T3', { passed: false, by: 'call_guard', code: 3306, live: true }).title, /got/);
});

test('a refusal by anything but the guard is not credited to the guard', () => {
  for (const by of ['frequency_limit', 'account', 'pool', null]) assert.equal(outcome('T3', { passed: false, by, code: 1 }).state, 'other');
});

test('pages load nothing from elsewhere, allow no inline code, and never parse text as HTML', async () => {
  const { outputDir, home, html, protect } = await build();
  for (const content of [home, html, protect]) {
    assert.match(content, /Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'/);
    assert.match(content, /; connect-src https:\/\/soroban-testnet\.stellar\.org https:\/\/mainnet\.sorobanrpc\.com;/);
    assert.doesNotMatch(content, / style="| on[a-z]+="|<style|(?:src|href)="(?:https?:)?\/\/(?!github\.com|stellar\.expert)/);
    for (const [, file] of content.matchAll(/(?:src|href)="([\w./-]+)(?:#\w+)?"/g)) await fs.access(path.join(outputDir, file));
  }
  for (const file of await fs.readdir(path.join(outputDir, 'app'))) {
    assert.doesNotMatch(await fs.readFile(path.join(outputDir, 'app', file), 'utf8'), /innerHTML|insertAdjacentHTML|document\.write/, file);
  }
});

test('the code on the Protect page is the code the example runs', async () => {
  const { protect } = await build();
  const source = await fs.readFile(path.join(ROOT, 'live/guard-rule.mjs'), 'utf8');
  const body = source.slice(source.indexOf('export function'), source.lastIndexOf('}') + 1);
  assert.ok(protect.includes(escapeHtml(body)));
  assert.match(await fs.readFile(path.join(ROOT, 'examples/bot-permission.mjs'), 'utf8'), /guardedPermission\(sdk/);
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
  assert.equal(await fs.readFile(path.join(outputDir, 'evidence.html'), 'utf8'), html);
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
  const [first, second] = [await build(), await build()];
  for (const name of ['home', 'html', 'protect']) assert.equal(first[name], second[name]);
});

test('text colours reach 4.5:1 on their backgrounds', async () => {
  const css = await fs.readFile(path.join(ROOT, 'report/style.css'), 'utf8');
  const colour = (name) => (name.startsWith('#') ? name : css.match(new RegExp(`--${name}: (#[0-9a-f]{6})`))[1]);
  const luminance = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const pairs = [
    ...['canvas', 'soft', 'surface', 'danger-soft', 'accent-soft'].flatMap((ground) => [['text', ground], ['muted', ground]]),
    ['danger', 'surface'], ['danger', 'soft'], ['danger', 'danger-soft'], ['accent-text', 'surface'], ['accent-text', 'soft'], ['accent-text', 'accent-soft'],
    ...['accent', 'accent-down', 'danger-dot'].map((ground) => ['strong', ground]), ['accent', 'strong'], ['accent', '#181818'],
    ...['strong', '#181818'].flatMap((ground) => [['#ffffff', ground], ['#b8b8b8', ground], ['#a8a8a8', ground]]),
  ];
  for (const [fg, bg] of pairs) {
    const [hi, lo] = [luminance(colour(fg)), luminance(colour(bg))].sort((a, b) => b - a);
    const ratio = (hi + 0.05) / (lo + 0.05);
    assert.ok(ratio >= 4.5, `${fg} on ${bg}: ${ratio.toFixed(2)}`);
  }
});

test('the Protect page shows every step of the recorded repair, and only the last one frees the old key', async () => {
  const { steps } = await load('repair.json');
  const { protect } = await build();
  for (const { hash } of steps) assert.ok(protect.includes(`testnet/tx/${hash}"`), hash);
  const checks = steps.filter((step) => step.old_key);
  assert.deepEqual(checks.map((step) => step.old_key.problems), [['any-function'], ['any-function'], []]);
  assert.deepEqual(checks.at(-1).old_key.permissions, []);
  assert.deepEqual(checks.at(-1).new_key.problems, []);
  assert.deepEqual(steps.filter(({ status }) => status === 'FAILED').map(({ error }) => error), [3306]);
  const blocked = steps.findIndex(({ status }) => status === 'FAILED');
  assert.ok(steps[blocked - 1].paid === '10000000', 'the same key withdrew to the account just before it was blocked');
});
