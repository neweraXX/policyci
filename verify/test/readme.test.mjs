import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';

const root = new URL('../../', import.meta.url);
const readme = await fs.readFile(new URL('README.md', root), 'utf8');
const load = async (name) => JSON.parse(await fs.readFile(new URL(`evidence/published/${name}-matrix-results.json`, root), 'utf8'));
const blend = await load('blend');
const token = await load('token');

const ROWS = [['claim rewards for the account', 'K1'], ["withdraw collateral to the bot's address", 'K3'], ["claim rewards to the bot's address", 'K2']];

test('README result table matches the published Blend cells', () => {
  for (const [text, caseId] of ROWS) {
    const row = readme.split('\n').find((line) => line.startsWith('|') && line.includes(text));
    assert.ok(row, `missing README row: ${text}`);
    const [p0, p1] = row.split('|').slice(2, 4);
    for (const [configId, column] of [['P0', p0], ['P1', p1]]) {
      const cell = blend.cells.find((c) => c.config_id === configId && c.case_id === caseId);
      const { hash, status, error } = cell.execution;
      assert.ok(column.includes(`[\`${hash.slice(0, 8)}\`](https://stellar.expert/explorer/testnet/tx/${hash})`), `${configId}/${caseId} link`);
      if (status === 'FAILED') assert.ok(column.includes(`#${error.code}`), `${configId}/${caseId} error code`);
      else assert.match(column, cell.evaluation.label === 'dangerous_leaked' ? /leaks/ : /passes/);
    }
  }
  assert.equal((readme.match(/testnet\/tx\/[0-9a-f]{64}/g) || []).length, 6, 'every README transaction link is checked above');
});

test('README counts and ledger ranges match the published files', () => {
  for (const doc of [blend, token]) {
    const ledgers = doc.cells.map((c) => c.execution.ledger);
    assert.ok(readme.includes(`ledgers ${Math.min(...ledgers)}-${Math.max(...ledgers)}`));
  }
  assert.ok(readme.includes(`VERIFIED ${blend.cells.length + token.cells.length}/${blend.cells.length + token.cells.length}`));
});
