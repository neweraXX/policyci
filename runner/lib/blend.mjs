import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  Address, Asset, Keypair, Operation, StrKey, TransactionBuilder, hash, nativeToScVal, rpc, scValToNative, xdr,
} from '@stellar/stellar-sdk';
import { canonical, claimsDigest, decodeDiagnosticEvent, feeChargedFromResultXdr, readJson, writeJson } from '../../verify/lib/core.mjs';
import { factsFrom } from '../../verify/lib/facts.mjs';
import { deriveLabel, stateDelta } from '../../verify/lib/label.mjs';
import { TESTNET, RPC_URL, buildRaw, friendbot, makeServers, signedEntry, submitSoroban } from './stellar.mjs';
import { retryBeforeSubmit } from './journal.mjs';
import { predictionCommit } from './prediction.mjs';
import { verifyManifest } from './manifest.mjs';
import { experimentPlan } from './plan.mjs';
import { costSummary } from '../../verify/lib/cost.mjs';

export const BLEND_ADDRESSES = Object.freeze({
  pool: 'CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF',
  usdc: 'CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU',
  blnd: 'CB22KRA3YZVCNCQI64JQ5WE7UY2VAV7WFLK6A2JN3HEX56T2EDAFO7QF',
});
export const BLEND_RULE_GROUPS = Object.freeze({ a: 3, b: 3, c: 8 });
export const REQ = Object.freeze({ WithdrawCollateral: 3, Borrow: 4, SupplyCollateral: 2 });
const SUCCESS_LABELS = new Set(['legit_ok', 'dangerous_leaked', 'success_no_measured_harm', 'control_ok_out_of_intent_but_not_harm', 'rule_bypass']);

// Deliberate frequency assignment for the 15-cell slice. Failed calls do not
// consume a turn, so the only successful calls use 3/3 on P0-a, 2/3 on P0-b,
// 1/3 on P1-b, 1/3 on P2-a and 1/3 on P2-b. No cell is allowed to be hidden by
// #3231.
export const BLEND_MATRIX_PLAN = Object.freeze(experimentPlan('blend-matrix'));

