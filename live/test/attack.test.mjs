import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import * as sdk from '@stellar/stellar-sdk';
import { callArguments, demoBot } from '../attack.mjs';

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
