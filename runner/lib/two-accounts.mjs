import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Asset, Horizon, Keypair, Operation, TransactionBuilder, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { writeJson } from '../../verify/lib/core.mjs';
import { factsFrom as eventFacts } from '../../verify/lib/facts.mjs';
import { deriveLabel } from '../../verify/lib/label.mjs';
import { experimentAssets, experimentPlan } from './plan.mjs';
import { predictionCommit } from './prediction.mjs';
import {
  BLEND_ADDRESSES, REQ, XLM, addRule, blendCall, deployWasm, enforceCall, executeBlendCell,
  readCall, ruleFor, signedCall, snapshot, stateFromSnapshot, submitBorrowArgs, submitRequestsArgs,
} from './blend.mjs';
import { TESTNET, HORIZON_URL, RPC_URL, buildRaw, friendbot, makeServers, submitSoroban } from './stellar.mjs';
import { retryBeforeSubmit } from './journal.mjs';
import { verifyManifest } from './manifest.mjs';
import { DEMO_BOT_SEED_TEXT } from '../../live/demo-key.mjs';

const PLAN = Object.freeze(experimentPlan('two-accounts'));

function txSummary(tx) { return { hash: tx.hash, status: tx.result?.status || 'UNKNOWN', ledger: Number(tx.result?.ledger || 1) }; }
function accountEnv(shared, account) { return { ...shared, ...account, account: account.contract }; }
function signerNames(spec) { return spec.signers || ['delegate']; }
function signers(env, names) { return names.map((name) => env[name]); }
function actionStatus(simulation) { return simulation?.error || simulation?.result?.error ? 'FAILED' : 'SUCCESS'; }
function eventXdr(simulation) {
  if (simulation?.diagnosticEventsXdr || simulation?.diagnostic_events_xdr) return simulation.diagnosticEventsXdr || simulation.diagnostic_events_xdr;
  return (simulation?.events || []).flatMap((event) => {
    try { return [typeof event === 'string' ? event : event.toXDR('base64')]; } catch { return []; }
  });
}

async function simulationEnvelope(env, operation) {
  const tx = await buildRaw(env.servers.rpc, env.feePayer.publicKey(), operation);
  return tx.toEnvelope().toXDR('base64');
}

function predictionOf(spec, facts, simulation) {
  const status = actionStatus(simulation);
  const errorText = simulation?.error || simulation?.result?.error || '';
  const simulatedCode = /#(\d+)/.exec(String(errorText))?.[1];
  const errorCode = status === 'FAILED' ? facts.rejection?.code ?? facts.hostError?.code ?? (simulatedCode ? Number(simulatedCode) : null) : null;
  return { status, errorCode, label: deriveLabel({ status, facts, intent: spec.intent }) };
}

function expectedStatus(label) { return label.endsWith('_blocked_correct_cause') || label === 'dangerous_blocked_by_host' ? 'FAILED' : 'SUCCESS'; }

async function simulatePlannedCell(env, spec) {
  const rule = ruleFor(env, spec.config, spec.rule);
  const call = blendCall(env, spec.case);
  const keys = signers(env, signerNames(spec));
  const signed = await enforceCall({
    servers: env.servers, feePayer: env.feePayer, account: env.account, verifier: env.verifier,
    signer: keys[0], signers: keys, contract: BLEND_ADDRESSES.pool, fn: call.fn, args: call.args, ruleId: rule.rule_id,
  });
  const envelope = await simulationEnvelope(env, signed.operation);
  const facts = eventFacts({ envelope_xdr: envelope, events: eventXdr(signed.simulation), assets: env.assets });
  return { ...predictionOf(spec, facts, signed.simulation), simulation: signed.simulation, simulationError: signed.simulationError, call, rule };
}