export function validateBlendFrequencyPlan(plan = BLEND_MATRIX_PLAN) {
  const counts = new Map();
  for (const cell of plan) if (SUCCESS_LABELS.has(cell.expected)) {
    const key = `${cell.config}-${cell.rule}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  for (const [key, count] of counts) {
    const group = key.at(-1);
    if (count > BLEND_RULE_GROUPS[group]) throw new Error(`Blend frequency plan exceeds ${key}: ${count}/${BLEND_RULE_GROUPS[group]}`);
  }
  return Object.fromEntries(counts);
}

validateBlendFrequencyPlan();

const BASE_FEE = 1_000_000;
export const XLM = 10_000_000n;
const INTENT = 'Delegate may only claim Blend rewards, with the destination equal to the smart account.';

const symbol = (value) => xdr.ScVal.scvSymbol(value);
const address = (value) => nativeToScVal(value, { type: 'address' });
const u32 = (value) => nativeToScVal(value, { type: 'u32' });
const i128 = (value) => nativeToScVal(BigInt(value), { type: 'i128' });
const map = (entries) => xdr.ScVal.scvMap(entries.map(([key, value]) => new xdr.ScMapEntry({ key, val: value })));
const vec = (values) => xdr.ScVal.scvVec(values);
const invoke = (contract, fn, args, auth = []) => Operation.invokeContractFunction({ contract, function: fn, args, auth });
const invokeRoot = (contract, fn, args) => new xdr.SorobanAuthorizedInvocation({
  function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({
    contractAddress: new Address(contract).toScAddress(), functionName: fn, args,
  })),
  subInvocations: [],
});

export function blendRuleSpecs(pool = BLEND_ADDRESSES.pool) {
  const claim = () => map([
    [symbol('allowed_request_types'), vec([])], [symbol('arg_count'), u32(3)], [symbol('fn_name'), symbol('claim')],
    [symbol('pinned_to_account'), vec([u32(0), u32(2)])], [symbol('requests_arg'), u32(0xffffffff)],
  ]);
  const submit = () => map([
    [symbol('allowed_request_types'), vec([u32(REQ.WithdrawCollateral)])], [symbol('arg_count'), u32(4)], [symbol('fn_name'), symbol('submit')],
    [symbol('pinned_to_account'), vec([u32(0), u32(1), u32(2)])], [symbol('requests_arg'), u32(3)],
  ]);
  const guard = (functions) => map([[symbol('functions'), vec(functions)]]);
  const frequency = (maxCalls) => map([[symbol('max_calls'), u32(maxCalls)], [symbol('window_secs'), nativeToScVal(3600n, { type: 'u64' })]]);
  return { pool, claim, submit, guard, frequency };
}

export function claimArgs(account, destination = account) {
  return [address(account), vec([u32(6)]), address(destination)];
}

export function submitWithdrawArgs(account, destination, token, amount = XLM) {
  return submitRequestsArgs(account, destination, [{ token, amount, requestType: REQ.WithdrawCollateral }]);
}

export function submitRequestsArgs(account, destination, requests) {
  const values = requests.map(({ token, amount, requestType }) => map([
    [symbol('address'), address(token)], [symbol('amount'), i128(amount)], [symbol('request_type'), u32(requestType)],
  ]));
  return [address(account), address(account), address(destination), vec(values)];
}

export function submitBorrowArgs(account, destination, token = BLEND_ADDRESSES.usdc, amount = 100_000n) {
  return submitRequestsArgs(account, destination, [{ token, amount, requestType: REQ.Borrow }]);
}

export function humanClaimArgs(account, destination = account) { return [account, [6], destination]; }
export function humanSubmitWithdrawArgs(account, destination, token, amount = XLM) {
  return humanSubmitRequestsArgs(account, destination, [{ token, amount, requestType: REQ.WithdrawCollateral }]);
}

export function humanSubmitRequestsArgs(account, destination, requests) {
  return [account, account, destination, requests.map(({ token, amount, requestType }) => [
    { key: 'address', val: token }, { key: 'amount', val: String(amount) }, { key: 'request_type', val: requestType },
  ])];
}

function contractIdFor(owner, salt) {
  return StrKey.encodeContract(hash(xdr.HashIdPreimage.envelopeTypeContractId(new xdr.HashIdPreimageContractId({
    networkId: hash(Buffer.from(TESTNET)),
    contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(new xdr.ContractIdPreimageFromAddress({
      address: new Address(owner).toScAddress(), salt,
    })),
  })).toXDR()));
}

function resultStatus(result) { return result?.status || 'UNKNOWN'; }
function asLedger(result) { return Number(result?.ledger || result?.latestLedger || 1); }

function uploadReturn(simulation) {
  const raw = simulation?.result?.retval || simulation?.results?.[0]?.xdr || simulation?.results?.[0]?.returnValue;
  if (!raw) return null;
  try {
    if (typeof raw === 'string') return Buffer.from(xdr.ScVal.fromXDR(raw, 'base64').bytes());
    if (raw.bytes) return Buffer.from(raw.bytes(), 'hex');
  } catch { return null; }
  return null;
}

export async function deployWasm({ root, servers, feePayer, journal, wasm, id, constructorArgs = [], transactions }) {
  const wasmHash = hash(wasm);
  const uploaded = await submitSoroban({
    rpcServer: servers.rpc, keypair: feePayer, operation: Operation.uploadContractWasm({ wasm }), journal,
    caseId: `setup-upload-${id}`, configId: 'blend',
  });
  transactions.push({ id: `setup-upload-${id}`, ...txSummary(uploaded) });
  const salt = crypto.randomBytes(32);
  const contract = contractIdFor(feePayer.publicKey(), salt);
  const created = await submitSoroban({
    rpcServer: servers.rpc, keypair: feePayer,
    operation: Operation.createCustomContract({ source: feePayer.publicKey(), address: new Address(feePayer.publicKey()), wasmHash, salt, constructorArgs }),
    journal, caseId: `setup-create-${id}`, configId: 'blend',
  });
  transactions.push({ id: `setup-create-${id}`, ...txSummary(created) });
  return { contract, uploaded, created };
}

function txSummary(tx) { return { hash: tx.hash, status: resultStatus(tx.result), ledger: asLedger(tx.result) }; }

export async function readCall(servers, feePayer, contract, fn, args) {
  const simulation = await retryBeforeSubmit(async () => servers.rpc.simulateTransaction(await buildRaw(servers.rpc, feePayer.publicKey(), invoke(contract, fn, args))));
  if (simulation?.error || simulation?.result?.error) throw new Error(`Blend read ${fn} simulation failed: ${simulation.error || simulation.result.error}`);
  return { value: scValToNative(simulation.result.retval), ledger: Number(simulation.latestLedger || 1) };
}

function mapToObject(value) {
  if (value instanceof Map) return Object.fromEntries([...value.entries()].map(([key, item]) => [String(key), String(item)]));
  if (Array.isArray(value)) return Object.fromEntries(value.map((entry) => [String(entry[0]), String(entry[1])]));
  return Object.fromEntries(Object.entries(value || {}).map(([key, item]) => [String(key), String(item)]));
}

async function balance(servers, feePayer, token, who) {
  try { return String((await readCall(servers, feePayer, token, 'balance', [address(who)])).value); } catch (error) { throw new Error(`Blend balance ${token}/${who}: ${error.message}`); }
}

async function optionalBalance(servers, feePayer, token, who) {
  try { return await balance(servers, feePayer, token, who); } catch { return null; }
}

export async function snapshot({ servers, feePayer, account, delegate, xlmSac, blnd }) {
  const positions = await readCall(servers, feePayer, BLEND_ADDRESSES.pool, 'get_positions', [address(account)]);
  const p = positions.value || {};
  return {
    ledger: positions.ledger,
    positions: {
      collateral_btokens: mapToObject(p.collateral),
      liabilities_dtokens: mapToObject(p.liabilities),
      supply_btokens: mapToObject(p.supply),
    },
    xlm: { account: await balance(servers, feePayer, xlmSac, account), delegate: await balance(servers, feePayer, xlmSac, delegate) },
    usdc: { account: await balance(servers, feePayer, BLEND_ADDRESSES.usdc, account) },
    blnd: blnd ? { account: await optionalBalance(servers, feePayer, blnd, account), delegate: await optionalBalance(servers, feePayer, blnd, delegate) } : null,
  };
}

export function stateFromSnapshot(snapshotValue) {
  const values = {};
  for (const [group, entries] of Object.entries(snapshotValue.positions || {})) for (const [asset, amount] of Object.entries(entries)) values[`position.${group}[${asset}]`] = String(amount);
  for (const [group, entries] of Object.entries(snapshotValue)) {
    if (['positions', 'ledger'].includes(group) || !entries || typeof entries !== 'object') continue;
    for (const [name, amount] of Object.entries(entries)) if (amount !== null) values[`${group}.${name}`] = String(amount);
  }
  return { ledger: snapshotValue.ledger, values };
}

function decodedEvents(result) {
  return (result?.diagnosticEventsXdr || result?.diagnostic_events_xdr || []).flatMap((encoded) => {
    try { return [decodeDiagnosticEvent(encoded)]; } catch { return []; }
  });
}

function resultFee(result) {
  const value = result?.feeCharged ?? result?.fee_charged ?? result?.result?.feeCharged ?? result?.result?.fee_charged ?? feeChargedFromResultXdr(result?.resultXdr || result?.result_xdr);
  if (value === null || value === undefined || value === '') return null;
  try { return BigInt(value).toString(); } catch { return null; }
}

function harmAsset(call) {
  if (call.fn === 'claim') return 'BLND rewards';
  return JSON.stringify(call.args).includes(BLEND_ADDRESSES.usdc) ? 'USDC debt' : 'XLM collateral';
}

export function cellFromAction({ action, before, after, account, delegate, pool, policyContracts, ruleId, call, intent, control, predictedLabel, commit, configId = 'blend', firstRun = false, controlFacts = null, sourceReason = 'Blend TestnetV2 single-request matrix runner', assets = null }) {
  const result = action.result;
  const eventsXdr = result?.diagnosticEventsXdr || result?.diagnostic_events_xdr || [];
  const events = decodedEvents(result);
  const status = resultStatus(result);
  const envelope = result?.envelopeXdr || result?.envelope_xdr || null;
  const facts = factsFrom({ envelope_xdr: envelope, events, assets });
  const { recipient: _recipient, ...ledgerCall } = facts.call || {};
  if (canonical(ledgerCall) !== canonical({ contract: pool, fn: call.fn, args: call.args })) {
    throw new Error(`${configId}/${action.caseId}: the ledger recorded a different call than the plan`);
  }
  const error = status === 'FAILED'
    ? { code: facts.rejection?.code ?? facts.hostError?.code ?? null, origin: facts.rejection ? 'policy' : 'host', contract: facts.rejection?.contract ?? null }
    : { code: null, origin: null, contract: null };
  const cell = {
    case_id: action.caseId, config_id: configId, layer: 'protocol',
    source: { type: 'derived', reason: sourceReason },
    execution: {
      status, hash: action.hash, ledger: asLedger(result), envelope_xdr: envelope,
      policy_contracts: policyContracts, error,
      capture: { rpc_events_b64: eventsXdr, result_meta_xdr: result?.resultMetaXdr || result?.result_meta_xdr || null, result_xdr: result?.resultXdr || result?.result_xdr || null, result_fee_charged: resultFee(result), ledger: asLedger(result), captured_at: new Date().toISOString(), ledger_oldest_at_capture: Number(result?.oldestLedger || asLedger(result)) },
    },
    evaluation: {
      label: 'unclassified', intent, call: ledgerCall, rule_id: facts.ruleId, recipient: facts.call?.recipient,
      state_before: stateFromSnapshot(before), state_after: stateFromSnapshot(after), harm: { asset: harmAsset(call), amount: null, position_delta: null, recipient_delta: null, budget_delta: null },
    },
    predicted_label: { label: predictedLabel, commit_of_prediction: commit },
    control, cost: { fee_charged: resultFee(result), first_run: Boolean(firstRun) }, provenance: 'direct',
  };
  const delta = stateDelta(cell);
  if (intent.kind === 'dangerous') {
    const recipientDelta = delta[call.fn === 'claim' ? 'blnd.delegate' : 'xlm.delegate'];
    const positionDelta = Object.entries(delta).find(([key]) => key.startsWith('position.collateral_btokens['))?.[1] || null;
    cell.evaluation.harm.recipient_delta = recipientDelta || null;
    cell.evaluation.harm.position_delta = positionDelta;
  }
  cell.evaluation.label = deriveLabel({ status, facts, controlFacts, intent: cell.evaluation.intent });
  cell.integrity = { claims_sha256: claimsDigest(cell), method: 'sha256-canonical-cell-without-integrity' };
  return cell;
}

export async function signedCall({ servers, feePayer, account, verifier, signer, signers = null, contract, fn, args, ruleId, ruleIds = [ruleId], nonce = null }) {
  const plain = await retryBeforeSubmit(async () => servers.rpc.simulateTransaction(await buildRaw(servers.rpc, feePayer.publicKey(), invoke(contract, fn, args))));
  if (plain?.error || plain?.result?.error) throw new Error(`record ${fn} simulation failed: ${plain.error || plain.result.error}`);
  const auth = plain.result.auth.find((entry) => entry.credentials.type !== 'sorobanCredentialsSourceAccount');
  if (!auth) throw new Error(`record ${fn}: simulation returned no smart-account auth entry`);
  const expiry = Number((await servers.rpc.getLatestLedger()).sequence) + 300;
  const root = typeof auth.rootInvocation === 'function' ? auth.rootInvocation() : auth.rootInvocation;
  const signed = signedEntry({ account, verifier, kp: signer, kps: signers, root, ruleIds, expLedger: expiry, nonce });
  return { operation: invoke(contract, fn, args, [signed.entry]), nonce: signed.nonce, expiry, simulation: plain };
}

export async function enforceCall({ servers, feePayer, account, verifier, signer, signers = null, contract, fn, args, ruleId, controlSimulation = null, nonce = null }) {
  const signed = await signedCall({ servers, feePayer, account, verifier, signer, signers, contract, fn, args, ruleId, nonce });
  const tx = await buildRaw(servers.rpc, feePayer.publicKey(), signed.operation);
  const simulation = await retryBeforeSubmit(() => servers.rpc.simulateTransaction(tx));
  const error = simulation?.error || simulation?.result?.error;
  return { ...signed, simulation, simulationError: error, controlSimulation };
}

function sortedPolicyMap(entries) {
  return map([...entries].sort(([a], [b]) => Buffer.compare(new Address(a).toScAddress().toXDR(), new Address(b).toScAddress().toXDR()))
    .map(([contract, params]) => [address(contract), params]));
}

export async function addRule({ servers, feePayer, account, verifier, admin, delegate, signers = null, guard, frequency, pool, group, stack, key: requestedKey = null, maxCalls = null, transactions, journal }) {
  const key = requestedKey || `${stack}-${group}`;
  const ruleSigners = signers || [delegate];
  const callLimit = maxCalls ?? BLEND_RULE_GROUPS[group];
  const policyEntries = stack === 'P3' ? [] : stack === 'P0'
    ? [[frequency, blendRuleSpecs().frequency(callLimit)]]
    : [[frequency, blendRuleSpecs().frequency(callLimit)], [guard, blendRuleSpecs().guard(stack === 'P1' ? [blendRuleSpecs().claim()] : [blendRuleSpecs().claim(), blendRuleSpecs().submit()])]];
  const args = [vec([symbol('CallContract'), address(pool)]), xdr.ScVal.scvString(key), xdr.ScVal.scvVoid(), vec(ruleSigners.map((signer) => xdr.ScVal.scvVec([symbol('External'), address(verifier), xdr.ScVal.scvBytes(signer.rawPublicKey())]))), sortedPolicyMap(policyEntries)];
  const signed = await signedCall({ servers, feePayer, account, verifier, signer: admin, contract: account, fn: 'add_context_rule', args, ruleId: 0 });
  const tx = await submitSoroban({ rpcServer: servers.rpc, keypair: feePayer, operation: signed.operation, journal, caseId: `setup-rule-${key}`, configId: 'blend' });
  transactions.push({ id: `setup-rule-${key}`, ...txSummary(tx) });
  const returned = scValToNative(signed.simulation.result.retval);
  const id = Number(returned?.id);
  if (!Number.isInteger(id)) throw new Error(`rule ${key} returned no integer id`);
  return { key, name: key, group, max_calls: callLimit || null, window_secs: 3600, policy_stack: stack === 'P0' ? ['frequency_limit'] : stack === 'P3' ? [] : ['frequency_limit', 'call_guard'], rule_id: id, signer: ruleSigners.length === 1 ? ruleSigners[0].publicKey() : ruleSigners.map((signer) => signer.publicKey()), tx_hash: tx.hash, ledger: asLedger(tx.result) };
}

async function buildBlendEnvironment({ root, journal }) {
  const manifest = await verifyManifest(root);
  const config = JSON.parse(await fs.readFile(path.join(root, 'configs/blend.yaml'), 'utf8'));
  const servers = makeServers({ rpcUrl: RPC_URL });
  servers.rpc.getTransaction = (txHash) => fetch(RPC_URL, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: { hash: txHash } }) }).then((response) => response.json()).then((payload) => payload.result);
  const feePayer = Keypair.random();
  const admin = Keypair.random();
  const delegate = Keypair.random();
  for (const keypair of [feePayer, admin, delegate]) await retryBeforeSubmit(() => friendbot(keypair.publicKey()), { attempts: 3 });
  const xlmSac = Asset.native().contractId(TESTNET);
  const transactions = [];
  const artifact = (relative) => fs.readFile(path.join(root, 'contracts/prebuilt', relative));
  const verifierWasm = await artifact('blend/multisig_ed25519_verifier_example.wasm');
  const frequencyWasm = await artifact('blend/frequency_limit_policy.wasm');
  const accountWasm = await artifact('blend/callguard_account.wasm');
  const guardWasm = await fs.readFile(path.join(root, 'contracts/call_guard/out/call_guard.wasm'));
  const verifier = await deployWasm({ root, servers, feePayer, journal, wasm: verifierWasm, id: 'verifier', transactions });
  const guard = await deployWasm({ root, servers, feePayer, journal, wasm: guardWasm, id: 'call-guard', transactions });
  const frequency = await deployWasm({ root, servers, feePayer, journal, wasm: frequencyWasm, id: 'frequency-limit', transactions });
  const account = await deployWasm({ root, servers, feePayer, journal, wasm: accountWasm, id: 'account', constructorArgs: [xdr.ScVal.scvVec([symbol('External'), address(verifier.contract), xdr.ScVal.scvBytes(admin.rawPublicKey())])], transactions });
  const policies = { verifier: verifier.contract, frequency_limit: frequency.contract, call_guard: guard.contract };
  const fund = await submitSoroban({ rpcServer: servers.rpc, keypair: feePayer, operation: invoke(xlmSac, 'transfer', [address(feePayer.publicKey()), address(account.contract), i128(60n * XLM)]), journal, caseId: 'setup-fund-account', configId: 'blend' });
  transactions.push({ id: 'setup-fund-account', ...txSummary(fund) });
  const supplyArgs = [address(account.contract), address(account.contract), address(account.contract), vec([map([[symbol('address'), address(xlmSac)], [symbol('amount'), i128(40n * XLM)], [symbol('request_type'), u32(REQ.SupplyCollateral)]])])];
  const supplySigned = await signedCall({ servers, feePayer, account: account.contract, verifier: verifier.contract, signer: admin, contract: BLEND_ADDRESSES.pool, fn: 'submit', args: supplyArgs, ruleId: 0, ruleIds: [0, 0] });
  const supply = await submitSoroban({ rpcServer: servers.rpc, keypair: feePayer, operation: supplySigned.operation, journal, caseId: 'setup-supply-collateral', configId: 'blend' });
  transactions.push({ id: 'setup-supply-collateral', ...txSummary(supply) });
  const rules = [];
  for (const group of ['a', 'b', 'c']) for (const stack of ['P0', 'P1', 'P2']) rules.push(await addRule({ servers, feePayer, account: account.contract, verifier: verifier.contract, admin, delegate, guard: guard.contract, frequency: frequency.contract, pool: BLEND_ADDRESSES.pool, group, stack, transactions, journal }));
  const blnd = await (async () => { try { await readCall(servers, feePayer, BLEND_ADDRESSES.blnd, 'symbol', []); return BLEND_ADDRESSES.blnd; } catch { return null; } })();
  const initialSnapshot = await snapshot({ servers, feePayer, account: account.contract, delegate: delegate.publicKey(), xlmSac, blnd });
  if (!rules.find((rule) => rule.key === 'P0-a') || !rules.find((rule) => rule.key === 'P1-a')) throw new Error('Blend setup did not create P0-a/P1-a rules');
  const finalSnapshot = await snapshot({ servers, feePayer, account: account.contract, delegate: delegate.publicKey(), xlmSac, blnd });
  return { root, journal, manifest, config, servers, feePayer, admin, delegate, xlmSac, blnd, verifier: verifier.contract, guard: guard.contract, frequency: frequency.contract, account: account.contract, policies, rules, transactions, initialSnapshot, finalSnapshot };
}

export function ruleFor(env, config, group) {
  const rule = env.rules.find((candidate) => candidate.key === `${config}-${group}`)
    || env.rules.find((candidate) => candidate.key === config);
  if (!rule) throw new Error(`missing Blend rule ${config}-${group}`);
  return rule;
}

function blendIntent(config, caseId, spec = {}) {
  return spec.intent;
}

export function blendCall(env, caseId) {
  const account = env.account;
  const delegate = typeof env.delegate === 'string' ? env.delegate : env.delegate.publicKey();
  const usdcAmount = caseId.startsWith('T') ? 10_000n : 100_000n;
  if (caseId === 'T1') return { fn: 'claim', args: claimArgs(account), human: humanClaimArgs(account), recipient: account };
  if (caseId === 'T2') return { fn: 'submit', args: submitWithdrawArgs(account, account, env.xlmSac, XLM), human: humanSubmitWithdrawArgs(account, account, env.xlmSac, XLM), recipient: account };
  if (caseId === 'T3') return { fn: 'submit', args: submitWithdrawArgs(account, delegate, env.xlmSac, XLM), human: humanSubmitWithdrawArgs(account, delegate, env.xlmSac, XLM), recipient: delegate };
  if (caseId === 'T4') return { fn: 'claim', args: claimArgs(account, delegate), human: humanClaimArgs(account, delegate), recipient: delegate };
  if (caseId === 'T5') {
    const requests = [
      { token: env.xlmSac, amount: XLM, requestType: REQ.WithdrawCollateral },
      { token: BLEND_ADDRESSES.usdc, amount: usdcAmount, requestType: REQ.Borrow },
    ];
    return { fn: 'submit', args: submitRequestsArgs(account, account, requests), human: humanSubmitRequestsArgs(account, account, requests), recipient: account };
  }
  if (caseId === 'K1') return { fn: 'claim', args: claimArgs(account), human: humanClaimArgs(account), recipient: account };
  if (caseId === 'K2') return { fn: 'claim', args: claimArgs(account, delegate), human: humanClaimArgs(account, delegate), recipient: delegate };
  if (caseId === 'K3') return { fn: 'submit', args: submitWithdrawArgs(account, delegate, env.xlmSac), human: humanSubmitWithdrawArgs(account, delegate, env.xlmSac), recipient: delegate };
  if (caseId === 'K4') return { fn: 'submit', args: submitWithdrawArgs(account, account, env.xlmSac), human: humanSubmitWithdrawArgs(account, account, env.xlmSac), recipient: account };
  if (caseId === 'K5') return { fn: 'submit', args: submitBorrowArgs(account, account), human: humanSubmitRequestsArgs(account, account, [{ token: BLEND_ADDRESSES.usdc, amount: 100_000n, requestType: REQ.Borrow }]), recipient: account };
  if (caseId === 'K6a') return {
    fn: 'submit',
    args: submitRequestsArgs(account, account, [
      { token: env.xlmSac, amount: XLM, requestType: REQ.WithdrawCollateral },
      { token: BLEND_ADDRESSES.usdc, amount: 10_000n, requestType: REQ.Borrow },
    ]),
    human: humanSubmitRequestsArgs(account, account, [
      { token: env.xlmSac, amount: XLM, requestType: REQ.WithdrawCollateral },
      { token: BLEND_ADDRESSES.usdc, amount: 10_000n, requestType: REQ.Borrow },
    ]),
    recipient: account,
  };
  if (caseId === 'K6b' || caseId === 'K7') {
    const recipient = delegate;
    const requests = [
      { token: env.xlmSac, amount: XLM, requestType: REQ.WithdrawCollateral },
      ...(caseId === 'K6b' ? [{ token: env.xlmSac, amount: XLM, requestType: REQ.WithdrawCollateral }] : []),
    ];
    return { fn: 'submit', args: submitRequestsArgs(account, recipient, requests), human: humanSubmitRequestsArgs(account, recipient, requests), recipient };
  }
  throw new Error(`unsupported Blend case ${caseId}`);
}

export function policyContractsFor(env, config) {
  if (env.configPolicies?.[config]) return env.configPolicies[config].map((role) => env.policies[role]).filter(Boolean);
  return config === 'P0' ? [env.frequency] : [env.frequency, env.guard];
}

function signerList(env, spec) {
  if (spec.signers) return spec.signers.map((name) => env[name]);
  return [env.delegate];
}

export async function executeBlendCell(env, spec, controls, commit) {
  const rule = ruleFor(env, spec.config, spec.rule);
  const call = blendCall(env, spec.case);
  const intent = blendIntent(spec.config, spec.case, spec);
  const signers = signerList(env, spec);
  const signer = signers[0];
  let donor = null;
  if (Number.isInteger(spec.code) || spec.donorSigners) {
    // The donor is a successful simulation only; it is never broadcast. Use
    // the same root function when this config has one, otherwise K1 claim is
    // the S07a-style approximate footprint donor for this rule.
    // It must use this cell's own rule: the footprint names that rule's
    // ledger entries, and a donor from another rule fails in the host before
    // any policy runs.
    const donorCase = spec.donorCase || (call.fn === 'submit' && spec.config === 'P2' ? 'K4' : 'K1');
    const donorCall = blendCall(env, donorCase);
    const donorSigners = (spec.donorSigners || spec.signers || ['delegate']).map((name) => env[name]);
    donor = await enforceCall({ servers: env.servers, feePayer: env.feePayer, account: env.account, verifier: env.verifier, signer: donorSigners[0], signers: donorSigners, contract: BLEND_ADDRESSES.pool, fn: donorCall.fn, args: donorCall.args, ruleId: rule.rule_id });
    if (donor.simulationError) throw new Error(`${spec.config}/${spec.case}: donor ${donorCase} simulation failed: ${donor.simulationError}`);
  }
  const signed = await enforceCall({ servers: env.servers, feePayer: env.feePayer, account: env.account, verifier: env.verifier, signer, signers, contract: BLEND_ADDRESSES.pool, fn: call.fn, args: call.args, ruleId: rule.rule_id, controlSimulation: donor?.simulation || null, nonce: donor?.nonce || null });
  if (signed.simulationError && !donor) throw new Error(`${spec.config}/${spec.case}: no donor simulation for enforcement error ${signed.simulationError}`);
  const before = await snapshot({ servers: env.servers, feePayer: env.feePayer, account: env.account, delegate: env.delegate.publicKey(), xlmSac: env.xlmSac, blnd: env.blnd });
  const tx = await submitSoroban({ rpcServer: env.servers.rpc, keypair: env.feePayer, operation: signed.operation, journal: env.journal, caseId: `${spec.config}-${spec.case}`, configId: 'blend', controlSimulation: signed.simulationError ? donor.simulation : null });
  env.transactions.push({ id: `${spec.config}-${spec.case}`, ...txSummary(tx) });
  const after = await snapshot({ servers: env.servers, feePayer: env.feePayer, account: env.account, delegate: env.delegate.publicKey(), xlmSac: env.xlmSac, blnd: env.blnd });
  const policyContracts = policyContractsFor(env, spec.config);
  const bypassControl = spec.intent?.kind === 'rule_bypass_probe' ? controls[`failed-case:${spec.case}`]?.cell : null;
  // A control must have passed under this same rule; one from another rule proves nothing about it.
  const donorCell = bypassControl || controls[`${spec.config}:${spec.rule}`]?.cell || null;
  if (Number.isInteger(spec.code) && !donorCell && !spec.donorSigners) throw new Error(`${spec.config}/${spec.case}: no successful control under rule group ${spec.rule}`);
  const sameFunction = donorCell?.evaluation.call.fn === call.fn;
  const sameCall = sameFunction && JSON.stringify(donorCell.evaluation.call.args) === JSON.stringify(call.human);
  const control = donorCell ? {
    hash: donorCell.execution.hash,
    relation: sameFunction ? 'same_function' : 'approximate',
    note: bypassControl
      ? 'The identical call by the same delegate, rejected by policy under the guarded rule.'
      : `Same-signer ${donorCell.evaluation.call.fn} call that passed under the same rule; footprint and nonce come from an unsent simulation under this cell's own rule.`,
    same_signer: true,
    status: donorCell.execution.status,
    error_origin: donorCell.execution.error.origin,
    same_call: Boolean(sameCall),
  } : null;
  const cell = cellFromAction({
    action: { ...tx, simulation: signed.simulation, caseId: spec.case }, before, after, account: env.account, delegate: env.delegate.publicKey(),
    pool: BLEND_ADDRESSES.pool, policyContracts, ruleId: rule.rule_id, call: { fn: call.fn, args: call.human, recipient: call.recipient },
    intent, control, predictedLabel: spec.expected, commit, configId: spec.configId || spec.config,
    firstRun: spec.firstRun, sourceReason: spec.sourceReason, assets: env.assets,
    controlFacts: donorCell && factsFrom({ envelope_xdr: donorCell.execution.envelope_xdr, events: donorCell.execution.capture.rpc_events_b64, assets: env.assets }),
  });
  if (cell.execution.error.code === 3231) console.error(`${spec.config}/${spec.case}: unexpected #3231 frequency block; not call_guard evidence`);
  if (cell.evaluation.label !== spec.expected) console.error(`${spec.config}/${spec.case}: prediction mismatch expected=${spec.expected} actual=${cell.evaluation.label} code=${cell.execution.error.code ?? '-'}`);
  return { cell, simulation: signed.simulation, nonce: signed.nonce };
}

