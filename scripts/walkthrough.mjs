#!/usr/bin/env node
// Two short stories played once for real, each on a new testnet account, and recorded for the website:
//   signature  a guarded bot key is blocked, the owner signs one open permission, and the same call goes through (Home)
//   repair     a bot with an open key gets a guarded one, and the old permission is removed (Protect)
// NET=1 scripts/noderun.sh node scripts/walkthrough.mjs run signature|repair   writes evidence/published/<name>.json
// NET=1 scripts/noderun.sh node scripts/walkthrough.mjs verify                 compares both files with the network and the accounts as they are now
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import * as sdk from '@stellar/stellar-sdk';
import { audit } from '../live/audit.mjs';
import { readAccount } from '../live/chain.mjs';
import { guardedPermission } from '../live/guard-rule.mjs';
import { BLEND_POOL, XLM } from '../live/known.mjs';
import { preview } from '../live/preview.mjs';
import { addRule, enforceCall, REQ, signedCall, submitRequestsArgs, submitWithdrawArgs } from '../runner/lib/blend.mjs';
import { factsFrom } from '../verify/lib/facts.mjs';
import { address, buildRaw, extSigner, friendbot, makeServers, submitSoroban } from '../runner/lib/stellar.mjs';

const { Keypair, Operation, nativeToScVal, scValToNative, xdr } = sdk;
const recordOf = (name) => new URL(`../evidence/published/${name}.json`, import.meta.url);
const EXAMPLE = new URL('../examples/bot-permission.mjs', import.meta.url).pathname;
const JOURNAL = '/tmp/walkthrough.jsonl';
// The account build most used on testnet, from stellar/smart-account-kit, and its Ed25519 verifier.
const ACCOUNT_BUILD = 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1';
const VERIFIER = 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4';
const ONE_XLM = 10_000_000n;
const HORIZON = 'https://horizon-testnet.stellar.org';

const hex = (key) => key.rawPublicKey().toString('hex');

/** What a transaction asked of the pool, what it did (XLM the bot or the account received), and the contract that refused it. */
function effectOf({ envelopeXdr, diagnosticEventsXdr }) {
  const { call, rejection, transfers } = factsFrom({ envelope_xdr: envelopeXdr, events: diagnosticEventsXdr });
  const [paid] = transfers.filter(({ asset_contract: asset, from }) => asset === XLM && from === BLEND_POOL);
  return {
    ...(call?.contract === BLEND_POOL && { asked: { fn: call.fn, args: call.args } }),
    ...(paid && { paid_to: paid.to, paid: String(paid.amount) }), ...(rejection && { refused_by: rejection.contract, error: rejection.code }),
  };
}

/** What `make check KEY=…` answers for one key. */
async function checkKey(rpc, account, key) {
  const state = await readAccount(rpc, sdk, account);
  const { keys, findings, unknown } = audit(state, { key });
  return { permissions: keys.flatMap(({ permissions }) => permissions.map(({ id }) => id)), problems: findings.map(({ id }) => id), not_judged: unknown };
}

/** A funded account with 20 XLM in the Blend pool, owned by one key, and the moves both stories use. */
async function newAccount(...bots) {
  const servers = makeServers();
  const { rpc } = servers;
  rpc.getTransaction = (hash) => rpc._getTransaction(hash); // the SDK cannot parse the newest results
  const { policies, verifier } = JSON.parse(await fs.readFile(new URL('../live/accounts.json', import.meta.url), 'utf8'));
  const owner = Keypair.random();
  for (const key of [owner, ...bots]) await friendbot(key.publicKey());
  const submit = (id, operation, controlSimulation = null) => submitSoroban({ rpcServer: rpc, keypair: owner, operation, journal: JOURNAL, caseId: id, configId: 'walkthrough', controlSimulation });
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

  const steps = [];
  const note = (step, { hash, result }, check = {}) => {
    steps.push({ step, hash, ledger: Number(result.ledger), status: result.status, ...effectOf(result), ...check });
    console.log(step, result.status, hash);
  };
  // `donor` lends its footprint and nonce to a call that will be refused; without them the network would not take the transaction.
  const withdraw = async (step, bot, botVerifier, ruleId, to, donor = null) => {
    const attempt = await enforceCall({
      ...env, verifier: botVerifier, signer: bot, contract: BLEND_POOL, fn: 'submit', ruleId, args: submitWithdrawArgs(account, to, XLM, ONE_XLM), nonce: donor?.nonce ?? null,
    });
    if (!step) return attempt;
    note(step, await submit(step, attempt.operation, attempt.simulationError ? donor.simulation : null));
    return attempt;
  };
  const save = async (name, rest) => fs.writeFile(recordOf(name), `${JSON.stringify({
    network: 'testnet', account, account_build: ACCOUNT_BUILD, date: new Date().toISOString(), ...rest, steps,
  }, null, 2)}\n`);
  return { rpc, owner, account, env, policies, verifier, submit, note, withdraw, save, steps };
}

const landed = async (rpc, hash) => ({ hash, result: await rpc._getTransaction(hash) });

