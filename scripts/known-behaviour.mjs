#!/usr/bin/env node
// Does `make check` describe an account build the way that build behaves? For every account in known-builds.txt this creates
// an account on testnet, adds permissions with two signers, reads them with the checker, then simulates one transfer
// signed by one key and by both. A transfer must pass exactly when the checker says enough keys signed,
// and the checker must report the problems listed below and no others. Before each permission is added or removed, the unsigned
// transaction is previewed; the preview must equal what the checker reads afterwards.
//   NET=1 scripts/noderun.sh node scripts/known-behaviour.mjs
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import * as sdk from '@stellar/stellar-sdk';
import { audit } from '../live/audit.mjs';
import { readAccount } from '../live/chain.mjs';
import { XLM } from '../live/known.mjs';
import { preview } from '../live/preview.mjs';
import { RPC_URL, address, buildRaw, extSigner, friendbot, makeServers, map, signedEntry, submitSoroban, symbol } from '../runner/lib/stellar.mjs';

const { Keypair, Operation, nativeToScVal, scValToNative, xdr } = sdk;
const TRANSFER = nativeToScVal(1n, { type: 'i128' });
const JOURNAL = '/tmp/known-behaviour.jsonl';
const OLD_DIGEST = ['1e51389', '252b35f'];
// Testnet contracts published by stellar/smart-account-kit, and the rate limit used by this repo's experiments.
const VERIFIER = 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4';
const THRESHOLD = 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S';
const SPENDING = 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5';
const { policies: { frequency_limit: RATE }, verifier: SECOND_VERIFIER } = JSON.parse(await fs.readFile(new URL('../live/accounts.json', import.meta.url), 'utf8'));

const u32 = (value) => nativeToScVal(value, { type: 'u32' });
const threshold = (needed) => map({ threshold: u32(needed) });
const rate = map({ max_calls: u32(100), window_secs: nativeToScVal(3600n, { type: 'u64' }) });
const spending = map({ period_ledgers: u32(17280), spending_limit: nativeToScVal(1000n, { type: 'i128' }) });
const policyMap = (entries) => xdr.ScVal.scvMap(entries.map(([contract, settings]) => new xdr.ScMapEntry({ key: address(contract), val: settings }))
  .sort((a, b) => Buffer.compare(a.key().toXDR(), b.key().toXDR())));

// Policies, and what the checker must report. `way-around`: the bot also holds the narrower spending-limit permission.
const PERMISSIONS = {
  'no policy': { policies: [], findings: [] },
  'rate limit': { policies: [[RATE, rate]], findings: ['way-around', 'one-signer-is-enough'] },
  'threshold 1': { policies: [[THRESHOLD, threshold(1)]], findings: ['way-around'] },
  'threshold 2': { policies: [[THRESHOLD, threshold(2)]], findings: [] },
  'spending limit': { policies: [[SPENDING, spending]], findings: ['one-signer-is-enough'] },
  'threshold 2 + rate': { policies: [[THRESHOLD, threshold(2)], [RATE, rate]], findings: [] },
  'one key twice': { policies: [[THRESHOLD, threshold(2)]], twice: true, findings: ['way-around', 'one-signer-is-enough'] },
};

// The SDK cannot parse the newest transaction results, so read them as plain JSON.
const rawTransaction = (hash) => fetch(RPC_URL, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: { hash } }),
}).then((response) => response.json()).then(({ result }) => result);

/** One smart account of one build, with its keys. */
function smartAccount({ rpc, payer, account, oldDigest }) {
  const invoke = (contract, name, args, auth) => Operation.invokeContractFunction({ contract, function: name, args, ...(auth && { auth }) });
  async function signed(contract, name, args, keys, ruleId, verifiers) {
    const plain = await rpc.simulateTransaction(await buildRaw(rpc, payer.publicKey(), invoke(contract, name, args)));
    if (plain.error) throw new Error(`${name}: ${plain.error.split('\n')[0]}`);
    const { entry } = signedEntry({
      account, verifier: VERIFIER, verifiers, kps: keys, root: plain.result.auth[0].rootInvocation(), ruleIds: [ruleId],
      expLedger: (await rpc.getLatestLedger()).sequence + 100, oldDigest,
    });
    return invoke(contract, name, args, [entry]);
  }
  return {
    send: async (id, ...call) => submitSoroban({ rpcServer: rpc, keypair: payer, operation: await signed(...call), journal: JOURNAL, caseId: id, configId: 'known' }),
    async passes(...call) {
      const { error } = await rpc.simulateTransaction(await buildRaw(rpc, payer.publicKey(), await signed(...call)));
      return { ok: !error, error };
    },
  };
}

