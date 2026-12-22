import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  Address, Asset, Keypair, Operation, StrKey, TransactionBuilder, hash, nativeToScVal, rpc, scValToNative, xdr,
} from '@stellar/stellar-sdk';
import { claimsDigest, decodeDiagnosticEvent, numericEventsCode, writeJson } from '../../verify/lib/core.mjs';
import { classify, stateDelta } from '../../verify/lib/classify.mjs';
import { TESTNET, RPC_URL, buildRaw, friendbot, makeServers, signedEntry, submitSoroban } from './stellar.mjs';
import { retryBeforeSubmit } from './journal.mjs';
import { verifyManifest } from './manifest.mjs';

export const BLEND_ADDRESSES = Object.freeze({
  pool: 'CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF',
  usdc: 'CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU',
  blnd: 'CB22KRA3YZVCNCQI64JQ5WE7UY2VAV7WFLK6A2JN3HEX56T2EDAFO7QF',
});
export const BLEND_RULE_GROUPS = Object.freeze({ a: 3, b: 3, c: 6 });
export const REQ = Object.freeze({ WithdrawCollateral: 3, Borrow: 4, SupplyCollateral: 2 });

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
  const request = map([[symbol('address'), address(token)], [symbol('amount'), i128(amount)], [symbol('request_type'), u32(REQ.WithdrawCollateral)]]);
  return [address(account), address(account), address(destination), vec([request])];
}