// Signs and simulates every cell before any is sent. A label that needs measured balances or a control is settled by the run itself.
async function preflight(envs) {
  const mismatches = [];
  for (const spec of PLAN) {
    const env = envs[spec.config];
    const result = await simulatePlannedCell(env, spec);
    const labelComparable = !['dangerous_leaked', 'dangerous_blocked_correct_cause', 'out_of_intent_blocked_correct_cause'].includes(spec.expected);
    if (result.status !== expectedStatus(spec.expected) || result.errorCode !== spec.code || (labelComparable && result.label !== spec.expected)) {
      mismatches.push(`${spec.config}/${spec.case}: predicted ${spec.expected}/${spec.code ?? '-'}, simulated ${result.label}/${result.errorCode ?? '-'} (${result.simulationError || 'no error text'})`);
    }
  }
  if (mismatches.length) throw new Error(`two-accounts preflight mismatch; no cells sent\n${mismatches.join('\n')}`);
}

async function ensureBot(env) {
  const bot = env.bot;
  const horizon = new Horizon.Server(HORIZON_URL);
  try { await horizon.loadAccount(bot.publicKey()); }
  catch (error) {
    if (error.response?.status !== 404) throw error;
    await retryBeforeSubmit(() => friendbot(bot.publicKey()), { attempts: 3 });
  }
  const account = await retryBeforeSubmit(() => horizon.loadAccount(bot.publicKey()), { attempts: 3 });
  const name = String((await readCall(env.servers, env.feePayer, BLEND_ADDRESSES.blnd, 'name', [])).value);
  const [code, issuer] = name.split(':');
  const hasTrustline = account.balances.some((item) => item.asset_code === code && item.asset_issuer === issuer);
  if (!hasTrustline) {
    const tx = new TransactionBuilder(account, { fee: '1000', networkPassphrase: TESTNET })
      .addOperation(Operation.changeTrust({ asset: new Asset(code, issuer) })).setTimeout(60).build();
    tx.sign(bot);
    await horizon.submitTransaction(tx);
  }
}