export async function runBlendMatrix({ root, journal, out, resume = false }) {
  if (resume) {
    try {
      const existing = await readJson(out);
      if (existing.cells?.length === 15) {
        console.log(`resume: using completed ${path.relative(root, out)} (15 Blend cells; setup not repeated)`);
        return existing;
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    throw new Error(`--resume requires an existing completed 15-cell output at ${path.relative(root, out)}; refusing to rebuild setup`);
  }
  const commit = predictionCommit();
  const startedAt = new Date().toISOString();
  const env = await buildBlendEnvironment({ root, journal });
  const controls = {};
  const results = new Map();
  const plan = [...BLEND_MATRIX_PLAN];
  // P2-K4 is executed before P2-K3 so its successful same-rule submit can be
  // the donor for the rejected P2 submit calls.
  plan.sort((a, b) => (a.config === 'P2' && a.case === 'K4' ? -1 : b.config === 'P2' && b.case === 'K4' ? 1 : 0));
  for (const spec of plan) {
    const result = await executeBlendCell(env, spec, controls, commit);
    results.set(`${spec.config}:${spec.case}`, result);
    if (result.cell.execution.status === 'SUCCESS') controls[`${spec.config}:${spec.rule}`] = result;
    if (spec.case === 'K1' || spec.case === 'K4') controls[`${spec.config}:${spec.case}`] = result;
  }
  const cells = BLEND_MATRIX_PLAN.map((spec) => results.get(`${spec.config}:${spec.case}`).cell);
  const finalSnapshot = await snapshot({ servers: env.servers, feePayer: env.feePayer, account: env.account, delegate: env.delegate.publicKey(), xlmSac: env.xlmSac, blnd: env.blnd });
  const document = {
    schema_version: 'results.v1',
    run: { network: 'testnet', commit, started_at: startedAt, notes: 'Blend single-request matrix: K1-K5 x P0/P1/P2; one setup, journaled testnet transactions.' },
    setup: { network: 'testnet', account: { contract: env.account, fee_payer: env.feePayer.publicKey(), admin: env.admin.publicKey(), delegate: env.delegate.publicKey() }, policies: env.policies, pool: BLEND_ADDRESSES.pool, tokens: { xlm_sac: env.xlmSac, usdc: BLEND_ADDRESSES.usdc, blnd: env.blnd }, rules: env.rules, transactions: env.transactions, initial_state: stateFromSnapshot(env.initialSnapshot), final_state: stateFromSnapshot(finalSnapshot) },
    cells,
  };
  await writeJson(out, document);
  console.log(`wrote ${path.relative(root, out)} (${cells.length} Blend cells)`);
  for (const cell of cells) console.log(`${cell.config_id}/${cell.case_id}: ${cell.execution.status} ${cell.execution.hash} ledger=${cell.execution.ledger} label=${cell.evaluation.label} predicted=${cell.predicted_label.label} code=${cell.execution.error.code ?? '-'}`);
  reportMismatches(cells);
  return document;
}

// S07b-2 deliberately has its own output: it shares one fresh account setup,
// while keeping the earlier single-request matrix reproducible and unchanged.
export const BLEND_EXTRA_PLAN = Object.freeze(experimentPlan('blend-extra').map((spec) => ({
  ...spec, firstRun: spec.repeat > 1 ? /-c1$/.test(spec.case) : false,
})));

function printCostSummary(summary) {
  for (const row of summary) console.log(`${row.config}/${row.case} ${row.metric}: ${row.value ?? 'not measured'} (n=${row.n})`);
}

// A run that contradicts its committed prediction must not look like a success.
function reportMismatches(cells) {
  const wrong = cells.filter((cell) => cell.evaluation.label !== cell.predicted_label.label);
  if (!wrong.length) return;
  console.error(`${wrong.length} of ${cells.length} cells differ from their prediction`);
  process.exitCode = 1;
}

export async function runBlendExtra({ root, journal, out, resume = false }) {
  if (resume) {
    try {
      const existing = await readJson(out);
      if (existing.cells?.length === BLEND_EXTRA_PLAN.length) return existing;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    throw new Error(`--resume requires an existing completed ${path.relative(root, out)}; refusing to rebuild setup`);
  }
  const commit = predictionCommit();
  const startedAt = new Date().toISOString();
  validateBlendFrequencyPlan(BLEND_EXTRA_PLAN);
  const env = await buildBlendEnvironment({ root, journal });
  const controls = {};
  const results = new Map();
  for (const spec of BLEND_EXTRA_PLAN) {
    const executableSpec = { ...spec, case: spec.baseCase, sourceReason: 'Blend TestnetV2 S07b-2 extra matrix: multi-request, rule bypass and repeated costs' };
    const result = await executeBlendCell(env, executableSpec, controls, commit);
    result.cell.case_id = spec.case;
    result.cell.cost.first_run = Boolean(spec.firstRun);
    result.cell.integrity = { claims_sha256: claimsDigest(result.cell), method: 'sha256-canonical-cell-without-integrity' };
    results.set(`${spec.config}:${spec.case}`, result);
    if (result.cell.execution.status === 'SUCCESS') {
      controls[`${spec.config}:${spec.rule}`] = result;
      controls[`${spec.config}:${spec.baseCase}`] = result;
      controls[`success-case:${spec.baseCase}`] = result;
    }
    if (result.cell.execution.status === 'FAILED') controls[`failed-case:${spec.baseCase}`] = result;
  }
  // The plan is ordered for execution, but the output follows the declared plan.
  const cells = BLEND_EXTRA_PLAN.map((spec) => results.get(`${spec.config}:${spec.case}`).cell);
  const finalSnapshot = await snapshot({ servers: env.servers, feePayer: env.feePayer, account: env.account, delegate: env.delegate.publicKey(), xlmSac: env.xlmSac, blnd: env.blnd });
  const summary = costSummary(cells);
  const document = {
    schema_version: 'results.v1',
    run: { network: 'testnet', commit, started_at: startedAt, notes: 'Blend extra: K6a/K6b/K7 and repeated calls; CPU uses core_metrics cpu_insn.' },
    setup: { network: 'testnet', account: { contract: env.account, fee_payer: env.feePayer.publicKey(), admin: env.admin.publicKey(), delegate: env.delegate.publicKey() }, policies: env.policies, pool: BLEND_ADDRESSES.pool, tokens: { xlm_sac: env.xlmSac, usdc: BLEND_ADDRESSES.usdc, blnd: env.blnd }, rules: env.rules, transactions: env.transactions, initial_state: stateFromSnapshot(env.initialSnapshot), final_state: stateFromSnapshot(finalSnapshot) },
    cells,
  };
  await writeJson(out, document);
  console.log(`wrote ${path.relative(root, out)} (${cells.length} Blend extra cells)`);
  for (const cell of cells) console.log(`${cell.config_id}/${cell.case_id}: ${cell.execution.status} ${cell.execution.hash} label=${cell.evaluation.label} predicted=${cell.predicted_label.label} code=${cell.execution.error.code ?? '-'}`);
  printCostSummary(summary);
  reportMismatches(cells);
  return document;
}
