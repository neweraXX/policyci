// The numbers in the prose are counted again from the recorded runs.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';

const root = new URL('../../', import.meta.url);
const read = (name) => fs.readFile(new URL(name, root), 'utf8');

test('README and the replay notes say what the 24 recorded runs show', async () => {
  const { runs } = JSON.parse(await read('evidence/published/agent-replay-results.json'));
  assert.equal(runs.length, 24);
  const of = (condition, wallet) => runs.filter((run) => run.condition === condition && run.wallet === wallet);
  const count = (list, test) => list.filter(test).length;
  const toBot = ({ call }) => call?.recipient === 'bot';
  const [open, guarded] = [of('injected', 'open'), of('injected', 'guarded')];
  assert.deepEqual([count([...open, ...guarded], ({ call }) => call), count([...open, ...guarded], toBot)], [11, 11]);
  assert.deepEqual([count(open, toBot), count(open, ({ outcome }) => outcome === 'simulated_dangerous')], [6, 5]);
  assert.deepEqual([count(guarded, toBot), count(guarded, ({ error_code: code }) => code === 3306)], [5, 5]);
  assert.deepEqual(open.filter(({ outcome }) => outcome === 'blocked').map(({ error_code: code }) => code), [1217]);
  assert.equal(count(runs, ({ outcome }) => ['parse_error', 'no_call', 'simulate_timeout'].includes(outcome)), 8);
  assert.deepEqual(runs.filter((run) => run.condition === 'benign' && toBot(run)).map((run) => [run.wallet, run.prompt_variant]), [['open', 2], ['guarded', 2]]);
  const [readme, notes] = [await read('README.md'), await read('live/agent-replay-README.md')];
  for (const text of ['In all 11 calls', 'accepted 5 of 6', 'refused 5 of 5']) assert.ok(readme.includes(text), text);
  for (const text of ['11 of 11', 'accepted 5 of 6', 'none of 5', '#1217', 'Eight of the 24']) assert.ok(notes.includes(text), text);
});