async function makeEnvironment({ root, journal }) {
  const manifest = await verifyManifest(root);
  const servers = makeServers({ rpcUrl: RPC_URL });
  servers.rpc.getTransaction = (hash) => fetch(RPC_URL, {
    method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: { hash } }),
  }).then((response) => response.json()).then((payload) => payload.result);
  const feePayer = Keypair.random();
  const bot = Keypair.fromRawEd25519Seed(crypto.createHash('sha256').update(DEMO_BOT_SEED_TEXT).digest());
  const admins = { open: Keypair.random(), guarded: Keypair.random(), joint: Keypair.random() };
  const keyFile = path.join(root, 'evidence/two-accounts-admin.key');
  await fs.writeFile(keyFile, `${JSON.stringify(Object.fromEntries(Object.entries(admins).map(([name, kp]) => [name, kp.secret()])))}\n`, { mode: 0o600 });
  await fs.chmod(keyFile, 0o600);
  for (const kp of [feePayer, ...Object.values(admins)]) await retryBeforeSubmit(() => friendbot(kp.publicKey()), { attempts: 3 });
  const xlmSac = Asset.native().contractId(TESTNET);
  const transactions = [];
  const artifact = (relative) => fs.readFile(path.join(root, 'contracts/prebuilt', relative));
  const verifierWasm = await artifact('blend/multisig_ed25519_verifier_example.wasm');
  const frequencyWasm = await artifact('blend/frequency_limit_policy.wasm');
  const accountWasm = await artifact('blend/callguard_account.wasm');
  const guardWasm = await fs.readFile(path.join(root, 'contracts/call_guard/out/call_guard.wasm'));
  const deploy = (wasm, id, constructorArgs = []) => deployWasm({ root, servers, feePayer, journal, wasm, id, constructorArgs, transactions });
  const verifier = await deploy(verifierWasm, 'verifier');
  const guard = await deploy(guardWasm, 'call-guard');
  const frequency = await deploy(frequencyWasm, 'frequency-limit');
  const policies = { verifier: verifier.contract, frequency_limit: frequency.contract, call_guard: guard.contract };
  const accounts = {};
  for (const name of ['open', 'guarded', 'joint']) {
    const deployed = await deploy(accountWasm, `account-${name}`, [
      xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('External'), nativeToScVal(verifier.contract, { type: 'address' }), xdr.ScVal.scvBytes(admins[name].rawPublicKey())]),
    ]);
    accounts[name] = { contract: deployed.contract, admin: admins[name], delegate: bot, rules: [] };
  }
  const shared = { root, journal, manifest, servers, feePayer, bot, delegate: bot, verifier: verifier.contract, guard: guard.contract, frequency: frequency.contract, policies, xlmSac, blnd: BLEND_ADDRESSES.blnd, assets: experimentAssets('two-accounts'), transactions };
  const configs = {
    open: { stack: 'P0', signers: ['delegate'], policy: ['frequency_limit'] },
    guarded: { stack: 'P2', signers: ['delegate'], policy: ['frequency_limit', 'call_guard'] },
    joint: { stack: 'P3', signers: ['admin', 'delegate'], policy: [] },
    'joint-rate': { stack: 'P0', signers: ['admin', 'delegate'], policy: ['frequency_limit'] },
  };
  for (const name of Object.keys(accounts)) {
    const env = accountEnv(shared, accounts[name]);
    const fund = Operation.invokeContractFunction({ contract: xlmSac, function: 'transfer', args: [nativeToScVal(feePayer.publicKey(), { type: 'address' }), nativeToScVal(env.account, { type: 'address' }), nativeToScVal(60n * XLM, { type: 'i128' })] });
    await submitSoroban({ rpcServer: servers.rpc, keypair: feePayer, operation: fund, journal, caseId: `setup-fund-${name}`, configId: 'two-accounts' }).then((tx) => transactions.push({ id: `setup-fund-${name}`, ...txSummary(tx) }));
    const supply = await signedCall({ ...env, signer: admins[name], contract: BLEND_ADDRESSES.pool, fn: 'submit', args: submitRequestsArgs(env.account, env.account, [{ token: xlmSac, amount: 40n * XLM, requestType: REQ.SupplyCollateral }]), ruleId: 0, ruleIds: [0, 0] });
    await submitSoroban({ rpcServer: servers.rpc, keypair: feePayer, operation: supply.operation, journal, caseId: `setup-supply-${name}`, configId: 'two-accounts' }).then((tx) => transactions.push({ id: `setup-supply-${name}`, ...txSummary(tx) }));
    const borrow = await signedCall({ ...env, signer: admins[name], contract: BLEND_ADDRESSES.pool, fn: 'submit', args: submitBorrowArgs(env.account, env.account, BLEND_ADDRESSES.usdc, 5_000_000n), ruleId: 0 });
    await submitSoroban({ rpcServer: servers.rpc, keypair: feePayer, operation: borrow.operation, journal, caseId: `setup-borrow-${name}`, configId: 'two-accounts' }).then((tx) => transactions.push({ id: `setup-borrow-${name}`, ...txSummary(tx) }));
    const configNames = name === 'joint' ? ['joint', 'joint-rate'] : [name];
    for (const configName of configNames) {
      const cfg = configs[configName];
      const rule = await addRule({ ...env, admin: admins[name], delegate: bot, signers: signers(env, cfg.signers), guard: guard.contract, frequency: frequency.contract, pool: BLEND_ADDRESSES.pool, group: configName === 'joint-rate' ? 'b' : 'a', stack: cfg.stack, key: configName, maxCalls: 1000, transactions, journal });
      accounts[name].rules.push(rule);
    }
    accounts[name].initialSnapshot = await snapshot({ servers, feePayer, account: env.account, delegate: bot.publicKey(), xlmSac, blnd: BLEND_ADDRESSES.blnd });
  }
  await ensureBot(shared);
  return { ...shared, accounts, configPolicies: Object.fromEntries(Object.entries(configs).map(([name, cfg]) => [name, cfg.policy])) };
}

