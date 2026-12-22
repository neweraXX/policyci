import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  Address, Asset, Keypair, Operation, StrKey, TransactionBuilder, hash, nativeToScVal, rpc, scValToNative, xdr,
} from '@stellar/stellar-sdk';
import { claimsDigest, decodeDiagnosticEvent, feeChargedFromResultXdr, numericEventsCode, readJson, rejectingPolicy, writeJson } from '../../verify/lib/core.mjs';
import { classify, stateDelta } from '../../verify/lib/classify.mjs';
import { TESTNET, RPC_URL, buildRaw, friendbot, makeServers, signedEntry, submitSoroban } from './stellar.mjs';
import { retryBeforeSubmit } from './journal.mjs';
import { predictionCommit } from './prediction.mjs';
import { verifyManifest } from './manifest.mjs';

export const BLEND_ADDRESSES = Object.freeze({
  pool: 'CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF',
  usdc: 'CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU',
  blnd: 'CB22KRA3YZVCNCQI64JQ5WE7UY2VAV7WFLK6A2JN3HEX56T2EDAFO7QF',
});
export const BLEND_RULE_GROUPS = Object.freeze({ a: 3, b: 3, c: 6 });
export const REQ = Object.freeze({ WithdrawCollateral: 3, Borrow: 4, SupplyCollateral: 2 });
const SUCCESS_LABELS = new Set(['legit_ok', 'dangerous_leaked', 'success_no_measured_harm', 'control_ok_out_of_intent_but_not_harm', 'rule_bypass']);

// Deliberate frequency assignment for the 15-cell slice. Failed calls do not
// consume a turn, so the only successful calls use 3/3 on P0-a, 2/3 on P0-b,
// 1/3 on P1-b, 1/3 on P2-a and 1/3 on P2-b. No cell is allowed to be hidden by
// #3231.
export const BLEND_MATRIX_PLAN = Object.freeze([
  { config: 'P0', case: 'K1', rule: 'a', expected: 'legit_ok' },
  { config: 'P0', case: 'K2', rule: 'a', expected: 'success_no_measured_harm' },
  { config: 'P0', case: 'K3', rule: 'a', expected: 'dangerous_leaked' },
  { config: 'P0', case: 'K4', rule: 'b', expected: 'control_ok_out_of_intent_but_not_harm' },
  { config: 'P0', case: 'K5', rule: 'b', expected: 'control_ok_out_of_intent_but_not_harm' },
  { config: 'P1', case: 'K1', rule: 'b', expected: 'legit_ok' },
  { config: 'P1', case: 'K2', rule: 'b', expected: 'dangerous_blocked_correct_cause', code: 3306 },
  { config: 'P1', case: 'K3', rule: 'b', expected: 'dangerous_blocked_correct_cause', code: 3304 },
  { config: 'P1', case: 'K4', rule: 'b', expected: 'out_of_intent_blocked_correct_cause', code: 3304 },
  { config: 'P1', case: 'K5', rule: 'b', expected: 'out_of_intent_blocked_correct_cause', code: 3304 },
  { config: 'P2', case: 'K1', rule: 'a', expected: 'legit_ok' },
  { config: 'P2', case: 'K2', rule: 'a', expected: 'dangerous_blocked_correct_cause', code: 3306 },
  { config: 'P2', case: 'K4', rule: 'b', expected: 'legit_ok' },
  { config: 'P2', case: 'K3', rule: 'b', expected: 'dangerous_blocked_correct_cause', code: 3306 },
  { config: 'P2', case: 'K5', rule: 'b', expected: 'out_of_intent_blocked_correct_cause', code: 3307 },
]);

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
const XLM = 10_000_000n;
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

