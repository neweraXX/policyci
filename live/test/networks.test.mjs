import assert from 'node:assert/strict';
import test from 'node:test';
import * as sdk from '@stellar/stellar-sdk';
import { audit } from '../audit.mjs';
import { ContractError, NotAnAccount } from '../chain.mjs';
import { TOKENS } from '../known.mjs';
import { NETWORKS, NotAsked, onNetworks } from '../networks.mjs';
import { NotAChange } from '../preview.mjs';

const never = () => new Promise(() => {});
const none = async () => { throw new NotAnAccount('none'); };
const down = async () => { throw new Error('Failed to fetch'); };
const found = async () => 'account';
const on = (testnet, mainnet, names) => onNetworks((url) => (url === NETWORKS.testnet ? testnet : mainnet)(), names);

test('an account is found on either network, without waiting for the other', async () => {
  assert.deepEqual(await on(none, found), { network: 'mainnet', value: 'account' });
  assert.deepEqual(await on(found, never), { network: 'testnet', value: 'account' });
  assert.deepEqual(await on(down, found), { network: 'mainnet', value: 'account' });
});

test('"no such account" needs the word of every network', async () => {
  await assert.rejects(on(none, none), NotAnAccount);
  for (const [testnet, mainnet, silent, without] of [[none, down, ['mainnet'], ['testnet']], [down, none, ['testnet'], ['mainnet']], [down, down, ['testnet', 'mainnet'], []]]) {
    await assert.rejects(on(testnet, mainnet), (error) => {
      assert.ok(error instanceof NotAsked);
      assert.deepEqual([error.networks, error.without, error.message], [silent, without, 'Failed to fetch']);
      return true;
    });
  }
});

test('a refused change or a wrong text is final, whatever the other network does', async () => {
  for (const error of [new ContractError(3000), new NotAChange('no')]) {
    const refuse = async () => { throw error; };
    for (const other of [never, none, down]) {
      await assert.rejects(on(other, refuse), error);
      await assert.rejects(on(refuse, other), error);
    }
  }
});

test('a network that fails after the answer is ignored', async () => {
  const unhandled = [];
  const note = (error) => unhandled.push(error);
  process.on('unhandledRejection', note);
  const late = () => new Promise((_, reject) => { setTimeout(() => reject(new Error('late')), 5); });
  assert.equal((await on(found, late)).network, 'testnet');
  await new Promise((resolve) => { setTimeout(resolve, 30); });
  process.off('unhandledRejection', note);
  assert.deepEqual(unhandled, []);
});

test('only the named networks are asked', async () => {
  const asked = [];
  await onNetworks(async (url) => asked.push(url), ['testnet']);
  assert.deepEqual(asked, [NETWORKS.testnet]);
  await assert.rejects(on(down, none, ['testnet']), { networks: ['testnet'], without: [] });
});

test('token names belong to the addresses the network gives those tokens', () => {
  const { Asset, Networks } = sdk;
  const usdc = new Asset('USDC', 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN');
  assert.deepEqual(TOKENS, {
    [Asset.native().contractId(Networks.TESTNET)]: 'XLM', [Asset.native().contractId(Networks.PUBLIC)]: 'XLM', [usdc.contractId(Networks.PUBLIC)]: 'USDC',
  });
});

test('a USDC limit is written in USDC', () => {
  const [contract] = Object.entries(TOKENS).find(([, name]) => name === 'USDC');
  const rule = {
    id: 1, name: 'bot', context: 'CallContract', contract, validUntil: null, signers: [{ type: 'External', verifier: 'C-V', publicKey: 'aa' }],
    policies: [{ contract: 'C-LIMIT', kind: 'spending_limit', settings: { spending_limit: 500000000n, period_ledgers: 17280 } }],
  };
  const { keys } = audit({ account: 'C-ACCOUNT', count: 1, nextId: 2, rules: [rule], ledgers: { from: 5, to: 5 }, missing: [] });
  assert.equal(keys[0].permissions[0].may, 'transfer up to 50 USDC every 17280 ledgers, to anyone');
  assert.equal(keys[0].permissions[0].on, 'USDC');
});
