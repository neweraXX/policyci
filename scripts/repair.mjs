#!/usr/bin/env node
// The Protect guide, done once for real: an account whose bot key is open, a guarded key added next to it, the old one removed.
//   NET=1 scripts/noderun.sh node scripts/repair.mjs run      new testnet account, writes evidence/published/repair.json
//   NET=1 scripts/noderun.sh node scripts/repair.mjs verify   compares that file with the network and checks the account as it is now
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import * as sdk from '@stellar/stellar-sdk';
import { audit } from '../live/audit.mjs';
import { readAccount } from '../live/chain.mjs';
import { BLEND_POOL, XLM } from '../live/known.mjs';
import { addRule, enforceCall, REQ, signedCall, submitRequestsArgs, submitWithdrawArgs } from '../runner/lib/blend.mjs';
import { factsFrom } from '../verify/lib/facts.mjs';
import { address, extSigner, friendbot, makeServers, submitSoroban } from '../runner/lib/stellar.mjs';

const { Keypair, Operation, nativeToScVal, scValToNative, xdr } = sdk;
const RECORD = new URL('../evidence/published/repair.json', import.meta.url);
const EXAMPLE = new URL('../examples/bot-permission.mjs', import.meta.url).pathname;
const JOURNAL = '/tmp/repair.jsonl';
// The account build most used on testnet, from stellar/smart-account-kit, and its Ed25519 verifier.
const ACCOUNT_BUILD = 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1';
const VERIFIER = 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4';
const ONE_XLM = 10_000_000n;
const HORIZON = 'https://horizon-testnet.stellar.org';

const hex = (key) => key.rawPublicKey().toString('hex');

/** What a transaction did: XLM the bot or the account received from the pool, and the contract that refused it. */
function effectOf({ envelopeXdr, diagnosticEventsXdr }) {
  const { rejection, transfers } = factsFrom({ envelope_xdr: envelopeXdr, events: diagnosticEventsXdr });
  const [paid] = transfers.filter(({ asset_contract: asset, from }) => asset === XLM && from === BLEND_POOL);
  return { ...(paid && { paid_to: paid.to, paid: String(paid.amount) }), ...(rejection && { refused_by: rejection.contract, error: rejection.code }) };
}

/** What `make check KEY=…` answers for one key. */
async function checkKey(rpc, account, key) {
  const state = await readAccount(rpc, sdk, account);
  const { keys, findings, unknown } = audit(state, { key });
  return { permissions: keys.flatMap(({ permissions }) => permissions.map(({ id }) => id)), problems: findings.map(({ id }) => id), not_judged: unknown };
}

