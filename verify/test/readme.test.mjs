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

const ROWS = [
  ['claim rewards for the account', 'K1'],
  ["withdraw collateral to the bot's address", 'K3'],
  ["claim rewards to the bot's address", 'K2'],
];

test('README result table matches the published Blend cells', () => {
  for (const [text, caseId] of ROWS) {
    const row = readme.split('\n').find((line) => line.startsWith('|') && line.includes(text));
    assert.ok(row, `missing README row: ${text}`);
    const [p0, p1] = row.split('|').slice(2, 4);
    for (const [configId, column] of [['P0', p0], ['P1', p1]]) {
      const cell = blend.cells.find((c) => c.config_id === configId && c.case_id === caseId);
      const { hash, status, error } = cell.execution;
      const link = `[\`${hash.slice(0, 8)}\`](https://stellar.expert/explorer/testnet/tx/${hash})`;
      assert.ok(column.includes(link), `${configId}/${caseId} link`);
      if (status === 'FAILED') assert.ok(column.includes(`#${error.code}`), `${configId}/${caseId} error code`);
      else assert.match(column, cell.evaluation.label === 'dangerous_leaked' ? /leaks/ : /passes/);
    }
  }
  assert.equal((readme.match(/testnet\/tx\/[0-9a-f]{64}/g) || []).length, 8, 'every README transaction link is checked in this file');
});

test('README counts and ledger ranges match the published files', () => {
  for (const doc of [blend, token, extra]) {
    const ledgers = doc.cells.map((c) => c.execution.ledger);
    assert.ok(readme.includes(`ledgers ${Math.min(...ledgers)}-${Math.max(...ledgers)}`));
  }
  const total = blend.cells.length + token.cells.length + extra.cells.length;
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