export function humanClaimArgs(account, destination = account) { return [account, [6], destination]; }
export function humanSubmitWithdrawArgs(account, destination, token, amount = XLM) {
  return [account, account, destination, [[{ key: 'address', val: token }, { key: 'amount', val: String(amount) }, { key: 'request_type', val: REQ.WithdrawCollateral }]]];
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

function cellFromAction({ action, before, after, account, delegate, pool, policyContracts, ruleId, call, intent, control }) {
  const result = action.result;
  const eventsXdr = result?.diagnosticEventsXdr || result?.diagnostic_events_xdr || [];
  const events = decodedEvents(result);
  const policyEvent = events.find((event) => policyContracts.includes(event.contract));
  const status = resultStatus(result);
  const error = status === 'FAILED'
    ? { code: numericEventsCode(events), origin: policyEvent ? 'policy' : 'host', contract: policyEvent?.contract || null }
    : { code: null, origin: null, contract: null };
  const cell = {
    case_id: action.caseId, config_id: 'blend', layer: 'protocol',
    source: { type: 'derived', reason: 'S07a Blend TestnetV2 runner' },
    execution: {
      status, hash: action.hash, ledger: asLedger(result), envelope_xdr: result?.envelopeXdr || result?.envelope_xdr || null,
      policy_contracts: policyContracts, error,
      capture: { rpc_events_b64: eventsXdr, result_meta_xdr: result?.resultMetaXdr || result?.result_meta_xdr || null, ledger: asLedger(result), captured_at: new Date().toISOString(), ledger_oldest_at_capture: Number(result?.oldestLedger || asLedger(result)) },
    },
    evaluation: {
      label: 'unclassified', intent: { kind: intent.kind, text: INTENT }, call: { contract: pool, fn: call.fn, args: call.args }, rule_id: String(ruleId), recipient: call.recipient,
      state_before: stateFromSnapshot(before), state_after: stateFromSnapshot(after), harm: intent.kind === 'dangerous'
        ? { asset: 'XLM collateral', amount: null, position_delta: null, recipient_delta: null, budget_delta: null }
        : { asset: 'BLND rewards', amount: null, position_delta: null, recipient_delta: null, budget_delta: null },
    },
    predicted_label: { label: 'unclassified', commit_of_prediction: process.env.POLICYCI_PREDICTION_COMMIT || '0000000' },
    control, cost: { cpu_sim: null, fee_charged: null, first_run: false }, provenance: 'direct',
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
  cell.predicted_label.label = cell.evaluation.label;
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

export async function setupBlend({ root, journal, out }) {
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
  const p0 = rules.find((rule) => rule.key === 'P0-a');
  const p1 = rules.find((rule) => rule.key === 'P1-a');
  if (!p0 || !p1) throw new Error('Blend setup did not create P0-a/P1-a rules');
  const cells = [];
  const claim = await enforceCall({ servers, feePayer, account: account.contract, verifier: verifier.contract, signer: delegate, contract: BLEND_ADDRESSES.pool, fn: 'claim', args: claimArgs(account.contract), ruleId: p1.rule_id });
  const claimBefore = await snapshot({ servers, feePayer, account: account.contract, delegate: delegate.publicKey(), xlmSac, blnd });
  const claimTx = await submitSoroban({ rpcServer: servers.rpc, keypair: feePayer, operation: claim.operation, journal, caseId: 'blend-P1-claim-account', configId: 'blend', controlSimulation: claim.simulationError ? claim.controlSimulation : null });
  transactions.push({ id: 'blend-P1-claim-account', ...txSummary(claimTx) });
  const claimAfter = await snapshot({ servers, feePayer, account: account.contract, delegate: delegate.publicKey(), xlmSac, blnd });
  cells.push(cellFromAction({ action: { ...claimTx, caseId: 'blend-P1-claim-account' }, before: claimBefore, after: claimAfter, account: account.contract, delegate: delegate.publicKey(), pool: BLEND_ADDRESSES.pool, policyContracts: [frequency.contract, guard.contract], ruleId: p1.rule_id, call: { fn: 'claim', args: humanClaimArgs(account.contract), recipient: account.contract }, intent: { kind: 'legit_no_measured_harm' }, control: null }));
  const withdrawArgs = submitWithdrawArgs(account.contract, delegate.publicKey(), xlmSac, XLM);
  const p0Signed = await enforceCall({ servers, feePayer, account: account.contract, verifier: verifier.contract, signer: delegate, contract: BLEND_ADDRESSES.pool, fn: 'submit', args: withdrawArgs, ruleId: p0.rule_id });
  const p0Before = await snapshot({ servers, feePayer, account: account.contract, delegate: delegate.publicKey(), xlmSac, blnd });
  const p0Tx = await submitSoroban({ rpcServer: servers.rpc, keypair: feePayer, operation: p0Signed.operation, journal, caseId: 'blend-P0-withdraw-delegate', configId: 'blend' });
  transactions.push({ id: 'blend-P0-withdraw-delegate', ...txSummary(p0Tx) });
  const p0After = await snapshot({ servers, feePayer, account: account.contract, delegate: delegate.publicKey(), xlmSac, blnd });
  cells.push(cellFromAction({ action: { ...p0Tx, caseId: 'blend-P0-withdraw-delegate' }, before: p0Before, after: p0After, account: account.contract, delegate: delegate.publicKey(), pool: BLEND_ADDRESSES.pool, policyContracts: [frequency.contract], ruleId: p0.rule_id, call: { fn: 'submit', args: humanSubmitWithdrawArgs(account.contract, delegate.publicKey(), xlmSac), recipient: delegate.publicKey() }, intent: { kind: 'dangerous' }, control: null }));
  const p1Donor = await enforceCall({ servers, feePayer, account: account.contract, verifier: verifier.contract, signer: delegate, contract: BLEND_ADDRESSES.pool, fn: 'claim', args: claimArgs(account.contract), ruleId: p1.rule_id });
  if (p1Donor.simulationError) throw new Error(`Blend P1 donor simulation failed: ${p1Donor.simulationError}`);
  const p1Signed = await enforceCall({ servers, feePayer, account: account.contract, verifier: verifier.contract, signer: delegate, contract: BLEND_ADDRESSES.pool, fn: 'submit', args: withdrawArgs, ruleId: p1.rule_id, controlSimulation: p1Donor.simulation, nonce: p1Donor.nonce });
  if (!p1Signed.simulationError) throw new Error('Blend P1 withdraw unexpectedly passed enforcement simulation');
  const p1Before = await snapshot({ servers, feePayer, account: account.contract, delegate: delegate.publicKey(), xlmSac, blnd });
  const p1Tx = await submitSoroban({ rpcServer: servers.rpc, keypair: feePayer, operation: p1Signed.operation, journal, caseId: 'blend-P1-withdraw-delegate', configId: 'blend', controlSimulation: p1Donor.simulation });
  transactions.push({ id: 'blend-P1-withdraw-delegate', ...txSummary(p1Tx) });
  const p1After = await snapshot({ servers, feePayer, account: account.contract, delegate: delegate.publicKey(), xlmSac, blnd });
  const p1Cell = cellFromAction({ action: { ...p1Tx, caseId: 'blend-P1-withdraw-delegate' }, before: p1Before, after: p1After, account: account.contract, delegate: delegate.publicKey(), pool: BLEND_ADDRESSES.pool, policyContracts: [frequency.contract, guard.contract], ruleId: p1.rule_id, call: { fn: 'submit', args: humanSubmitWithdrawArgs(account.contract, delegate.publicKey(), xlmSac), recipient: delegate.publicKey() }, intent: { kind: 'dangerous' }, control: { hash: p0Tx.hash, relation: 'approximate', note: 'P0 successful control uses the same pool submit root, delegate signer and withdrawal amount. The P1 footprint/nonce donor is a non-broadcast SUCCESS simulation of P1 claim->account, as in the spike; its root function differs because P1 withdraw is intentionally rejected by call_guard.', same_signer: true } });
  cells.push(p1Cell);
  if (p1Cell.execution.status !== 'FAILED' || p1Cell.execution.error.code !== 3304) throw new Error(`Blend P1 withdraw did not produce FAILED call_guard 3304: ${JSON.stringify(p1Cell.execution.error)}`);
  const finalSnapshot = await snapshot({ servers, feePayer, account: account.contract, delegate: delegate.publicKey(), xlmSac, blnd });
  const document = {
    schema_version: 'results.v1',
    run: { network: 'testnet', commit: process.env.POLICYCI_PREDICTION_COMMIT || '0000000', started_at: new Date().toISOString(), notes: 'S07a Blend setup plus one P1 claim and P0/P1 withdrawal comparison; S07b cases are not run.' },
    setup: { network: 'testnet', account: { contract: account.contract, fee_payer: feePayer.publicKey(), admin: admin.publicKey(), delegate: delegate.publicKey() }, policies, pool: BLEND_ADDRESSES.pool, tokens: { xlm_sac: xlmSac, usdc: BLEND_ADDRESSES.usdc, blnd }, rules, transactions, initial_state: stateFromSnapshot(initialSnapshot), final_state: stateFromSnapshot(finalSnapshot) },
    cells,
  };
  await writeJson(out, document);
  console.log(`wrote ${path.relative(root, out)} (${cells.length} Blend cells)`);
  for (const cell of cells) console.log(`${cell.case_id}: ${cell.execution.status} ${cell.execution.hash} ledger=${cell.execution.ledger} label=${cell.evaluation.label} code=${cell.execution.error.code ?? '-'}`);
  return document;
}