async function repair() {
  const [oldBot, newBot] = [Keypair.random(), Keypair.random()];
  const { rpc, owner, account, env, policies, verifier, note, withdraw, save, steps } = await newAccount(oldBot, newBot);
  const both = async () => ({ old_key: await checkKey(rpc, account, hex(oldBot)), new_key: await checkKey(rpc, account, hex(newBot)) });
  const example = (...args) => /: ([0-9a-f]{64})/.exec(execFileSync('node', [EXAMPLE, ...args], { encoding: 'utf8' }))[1];
  const open = await addRule({
    ...env, verifier: VERIFIER, admin: owner, delegate: oldBot, frequency: policies.frequency_limit, guard: policies.call_guard, pool: BLEND_POOL,
    group: 'a', stack: 'P0', key: 'old bot', maxCalls: 10, transactions: [], journal: JOURNAL,
  });
  note('the owner gives the bot a key with only a rate limit', await landed(rpc, open.tx_hash), await both());
  await withdraw('the bot withdraws 1 XLM to itself', oldBot, VERIFIER, open.rule_id, oldBot.publicKey());

  await fs.writeFile('/tmp/owner.key', owner.secret(), { mode: 0o600 });
  note('the owner adds a guarded permission for a new key', await landed(rpc, example('add', account, newBot.publicKey(), '/tmp/owner.key')), await both());
  const newRule = steps.at(-1).new_key.permissions[0];
  await withdraw('the new key withdraws 1 XLM to the account', newBot, verifier, newRule, account);
  const donor = await withdraw(null, newBot, verifier, newRule, account);
  await withdraw('the new key tries to withdraw 1 XLM to itself', newBot, verifier, newRule, newBot.publicKey(), donor);
  note('the owner removes the old permission', await landed(rpc, example('remove', account, String(open.rule_id), '/tmp/owner.key')), await both());
  await save('repair', { old_key: hex(oldBot), new_key: hex(newBot) });
}

async function signature() {
  const bot = Keypair.random();
  const { rpc, owner, account, env, policies, verifier, submit, note, withdraw, save } = await newAccount(bot);
  const checked = async () => ({ bot: await checkKey(rpc, account, hex(bot)) });
  const guarded = guardedPermission(sdk, {
    name: 'blend bot', pool: BLEND_POOL, botKey: bot.rawPublicKey(), verifier, callGuard: policies.call_guard, rateLimit: policies.frequency_limit, callsPerHour: 100,
  });
  const quickFix = [guarded[0], xdr.ScVal.scvString('quick fix'), guarded[2], guarded[3], xdr.ScVal.scvMap([])];
  const add = async (args) => {
    const signed = await signedCall({ ...env, verifier: VERIFIER, signer: owner, contract: account, fn: 'add_context_rule', args, ruleId: 0 });
    return submit('add', signed.operation);
  };
  note('the owner gives the bot one guarded permission', await add(guarded), await checked());
  await withdraw('the bot withdraws 1 XLM to the account', bot, verifier, 1, account);
  const donor = await withdraw(null, bot, verifier, 1, account);
  await withdraw('the bot tries to withdraw 1 XLM to itself', bot, verifier, 1, bot.publicKey(), donor);

  const unsigned = await buildRaw(rpc, owner.publicKey(), Operation.invokeContractFunction({ contract: account, function: 'add_context_rule', args: quickFix }));
  const { then } = await preview(rpc, sdk, unsigned.toXDR(), { key: hex(bot) });
  note('the owner signs a second permission, with no limits', await add(quickFix), {
    previewed: { problems: then.findings.map(({ id }) => id), text: then.findings.map(({ text }) => text), not_judged: then.unknown }, ...await checked(),
  });
  await withdraw('the bot sends the same withdrawal through the new permission', bot, verifier, 2, bot.publicKey());
  await save('signature', { bot: hex(bot), bot_address: bot.publicKey() });
}

// The RPC keeps a transaction's events for about a week; after that only status and ledger can be compared.
async function compareEffect(rpc, step) {
  const found = await rpc._getTransaction(step.hash);
  if (found.status === 'NOT_FOUND') return 'gone';
  const { asked, paid_to: paidTo, paid, refused_by: refusedBy, error } = step;
  const plain = (value) => JSON.stringify(value, (_, item) => (typeof item === 'bigint' ? String(item) : item));
  return plain(effectOf(found)) === plain({ asked, paid_to: paidTo, paid, refused_by: refusedBy, error }) ? 'same' : 'different';
}

async function verifyOne(name) {
  const record = JSON.parse(await fs.readFile(recordOf(name), 'utf8'));
  const { rpc } = makeServers();
  let right = true;
  const say = (same, text) => { right &&= same; console.log(`${same ? 'ok  ' : 'FAIL'} ${text}`); };
  for (const item of record.steps) {
    const { step, hash, ledger, status } = item;
    const response = await fetch(`${HORIZON}/transactions/${hash}`);
    if (!response.ok) throw new Error(`Horizon: HTTP ${response.status} for ${hash}`);
    const transaction = await response.json();
    const effect = await compareEffect(rpc, item);
    const same = transaction.successful === (status === 'SUCCESS') && transaction.ledger === ledger && effect !== 'different';
    say(same, `${step}: ${status} ${hash.slice(0, 8)}${effect === 'gone' ? ' (the RPC no longer keeps its events: status and ledger only)' : ''}`);
  }
  for (const key of ['old_key', 'new_key', 'bot'].filter((field) => record[field])) {
    const last = record.steps.filter((step) => step[key]).at(-1)[key];
    const now = await checkKey(rpc, record.account, record[key]);
    say(JSON.stringify(now) === JSON.stringify(last), `${key} today: permissions [${now.permissions}], problems [${now.problems}], not judged [${now.not_judged}]`);
  }
  return right;
}

async function verify() {
  let right = true;
  for (const name of ['signature', 'repair']) { console.log(`== ${name}`); right = await verifyOne(name) && right; }
  return right ? 0 : 1;
}

const stories = { signature, repair };
const [command, name] = process.argv.slice(2);
if (command === 'run' && stories[name]) await stories[name]();
else if (command === 'verify') process.exitCode = await verify();
else { console.error('usage: node scripts/walkthrough.mjs run signature|repair, or verify'); process.exitCode = 2; }