async function testBuild({ revision, wasm }) {
  const { rpc } = makeServers();
  rpc.getTransaction = rawTransaction;
  const [payer, owner, bot] = [Keypair.random(), Keypair.random(), Keypair.random()];
  await friendbot(payer.publicKey());
  const ownerSigner = extSigner(VERIFIER, owner.rawPublicKey());
  const created = await submitSoroban({
    rpcServer: rpc, keypair: payer, journal: JOURNAL, caseId: 'create', configId: 'known',
    operation: Operation.createCustomContract({
      address: new sdk.Address(payer.publicKey()), wasmHash: Buffer.from(wasm, 'hex'), salt: crypto.randomBytes(32),
      constructorArgs: [xdr.ScVal.scvVec([ownerSigner]), xdr.ScVal.scvMap([])],
    }),
  });
  const account = scValToNative(created.simulation.result.retval);
  await submitSoroban({
    rpcServer: rpc, keypair: payer, journal: JOURNAL, caseId: 'fund', configId: 'known',
    operation: Operation.invokeContractFunction({
      contract: XLM, function: 'transfer', args: [address(payer.publicKey()), address(account), nativeToScVal(1000n, { type: 'i128' })],
    }),
  });
  const wallet = smartAccount({ rpc, payer, account, oldDigest: OLD_DIGEST.includes(revision) });
  const both = xdr.ScVal.scvVec([ownerSigner, extSigner(VERIFIER, bot.rawPublicKey())]);
  const same = xdr.ScVal.scvVec([VERIFIER, SECOND_VERIFIER].map((verifier) => extSigner(verifier, bot.rawPublicKey())));
  const withoutLedgers = ({ ledgers, ...answer }) => JSON.stringify(answer);
  const previews = [];
  // Previews one unsigned change, makes it, and compares the two answers.
  const change = async (label, fn, args) => {
    const unsigned = await buildRaw(rpc, payer.publicKey(), Operation.invokeContractFunction({ contract: account, function: fn, args }));
    const { then } = await preview(rpc, sdk, unsigned.toXDR());
    await wallet.send(label, account, fn, args, [owner], 0);
    previews.push({ label, same: withoutLedgers(then) === withoutLedgers(audit(await readAccount(rpc, sdk, account))) });
  };
  for (const [name, { policies, twice }] of Object.entries(PERMISSIONS)) {
    const context = xdr.ScVal.scvVec([symbol('CallContract'), address(XLM)]);
    await change(name, 'add_context_rule', [context, xdr.ScVal.scvString(name), xdr.ScVal.scvVoid(), twice ? same : both, policyMap(policies)]);
  }
  const state = await readAccount(rpc, sdk, account);
  const { keys: [{ permissions: rules }], findings } = audit(state, { key: bot.rawPublicKey().toString('hex') });
  const lines = await Promise.all(rules.map(async ({ id, name, needed, alone }) => {
    const { twice, findings: expected } = PERMISSIONS[name];
    const transfer = [XLM, 'transfer', [address(account), address(payer.publicKey()), TRANSFER]];
    const [one, all] = await Promise.all([
      twice ? wallet.passes(...transfer, [bot, bot], id, [VERIFIER, SECOND_VERIFIER]) : wallet.passes(...transfer, [bot], id),
      wallet.passes(...transfer, twice ? [bot, bot] : [owner, bot], id, twice ? [VERIFIER, SECOND_VERIFIER] : []),
    ]);
    const reported = findings.filter(({ permissions }) => permissions.at(-1) === id).map((finding) => finding.id);
    const agrees = one.ok === alone && all.ok && (one.ok || /Error\(Auth, InvalidAction\)/.test(one.error))
      && JSON.stringify(reported) === JSON.stringify(expected);
    const said = ({ ok, error }) => (ok ? 'passes' : `refused, ${error.split('\n')[0]}`);
    return { ok: agrees, text: `${agrees ? 'ok  ' : 'FAIL'} ${name}: needs ${needed}, bot alone ${alone ? 'can' : 'cannot'}, reports ${reported.join(' + ') || 'nothing'}; bot ${said(one)}; all signers ${said(all)}` };
  }));
  await change('removing one', 'remove_context_rule', [u32(rules[0].id)]);
  const right = previews.filter(({ same }) => same).length;
  const foreseen = right === previews.length;
  lines.push({ ok: foreseen, text: `${foreseen ? 'ok  ' : 'FAIL'} ${right} of ${previews.length} previews equal the account read after signing${foreseen ? '' : `: not ${previews.filter(({ same }) => !same).map(({ label }) => label)}`}` });
  const complete = !state.missing.length && rules.length === Object.keys(PERMISSIONS).length;
  return { ok: complete && lines.every(({ ok }) => ok), text: [`${wasm.slice(0, 8)} from ${revision}, account ${account}`, ...lines.map(({ text }) => `  ${text}`), ...state.missing.map((gap) => `  FAIL not read: ${gap}`)].join('\n') };
}

const list = await fs.readFile(new URL('known-builds.txt', import.meta.url), 'utf8');
const accounts = list.split('\n').filter((line) => line.startsWith('account ')).map((line) => line.split(' '));
const results = await Promise.allSettled(accounts.map(([, revision, , , , wasm]) => testBuild({ revision: revision.slice(0, 7), wasm })));
for (const { value, reason } of results) console.log(value?.text ?? `FAIL ${reason.message}`);
process.exitCode = results.length && results.every(({ value }) => value?.ok) ? 0 : 1;
