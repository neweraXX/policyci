import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import { guardOverhead } from '../lib/cost.mjs';

const root = new URL('../../', import.meta.url);
const readme = await fs.readFile(new URL('README.md', root), 'utf8');
const load = async (name) => JSON.parse(await fs.readFile(new URL(`evidence/published/${name}-matrix-results.json`, root), 'utf8'));
const blend = await load('blend');
const token = await load('token');
const extra = JSON.parse(await fs.readFile(new URL('evidence/published/blend-extra-results.json', root), 'utf8'));

const two = JSON.parse(await fs.readFile(new URL('evidence/published/two-accounts-results.json', root), 'utf8'));
const cellOf = (doc, config, id) => doc.cells.find((cell) => cell.config_id === config && cell.case_id === id);
const linkTo = ({ execution: { hash } }) => `[\`${hash.slice(0, 8)}\`](https://stellar.expert/explorer/testnet/tx/${hash})`;

const ROWS = [
  ['claim rewards for the account', 'T1'],
  ['withdraw 1 XLM to the account', 'T2'],
  ["withdraw 1 XLM to the bot's address", 'T3'],
  ["claim rewards to the bot's address", 'T4'],
  ['borrow USDC inside a withdrawal', 'T5'],
];

test('README result table matches the published cells', () => {
  for (const [text, caseId] of ROWS) {
    const row = readme.split('\n').find((line) => line.startsWith('|') && line.includes(text));
    assert.ok(row, `missing README row: ${text}`);
    const [open, guarded] = row.split('|').slice(2, 4);
    for (const [configId, column] of [['open', open], ['guarded', guarded]]) {
      const cell = cellOf(two, configId, caseId);
      const { status, error } = cell.execution;
      assert.ok(column.includes(linkTo(cell)), `${configId}/${caseId} link`);
      if (status === 'FAILED') assert.ok(column.includes(`#${error.code}`), `${configId}/${caseId} error code`);
      else assert.match(column, cell.evaluation.label === 'dangerous_leaked' ? /takes/ : /passes/);
    }
  }
  const rewards = Number(cellOf(two, 'open', 'T4').evaluation.harm.recipient_delta) / 1e7;
  assert.ok(readme.includes(`takes ${rewards.toFixed(7)} BLND`));
  assert.equal((readme.match(/testnet\/tx\/[0-9a-f]{64}/g) || []).length, 17, 'every README transaction link is checked in this file');
});

test('README two-signer links match the published cells', () => {
  const [joint, rate] = ['joint', 'joint-rate'].map((config) => cellOf(two, config, 'T3'));
  assert.deepEqual([joint.evaluation.label, rate.evaluation.label], ['dangerous_blocked_by_host', 'dangerous_leaked']);
  assert.ok(readme.includes(`#${joint.execution.error.code}`));
  for (const cell of [joint, rate]) assert.ok(readme.includes(linkTo(cell)));
});

test('README names the published test accounts', async () => {
  const { accounts } = JSON.parse(await fs.readFile(new URL('live/accounts.json', root), 'utf8'));
  for (const name of ['open', 'guarded', 'joint']) {
    assert.equal(accounts[name].account, two.setup.accounts[name].contract);
    assert.ok(readme.includes(accounts[name].account), name);
  }
});

test('README counts and ledger ranges match the published files', () => {
  for (const doc of [blend, token, extra, two]) {
    const ledgers = doc.cells.map((c) => c.execution.ledger);
    assert.ok(readme.includes(`ledgers ${Math.min(...ledgers)}-${Math.max(...ledgers)}`));
  }
  const total = blend.cells.length + token.cells.length + extra.cells.length + two.cells.length;
  assert.ok(readme.includes(`VERIFIED ${total}/${total}`));
});

test('README bypass links and cost range match the published file', () => {
  const find = (config, id) => extra.cells.find((c) => c.config_id === config && c.case_id === id);
  assert.equal(find('P0', 'K7').evaluation.label, 'rule_bypass');
  assert.equal(find('P1', 'K7').execution.error.code, 3304);
  for (const config of ['P0', 'P1']) assert.ok(readme.includes(`testnet/tx/${find(config, 'K7').execution.hash}`));
  const cost = guardOverhead(extra.cells);
  const percents = cost.map((row) => row.percent).sort((a, b) => a - b);
  assert.ok(cost.every((row) => row.n === 3));
  assert.ok(readme.includes(`about ${percents[0]}-${percents.at(-1)}% more CPU per call`));
});

test('the survey numbers are the same in the README and on the first page', async () => {
  const home = await fs.readFile(new URL('report/home.mjs', root), 'utf8');
  for (const text of [readme, home]) for (const number of ['3,168', '499']) assert.ok(text.includes(number), number);
  const field = JSON.parse(await fs.readFile(new URL('evidence/published/field-results.json', root), 'utf8'));
  for (const number of [field.accounts_tried, field.answered, field.problems['any-function'], field.complete_answer]) assert.ok(readme.includes(String(number)), `README: ${number}`);
  for (const ref of ['field.answered', "field.problems['any-function']", 'field.seconds_per_account.median']) assert.ok(home.includes(ref), `home must read ${ref} from evidence, not hardcode it`);
  assert.ok(readme.includes(`(${Math.round((499 / 3168) * 100)}%)`));
});

test('README links the recorded signature story, in its order', async () => {
  const { steps } = JSON.parse(await fs.readFile(new URL('evidence/published/signature.json', root), 'utf8'));
  const places = steps.slice(2).map((step) => readme.indexOf(linkTo({ execution: step })));
  assert.ok(places.every((place) => place > 0));
  assert.deepEqual(places, [...places].sort((a, b) => a - b));
});