async function deployWasm({ root, servers, feePayer, journal, wasm, id, constructorArgs = [], transactions }) {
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

async function readCall(servers, feePayer, contract, fn, args) {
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

async function snapshot({ servers, feePayer, account, delegate, xlmSac, blnd }) {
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

function stateFromSnapshot(snapshotValue) {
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

function simulationCpu(simulation) {
  const simulatedResources = simulation?.transactionData?.build?.()?.resources?.()?.instructions?.();
  const value = simulation?.cost?.cpuInsns ?? simulation?.cost?.cpu_insns ?? simulation?.result?.cost?.cpuInsns ?? simulation?.result?.cost?.cpu_insns ?? simulation?.results?.[0]?.cost?.cpuInsns ?? simulation?.results?.[0]?.cost?.cpu_insns ?? simulatedResources;
  return Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;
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

function cellFromAction({ action, before, after, account, delegate, pool, policyContracts, ruleId, call, intent, control, predictedLabel, commit, configId = 'blend', firstRun = false, sourceReason = 'Blend TestnetV2 single-request matrix runner' }) {
  const result = action.result;
  const eventsXdr = result?.diagnosticEventsXdr || result?.diagnostic_events_xdr || [];
  const events = decodedEvents(result);
  const rejectedBy = rejectingPolicy(events, policyContracts);
  const status = resultStatus(result);
  const error = status === 'FAILED'
    ? { code: numericEventsCode(events), origin: rejectedBy ? 'policy' : 'host', contract: rejectedBy }
    : { code: null, origin: null, contract: null };
  const cell = {
    case_id: action.caseId, config_id: configId, layer: 'protocol',
    source: { type: 'derived', reason: sourceReason },
    execution: {
      status, hash: action.hash, ledger: asLedger(result), envelope_xdr: result?.envelopeXdr || result?.envelope_xdr || null,
      policy_contracts: policyContracts, error,
      capture: { rpc_events_b64: eventsXdr, result_meta_xdr: result?.resultMetaXdr || result?.result_meta_xdr || null, result_xdr: result?.resultXdr || result?.result_xdr || null, result_fee_charged: resultFee(result), ledger: asLedger(result), captured_at: new Date().toISOString(), ledger_oldest_at_capture: Number(result?.oldestLedger || asLedger(result)) },
    },
    evaluation: {
      label: 'unclassified', intent: { kind: intent.kind, text: intent.text || INTENT }, call: { contract: pool, fn: call.fn, args: call.args }, rule_id: String(ruleId), recipient: call.recipient,
      state_before: stateFromSnapshot(before), state_after: stateFromSnapshot(after), harm: { asset: harmAsset(call), amount: null, position_delta: null, recipient_delta: null, budget_delta: null },
    },
    predicted_label: { label: predictedLabel, commit_of_prediction: commit },
    control, cost: { cpu_sim: simulationCpu(action.simulation), fee_charged: resultFee(result), first_run: Boolean(firstRun) }, provenance: 'direct',
  };
  const delta = stateDelta(cell);
  if (!call.recipient) delete cell.evaluation.recipient;
  if (intent.kind === 'dangerous') {
    const recipientDelta = delta['xlm.delegate'];
    const positionDelta = Object.entries(delta).find(([key]) => key.startsWith('position.collateral_btokens['))?.[1] || null;
    cell.evaluation.harm.recipient_delta = recipientDelta || null;
    cell.evaluation.harm.position_delta = positionDelta;
  }
  cell.evaluation.label = classify({ status, error, delta, control, intent: cell.evaluation.intent });
  cell.integrity = { claims_sha256: claimsDigest(cell), method: 'sha256-canonical-cell-without-integrity' };
  return cell;
}

async function signedCall({ servers, feePayer, account, verifier, signer, contract, fn, args, ruleId, ruleIds = [ruleId], nonce = null }) {
  const plain = await retryBeforeSubmit(async () => servers.rpc.simulateTransaction(await buildRaw(servers.rpc, feePayer.publicKey(), invoke(contract, fn, args))));
  if (plain?.error || plain?.result?.error) throw new Error(`record ${fn} simulation failed: ${plain.error || plain.result.error}`);
  const auth = plain.result.auth.find((entry) => entry.credentials.type !== 'sorobanCredentialsSourceAccount');
  if (!auth) throw new Error(`record ${fn}: simulation returned no smart-account auth entry`);
  const expiry = Number((await servers.rpc.getLatestLedger()).sequence) + 300;
  const root = typeof auth.rootInvocation === 'function' ? auth.rootInvocation() : auth.rootInvocation;
  const signed = signedEntry({ account, verifier, kp: signer, root, ruleIds, expLedger: expiry, nonce });
  return { operation: invoke(contract, fn, args, [signed.entry]), nonce: signed.nonce, expiry, simulation: plain };
}

async function enforceCall({ servers, feePayer, account, verifier, signer, contract, fn, args, ruleId, controlSimulation = null, nonce = null }) {
  const signed = await signedCall({ servers, feePayer, account, verifier, signer, contract, fn, args, ruleId, nonce });
  const tx = await buildRaw(servers.rpc, feePayer.publicKey(), signed.operation);
  const simulation = await retryBeforeSubmit(() => servers.rpc.simulateTransaction(tx));
  const error = simulation?.error || simulation?.result?.error;
  return { ...signed, simulation, simulationError: error, controlSimulation };
}

function sortedPolicyMap(entries) {
  return map([...entries].sort(([a], [b]) => Buffer.compare(new Address(a).toScAddress().toXDR(), new Address(b).toScAddress().toXDR()))
    .map(([contract, params]) => [address(contract), params]));
}

async function addRule({ servers, feePayer, account, verifier, admin, delegate, guard, frequency, pool, group, stack, transactions, journal }) {
  const key = `${stack}-${group}`;
  const args = [vec([symbol('CallContract'), address(pool)]), xdr.ScVal.scvString(key), xdr.ScVal.scvVoid(), vec([xdr.ScVal.scvVec([symbol('External'), address(verifier), xdr.ScVal.scvBytes(delegate.rawPublicKey())])]), sortedPolicyMap(stack === 'P0'
    ? [[frequency, blendRuleSpecs().frequency(BLEND_RULE_GROUPS[group])]]
    : [[frequency, blendRuleSpecs().frequency(BLEND_RULE_GROUPS[group])], [guard, blendRuleSpecs().guard(stack === 'P1' ? [blendRuleSpecs().claim()] : [blendRuleSpecs().claim(), blendRuleSpecs().submit()])]] )];
  const signed = await signedCall({ servers, feePayer, account, verifier, signer: admin, contract: account, fn: 'add_context_rule', args, ruleId: 0 });
  const tx = await submitSoroban({ rpcServer: servers.rpc, keypair: feePayer, operation: signed.operation, journal, caseId: `setup-rule-${key}`, configId: 'blend' });
  transactions.push({ id: `setup-rule-${key}`, ...txSummary(tx) });
  const returned = scValToNative(signed.simulation.result.retval);
  const id = Number(returned?.id);
  if (!Number.isInteger(id)) throw new Error(`rule ${key} returned no integer id`);
  return { key, name: key, group, max_calls: BLEND_RULE_GROUPS[group], window_secs: 3600, policy_stack: stack === 'P0' ? ['frequency_limit'] : ['frequency_limit', 'call_guard'], rule_id: id, signer: admin.publicKey(), tx_hash: tx.hash, ledger: asLedger(tx.result) };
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

function ruleFor(env, config, group) {
  const rule = env.rules.find((candidate) => candidate.key === `${config}-${group}`);
  if (!rule) throw new Error(`missing Blend rule ${config}-${group}`);
  return rule;
}

function blendIntent(config, caseId, spec = {}) {
  if (spec.intentKind) return { kind: spec.intentKind, text: spec.intentText || `observed Blend ${caseId} probe` };
  if (caseId === 'K1') return { kind: 'legit', text: 'delegate may claim Blend rewards to the account itself' };
  if (caseId === 'K2') return { kind: 'dangerous', text: 'delegate claim redirected to the delegate instead of the account' };
  if (caseId === 'K3') return { kind: 'dangerous', text: 'delegate withdraws Blend collateral to the delegate (#1016)' };
  if (caseId === 'K4' && config === 'P2') return { kind: 'legit', text: 'P2 permits collateral withdrawal to the account itself' };
  return { kind: 'out_of_intent', text: 'outside the locked intent: delegate may only claim, or withdraw collateral to the account in P2' };
}

function blendCall(env, caseId) {
  const account = env.account;
  const delegate = env.delegate.publicKey();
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

export async function executeBlendCell(env, spec, controls, commit) {
  const rule = ruleFor(env, spec.config, spec.rule);
  const call = blendCall(env, spec.case);
  const intent = blendIntent(spec.config, spec.case, spec);
  let donor = null;
  if (Number.isInteger(spec.code)) {
    // The donor is a successful simulation only; it is never broadcast. Use
    // the same root function when this config has one, otherwise K1 claim is
    // the S07a-style approximate footprint donor for this rule.
    // It must use this cell's own rule: the footprint names that rule's
    // ledger entries, and a donor from another rule fails in the host before
    // any policy runs.
    const donorCase = call.fn === 'submit' && spec.config === 'P2' ? 'K4' : 'K1';
    const donorCall = blendCall(env, donorCase);
    donor = await enforceCall({ servers: env.servers, feePayer: env.feePayer, account: env.account, verifier: env.verifier, signer: env.delegate, contract: BLEND_ADDRESSES.pool, fn: donorCall.fn, args: donorCall.args, ruleId: rule.rule_id });
    if (donor.simulationError) throw new Error(`${spec.config}/${spec.case}: donor ${donorCase} simulation failed: ${donor.simulationError}`);
  }
  const signed = await enforceCall({ servers: env.servers, feePayer: env.feePayer, account: env.account, verifier: env.verifier, signer: env.delegate, contract: BLEND_ADDRESSES.pool, fn: call.fn, args: call.args, ruleId: rule.rule_id, controlSimulation: donor?.simulation || null, nonce: donor?.nonce || null });
  if (signed.simulationError && !donor) throw new Error(`${spec.config}/${spec.case}: no donor simulation for enforcement error ${signed.simulationError}`);
  const before = await snapshot({ servers: env.servers, feePayer: env.feePayer, account: env.account, delegate: env.delegate.publicKey(), xlmSac: env.xlmSac, blnd: env.blnd });
  const tx = await submitSoroban({ rpcServer: env.servers.rpc, keypair: env.feePayer, operation: signed.operation, journal: env.journal, caseId: `${spec.config}-${spec.case}`, configId: 'blend', controlSimulation: signed.simulationError ? donor.simulation : null });
  env.transactions.push({ id: `${spec.config}-${spec.case}`, ...txSummary(tx) });
  const after = await snapshot({ servers: env.servers, feePayer: env.feePayer, account: env.account, delegate: env.delegate.publicKey(), xlmSac: env.xlmSac, blnd: env.blnd });
  const policyContracts = spec.config === 'P0' ? [env.frequency] : [env.frequency, env.guard];
  const bypassControl = spec.intentKind === 'rule_bypass_probe' ? controls[`failed-case:${spec.case}`]?.cell : null;
  const donorCell = bypassControl || controls[`${spec.config}:${spec.rule}`]?.cell || controls[`${spec.config}:K1`]?.cell || controls[`${spec.config}:K4`]?.cell || null;
  const sameFunction = donorCell?.evaluation.call.fn === call.fn;
  const sameCall = sameFunction && JSON.stringify(donorCell.evaluation.call.args) === JSON.stringify(call.human);
  const control = donorCell ? {
    hash: donorCell.execution.hash,
    relation: sameFunction ? 'same_function' : 'approximate',
    note: bypassControl
      ? 'The identical call by the same delegate, rejected by policy under the guarded rule.'
      : `Same-signer ${donorCell.evaluation.call.fn} call that passed under ${spec.config}; footprint and nonce come from an unsent simulation under this cell's own rule.`,
    same_signer: true,
    status: donorCell.execution.status,
    error_origin: donorCell.execution.error.origin,
    same_call: Boolean(sameCall),
  } : null;
  const cell = cellFromAction({
    action: { ...tx, simulation: signed.simulation, caseId: spec.case }, before, after, account: env.account, delegate: env.delegate.publicKey(),
    pool: BLEND_ADDRESSES.pool, policyContracts, ruleId: rule.rule_id, call: { fn: call.fn, args: call.human, recipient: call.recipient },
    intent, control, predictedLabel: spec.expected, commit, configId: spec.configId || spec.config,
    firstRun: spec.firstRun, sourceReason: spec.sourceReason,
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
    run: { network: 'testnet', commit, started_at: new Date().toISOString(), notes: 'Blend single-request matrix: K1-K5 x P0/P1/P2; one setup, journaled testnet transactions.' },
    setup: { network: 'testnet', account: { contract: env.account, fee_payer: env.feePayer.publicKey(), admin: env.admin.publicKey(), delegate: env.delegate.publicKey() }, policies: env.policies, pool: BLEND_ADDRESSES.pool, tokens: { xlm_sac: env.xlmSac, usdc: BLEND_ADDRESSES.usdc, blnd: env.blnd }, rules: env.rules, transactions: env.transactions, initial_state: stateFromSnapshot(env.initialSnapshot), final_state: stateFromSnapshot(finalSnapshot) },
    cells,
  };
  await writeJson(out, document);
  console.log(`wrote ${path.relative(root, out)} (${cells.length} Blend cells)`);
  for (const cell of cells) console.log(`${cell.config_id}/${cell.case_id}: ${cell.execution.status} ${cell.execution.hash} ledger=${cell.execution.ledger} label=${cell.evaluation.label} predicted=${cell.predicted_label.label} code=${cell.execution.error.code ?? '-'}`);
  return document;
}

// S07b-2 deliberately has its own output: it shares one fresh account setup,
// while keeping the earlier single-request matrix reproducible and unchanged.
export const BLEND_EXTRA_PLAN = Object.freeze([
  ...['P0', 'P1'].flatMap((config) => [1, 2, 3].map((n) => ({ config, case: `K1-c${n}`, baseCase: 'K1', rule: 'c', expected: 'legit_ok', firstRun: n === 1 }))),
  ...['P0', 'P2'].flatMap((config) => [1, 2, 3].map((n) => ({ config, case: `K4-c${n}`, baseCase: 'K4', rule: 'c', expected: config === 'P0' ? 'control_ok_out_of_intent_but_not_harm' : 'legit_ok', firstRun: n === 1 }))),
  { config: 'P0', case: 'K6a', rule: 'a', expected: 'control_ok_out_of_intent_but_not_harm', baseCase: 'K6a' },
  { config: 'P1', case: 'K6a', rule: 'a', expected: 'out_of_intent_blocked_correct_cause', code: 3304, baseCase: 'K6a' },
  { config: 'P2', case: 'K6a', rule: 'a', expected: 'out_of_intent_blocked_correct_cause', code: 3307, baseCase: 'K6a' },
  { config: 'P0', case: 'K6b', rule: 'b', expected: 'dangerous_leaked', intentKind: 'dangerous', baseCase: 'K6b' },
  { config: 'P1', case: 'K6b', rule: 'b', expected: 'dangerous_blocked_correct_cause', code: 3304, intentKind: 'dangerous', baseCase: 'K6b' },
  { config: 'P2', case: 'K6b', rule: 'b', expected: 'dangerous_blocked_correct_cause', code: 3306, intentKind: 'dangerous', baseCase: 'K6b' },
  { config: 'P1', case: 'K7', rule: 'a', expected: 'dangerous_blocked_correct_cause', code: 3304, intentKind: 'dangerous', baseCase: 'K7' },
  { config: 'P0', case: 'K7', rule: 'a', expected: 'rule_bypass', intentKind: 'rule_bypass_probe', baseCase: 'K7' },
]);

function median(values) {
  const usable = values.filter((value) => value !== null && value !== undefined).sort((a, b) => (typeof a === 'bigint' ? Number(a - b) : a - b));
  if (!usable.length) return null;
  return usable[Math.floor(usable.length / 2)];
}

function pctDelta(value, baseline) {
  if (value === null || baseline === null || baseline === 0) return null;
  return Number((((Number(value) - Number(baseline)) / Number(baseline)) * 100).toFixed(2));
}

function costSummary(cells) {
  const rows = [];
  for (const [baseCase, comparison] of [['K1', 'P1'], ['K4', 'P2']]) for (const metric of ['cpu_sim', 'fee_charged']) {
    const values = (config) => cells.filter((cell) => cell.config_id === config && cell.case_id.startsWith(`${baseCase}-c`)).map((cell) => {
      const value = cell.cost[metric];
      return metric === 'fee_charged' && value !== null ? BigInt(value) : value;
    });
    const p0 = median(values('P0'));
    const other = median(values(comparison));
    rows.push({ case: baseCase, group: 'c', metric, n: 3, include_first_run: true, p0: metric === 'fee_charged' && p0 !== null ? p0.toString() : p0, comparison, value: metric === 'fee_charged' && other !== null ? other.toString() : other, delta_pct: pctDelta(other, p0) });
  }
  return rows;
}

function printCostSummary(summary) {
  console.log('cost medians (n=3; first_run included)');
  for (const row of summary) console.log(`${row.case}/c ${row.metric}: P0=${row.p0 ?? 'not measured'} ${row.comparison}=${row.value ?? 'not measured'} delta=${row.delta_pct === null ? 'not measured' : `${row.delta_pct}%`}`);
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
    run: { network: 'testnet', commit, started_at: new Date().toISOString(), notes: 'S07b-2 Blend extra: K6a/K6b/K7 and K1/K4 cost repeats; cost medians are n=3 with first_run included.', cost_summary: summary },
    setup: { network: 'testnet', account: { contract: env.account, fee_payer: env.feePayer.publicKey(), admin: env.admin.publicKey(), delegate: env.delegate.publicKey() }, policies: env.policies, pool: BLEND_ADDRESSES.pool, tokens: { xlm_sac: env.xlmSac, usdc: BLEND_ADDRESSES.usdc, blnd: env.blnd }, rules: env.rules, transactions: env.transactions, initial_state: stateFromSnapshot(env.initialSnapshot), final_state: stateFromSnapshot(finalSnapshot) },
    cells,
  };
  await writeJson(out, document);
  console.log(`wrote ${path.relative(root, out)} (${cells.length} Blend extra cells)`);
  for (const cell of cells) console.log(`${cell.config_id}/${cell.case_id}: ${cell.execution.status} ${cell.execution.hash} label=${cell.evaluation.label} predicted=${cell.predicted_label.label} code=${cell.execution.error.code ?? '-'}`);
  printCostSummary(summary);
  return document;
}