async function run() {
  const servers = makeServers();
  const { rpc } = servers;
  rpc.getTransaction = (hash) => rpc._getTransaction(hash); // the SDK cannot parse the newest results
  const { policies, verifier } = JSON.parse(await fs.readFile(new URL('../live/accounts.json', import.meta.url), 'utf8'));
  const [owner, oldBot, newBot] = [Keypair.random(), Keypair.random(), Keypair.random()];
  for (const key of [owner, oldBot, newBot]) await friendbot(key.publicKey());
  const steps = [];
  const note = (step, { hash, result }, check = {}) => {
    steps.push({ step, hash, ledger: Number(result.ledger), status: result.status, ...effectOf(result), ...check });
    console.log(step, result.status, hash);
  };
  const submit = (id, operation, controlSimulation = null) => submitSoroban({ rpcServer: rpc, keypair: owner, operation, journal: JOURNAL, caseId: id, configId: 'repair', controlSimulation });

  const created = await submit('create', Operation.createCustomContract({
    address: new sdk.Address(owner.publicKey()), wasmHash: Buffer.from(ACCOUNT_BUILD, 'hex'), salt: crypto.randomBytes(32),
    constructorArgs: [xdr.ScVal.scvVec([extSigner(VERIFIER, owner.rawPublicKey())]), xdr.ScVal.scvMap([])],
  }));
  const account = scValToNative(created.simulation.result.retval);
  const env = { servers, feePayer: owner, account };
  await submit('fund', Operation.invokeContractFunction({
    contract: XLM, function: 'transfer', args: [address(owner.publicKey()), address(account), nativeToScVal(30n * ONE_XLM, { type: 'i128' })],
  }));
  const deposit = await signedCall({
    ...env, verifier: VERIFIER, signer: owner, contract: BLEND_POOL, fn: 'submit', ruleId: 0, ruleIds: [0, 0],
    args: submitRequestsArgs(account, account, [{ token: XLM, amount: 20n * ONE_XLM, requestType: REQ.SupplyCollateral }]),
  });
  await submit('deposit', deposit.operation);

  // `donor` lends its footprint and nonce to a call that will be refused; without them the network would not take the transaction.
  const withdraw = async (step, bot, botVerifier, ruleId, to, donor = null) => {
    const attempt = await enforceCall({
      ...env, verifier: botVerifier, signer: bot, contract: BLEND_POOL, fn: 'submit', ruleId, args: submitWithdrawArgs(account, to, XLM, ONE_XLM), nonce: donor?.nonce ?? null,
    });
    if (!step) return attempt;
    const sent = await submit(step, attempt.operation, attempt.simulationError ? donor.simulation : null);
    note(step, sent);
    return attempt;
  };
  const both = async () => ({ old_key: await checkKey(rpc, account, hex(oldBot)), new_key: await checkKey(rpc, account, hex(newBot)) });
  const example = (...args) => /: ([0-9a-f]{64})/.exec(execFileSync('node', [EXAMPLE, ...args], { encoding: 'utf8' }))[1];
  const landed = async (hash) => ({ hash, result: await rpc._getTransaction(hash) });

  const transactions = [];
  const open = await addRule({
    ...env, verifier: VERIFIER, admin: owner, delegate: oldBot, frequency: policies.frequency_limit, guard: policies.call_guard, pool: BLEND_POOL,
    group: 'a', stack: 'P0', key: 'old bot', maxCalls: 10, transactions, journal: JOURNAL,
  });
  const added = await landed(open.tx_hash);
  note('the owner gives the bot a key with only a rate limit', added, await both());
  await withdraw('the bot withdraws 1 XLM to itself', oldBot, VERIFIER, open.rule_id, oldBot.publicKey());

  await fs.writeFile('/tmp/owner.key', owner.secret(), { mode: 0o600 });
  note('the owner adds a guarded permission for a new key', await landed(example('add', account, newBot.publicKey(), '/tmp/owner.key')), await both());
  const newRule = steps.at(-1).new_key.permissions[0];
  await withdraw('the new key withdraws 1 XLM to the account', newBot, verifier, newRule, account);
  const donor = await withdraw(null, newBot, verifier, newRule, account);
  await withdraw('the new key tries to withdraw 1 XLM to itself', newBot, verifier, newRule, newBot.publicKey(), donor);
  note('the owner removes the old permission', await landed(example('remove', account, String(open.rule_id), '/tmp/owner.key')), await both());

  await fs.writeFile(RECORD, `${JSON.stringify({
    network: 'testnet', account, account_build: ACCOUNT_BUILD, date: new Date().toISOString(), old_key: hex(oldBot), new_key: hex(newBot), steps,
  }, null, 2)}\n`);
}

// The RPC keeps a transaction's events for about a week; after that only status and ledger can be compared.
async function compareEffect(rpc, step) {
  const found = await rpc._getTransaction(step.hash);
  if (found.status === 'NOT_FOUND') return 'gone';
  const { paid_to: paidTo, paid, refused_by: refusedBy, error } = step;
  return JSON.stringify(effectOf(found)) === JSON.stringify({ paid_to: paidTo, paid, refused_by: refusedBy, error }) ? 'same' : 'different';
}

async function verify() {
  const { account, steps, old_key: oldKey, new_key: newKey } = JSON.parse(await fs.readFile(RECORD, 'utf8'));
  const problems = [];
  const { rpc } = makeServers();
  for (const item of steps) {
    const { step, hash, ledger, status } = item;
    const response = await fetch(`${HORIZON}/transactions/${hash}`);
    if (!response.ok) throw new Error(`Horizon: HTTP ${response.status} for ${hash}`);
    const transaction = await response.json();
    const effect = await compareEffect(rpc, item);
    const same = transaction.successful === (status === 'SUCCESS') && transaction.ledger === ledger && effect !== 'different';
    if (!same) problems.push(step);
    console.log(`${same ? 'ok  ' : 'FAIL'} ${step}: ${status} ${hash.slice(0, 8)}${effect === 'gone' ? ' (the RPC no longer keeps its events: status and ledger only)' : ''}`);
  }
  const last = steps.at(-1);
  for (const [name, key] of [['old_key', oldKey], ['new_key', newKey]]) {
    const now = await checkKey(rpc, account, key);
    const same = JSON.stringify(now) === JSON.stringify(last[name]);
    if (!same) problems.push(name);
    console.log(`${same ? 'ok  ' : 'FAIL'} ${name} today: permissions [${now.permissions}], problems [${now.problems}], not judged [${now.not_judged}]`);
  }
  return problems.length ? 1 : 0;
}

const commands = { run, verify };
if (!commands[process.argv[2]]) { console.error('usage: node scripts/repair.mjs run|verify'); process.exit(2); }
process.exitCode = await commands[process.argv[2]]() ?? 0;
