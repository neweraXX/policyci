import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import * as sdk from '@stellar/stellar-sdk';
import { callArguments, demoBot, simulateCall } from '../attack.mjs';

const read = async (file) => JSON.parse(await fs.readFile(new URL(`../../${file}`, import.meta.url), 'utf8'));
const { experiments: { 'two-accounts': plan } } = await read('configs/experiments.json');
const evidence = await read('evidence/published/two-accounts-results.json');
const demo = await read('live/accounts.json');

test('the demo key is the bot of the published accounts', () => assert.equal(demoBot(sdk).publicKey(), demo.bot));

test('every call the page can make has the arguments of the recorded transaction', () => {
  for (const { config, case: id, call } of plan.cells.filter(({ config: name }) => name in demo.accounts)) {
    const recorded = evidence.cells.find((cell) => cell.config_id === config && cell.case_id === id).execution.envelope_xdr;
    const [operation] = sdk.TransactionBuilder.fromXDR(recorded, sdk.Networks.TESTNET).operations;
    const invoked = operation.func.invokeContract();
    const args = callArguments(sdk, call, { account: demo.accounts[config].account, bot: demo.bot, assets: plan.assets });
    assert.equal(invoked.functionName().toString(), call.fn);
    assert.deepEqual(args.map((arg) => arg.toXDR('base64')), invoked.args().map((arg) => arg.toXDR('base64')), `${config}/${id}`);
  }
});

test('simulateCall retries a rate-limited RPC (429) three times, with a pause, instead of failing on the first answer', async () => {
  let calls = 0;
  const server = {
    _simulateTransaction: async () => {
      calls += 1;
      const error = new Error('Request failed with status code 429');
      error.response = { status: 429 };
      throw error;
    },
  };
  const started = Date.now();
  await assert.rejects(
    simulateCall(server, sdk, {
      call: { fn: 'claim', recipient: 'account', requests: [] },
      account: demo.accounts.open.account, ruleId: demo.accounts.open.rule, verifier: demo.verifier, pool: plan.assets.pool, assets: plan.assets,
      key: demoBot(sdk),
    }),
    /429/,
  );
  assert.equal(calls, 3, 'tries exactly three times before giving up, matching chain.mjs');
  assert.ok(Date.now() - started >= 500, 'paused before at least one retry instead of asking again right away');
});