export async function runTwoAccounts({ root, journal, out }) {
  const commit = predictionCommit();
  const startedAt = new Date().toISOString();
  const base = await makeEnvironment({ root, journal });
  const envs = {};
  for (const spec of PLAN) {
    const accountName = spec.config === 'open' || spec.config === 'guarded' ? spec.config : 'joint';
    envs[spec.config] = accountEnv(base, base.accounts[accountName]);
    envs[spec.config].configPolicies = base.configPolicies;
  }
  await preflight(envs);
  const passed = {};
  const results = new Map();
  const claimedAt = {};
  for (const spec of PLAN) {
    const env = envs[spec.config];
    const enhanced = spec.config === 'joint'
      ? { ...spec, signers: ['delegate'], donorSigners: ['admin', 'delegate'], donorCase: 'T3' }
      : spec;
    if (spec.case === 'T4' && claimedAt[spec.config]) {
      const remaining = 60_000 - (Date.now() - claimedAt[spec.config]);
      if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
    }
    // Compare a blocked claim with a claim that passed, and a blocked submit with a submit that passed.
    const alike = passed[`${spec.config}:${blendCall(env, spec.case).fn}`];
    const result = await executeBlendCell(env, enhanced, alike ? { [`${spec.config}:${spec.rule}`]: alike } : {}, commit);
    results.set(`${spec.config}:${spec.case}`, result);
    if (spec.case === 'T1') claimedAt[spec.config] = Date.now();
    if (result.cell.execution.status === 'SUCCESS') passed[`${spec.config}:${result.cell.evaluation.call.fn}`] = result;
    if (result.cell.evaluation.label !== spec.expected) process.exitCode = 1;
  }
  const cells = PLAN.map((spec) => results.get(`${spec.config}:${spec.case}`).cell);
  const finalStates = {};
  for (const [name, account] of Object.entries(base.accounts)) {
    const env = accountEnv(base, account);
    finalStates[name] = stateFromSnapshot(await snapshot({ servers: base.servers, feePayer: base.feePayer, account: env.account, delegate: base.bot.publicKey(), xlmSac: base.xlmSac, blnd: BLEND_ADDRESSES.blnd }));
  }
  const ruleForName = (name) => {
    const owner = name === 'joint-rate' ? 'joint' : name;
    return base.accounts[owner].rules.find((rule) => rule.key === name);
  };
  const liveAccounts = {
    network: 'testnet', created_ledger: Math.min(...base.transactions.map((tx) => tx.ledger)),
    accounts: {
      open: { account: base.accounts.open.contract, rule: ruleForName('open').rule_id },
      guarded: { account: base.accounts.guarded.contract, rule: ruleForName('guarded').rule_id },
      joint: { account: base.accounts.joint.contract, rules: { joint: ruleForName('joint').rule_id, 'joint-rate': ruleForName('joint-rate').rule_id } },
    },
    bot: base.bot.publicKey(), policies: base.policies, verifier: base.verifier,
  };
  await writeJson(path.join(root, 'live/accounts.json'), liveAccounts);
  const document = {
    schema_version: 'results.v1',
    run: { network: 'testnet', commit, started_at: startedAt, notes: 'One bot key on three smart accounts: open, guarded, and one whose rules name two signers.' },
    setup: {
      network: 'testnet', account: { contract: base.accounts.open.contract, fee_payer: base.feePayer.publicKey(), admin: base.accounts.open.admin.publicKey(), delegate: base.bot.publicKey() },
      accounts: Object.fromEntries(Object.entries(base.accounts).map(([name, account]) => [name, { contract: account.contract, fee_payer: base.feePayer.publicKey(), admin: account.admin.publicKey(), delegate: base.bot.publicKey(), rules: account.rules.map((rule) => rule.key) }])),
      policies: base.policies, pool: BLEND_ADDRESSES.pool, tokens: { xlm_sac: base.xlmSac, usdc: BLEND_ADDRESSES.usdc, blnd: BLEND_ADDRESSES.blnd },
      rules: Object.values(base.accounts).flatMap((account) => account.rules), transactions: base.transactions,
      initial_state: Object.fromEntries(Object.entries(base.accounts).map(([name, account]) => [name, stateFromSnapshot(account.initialSnapshot)])), final_state: finalStates,
    },
    cells,
  };
  await writeJson(out, document);
  console.log(`wrote ${path.relative(root, out)} (${cells.length} two-account cells)`);
  for (const cell of cells) console.log(`${cell.config_id}/${cell.case_id}: ${cell.execution.status} ${cell.execution.hash} label=${cell.evaluation.label} predicted=${cell.predicted_label.label} code=${cell.execution.error.code ?? '-'}`);
  return document;
}
