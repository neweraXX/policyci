import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  Account, Address, Asset, Keypair, Networks, Operation, StrKey, TransactionBuilder,
  hash, nativeToScVal, scValToNative, rpc, xdr,
} from '@stellar/stellar-sdk';
import { journalBeforeBroadcast, journalState, resolveAfterSubmit, retryBeforeSubmit, JOURNAL_STATES } from './journal.mjs';
import { deploymentPlan, loadConfig } from './config.mjs';

export const TESTNET = Networks.TESTNET;
export const HORIZON_URL = process.env.HORIZON_URL || 'https://horizon-testnet.stellar.org';
export const RPC_URL = process.env.SOROBAN_RPC_URL || 'https://soroban-testnet.stellar.org';
const BASE_FEE = '1000000';
function operationsOf(transaction) { return typeof transaction.operations === 'function' ? transaction.operations() : transaction.operations; }
async function rawRpc(url, method, params) {
  const response = await fetch(url, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  if (!response.ok) throw new Error(`rpc http ${response.status}`);
  const payload = await response.json();
  if (payload.error) throw new Error(`rpc error ${payload.error.message || payload.error.code}`);
  return payload.result;
}

function symbol(value) { return xdr.ScVal.scvSymbol(value); }
function address(value) { return nativeToScVal(value, { type: 'address' }); }
function bytes(value) { return nativeToScVal(value, { type: 'bytes' }); }
function map(entries) {
  return xdr.ScVal.scvMap(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => new xdr.ScMapEntry({ key: symbol(key), val: value })));
}
function tuple(name, values) { return xdr.ScVal.scvVec([symbol(name), ...values]); }
function extSigner(verifier, rawPublicKey) { return xdr.ScVal.scvVec([symbol('External'), address(verifier), xdr.ScVal.scvBytes(rawPublicKey)]); }
function contextTypeCallContract(contract) { return tuple('CallContract', [address(contract)]); }
function returnValueBytes(value) {
  if (typeof value === 'string') {
    try { return Buffer.from(xdr.ScVal.fromXDR(value, 'base64').bytes()); } catch { return Buffer.from(value, 'base64'); }
  }
  if (value?.bytes) return Buffer.from(value.bytes(), 'hex');
  return null;
}
function transactionReturnValue(result) {
  if (result?.returnValue) return result.returnValue;
  if (!result?.resultMetaXdr) return null;
  try {
    const meta = xdr.TransactionMeta.fromXDR(result.resultMetaXdr, 'base64');
    return meta.switch().name === 'v3' ? meta.v3().sorobanMeta()?.returnValue() : null;
  } catch { return null; }
}

function scMap(entries) {
  return xdr.ScVal.scvMap(entries.map(([key, value]) => new xdr.ScMapEntry({ key, val: value })));
}

// `oldDigest`: OpenZeppelin accounts before v0.8.0 sign the payload followed by the rule ids.
export function signedEntry({ account, verifier, verifiers = [], kp, kps = null, root, ruleIds, expLedger, nonce, oldDigest = false }) {
  const signers = kps || (kp ? [kp] : []);
  if (!signers.length) throw new Error('signedEntry requires at least one signer');
  const entryNonce = nonce ?? xdr.Int64.fromString(BigInt(`0x${crypto.randomBytes(7).toString('hex')}`).toString());
  const payload = hash(xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(new xdr.HashIdPreimageSorobanAuthorization({
    networkId: hash(Buffer.from(TESTNET)),
    nonce: entryNonce,
    signatureExpirationLedger: expLedger,
    invocation: root,
  })).toXDR());
  const ruleValues = ruleIds.map((id) => nativeToScVal(id, { type: 'u32' }));
  const preimage = scMap([
    [symbol('account'), address(account)],
    [symbol('context_rule_ids'), xdr.ScVal.scvVec(ruleValues)],
    [symbol('signature_payload'), xdr.ScVal.scvBytes(payload)],
  ]);
  const digest = hash(oldDigest ? Buffer.concat([payload, xdr.ScVal.scvVec(ruleValues).toXDR()]) : preimage.toXDR());
  const signatures = signers.map((signer, index) => [extSigner(verifiers[index] ?? verifier, signer.rawPublicKey()), xdr.ScVal.scvBytes(signer.sign(digest))])
    .sort(([left], [right]) => Buffer.compare(left.toXDR(), right.toXDR()));
  const authPayload = scMap([
    [symbol('context_rule_ids'), xdr.ScVal.scvVec(ruleValues)],
    [symbol('signers'), scMap(signatures)],
  ]);
  return {
    nonce: entryNonce,
    entry: new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({
        address: new Address(account).toScAddress(),
        nonce: entryNonce,
        signatureExpirationLedger: expLedger,
        signature: authPayload,
      })),
      rootInvocation: root,
    }),
  };
}

function accountCtorArgs({ verifier, admin, agent, token, noop, policy, limit, periodLedgers }) {
  return [extSigner(verifier, admin.rawPublicKey()), extSigner(verifier, agent.rawPublicKey()), address(token), address(noop), address(policy), nativeToScVal(limit, { type: 'i128' }), nativeToScVal(periodLedgers, { type: 'u32' })];
}

function matrixAccountCtorArgs({ verifier, admin, agent, token, noop, policy, guard, allowed, limit, periodLedgers, mode }) {
  return [extSigner(verifier, admin.rawPublicKey()), extSigner(verifier, agent.rawPublicKey()), address(token), address(noop), address(policy), address(guard), address(allowed), nativeToScVal(limit, { type: 'i128' }), nativeToScVal(periodLedgers, { type: 'u32' }), nativeToScVal(mode, { type: 'u32' })];
}

async function friendbot(publicKey) {
  const response = await fetch(`https://friendbot-testnet.stellar.org/?addr=${encodeURIComponent(publicKey)}`);
  if (!response.ok) { const error = new Error(`friendbot ${response.status}`); error.status = response.status; throw error; }
}

export function makeServers({ rpcUrl = RPC_URL, horizonUrl = HORIZON_URL } = {}) {
  return { rpc: new rpc.Server(rpcUrl), horizon: new (horizonClient())(horizonUrl) };
}

function horizonClient() {
  return class HorizonServer {
    constructor(server) { this.server = server; }
    async loadAccount(publicKey) { return fetch(`${this.server}/accounts/${publicKey}`).then(async (response) => { if (!response.ok) throw new Error(`horizon account ${response.status}`); return response.json(); }); }
    async getTransaction(hash) { const response = await fetch(`${this.server}/transactions/${hash}`); if (!response.ok) throw new Error(`horizon transaction ${response.status}`); return response.json(); }
  };
}

export async function waitRpc(rpcServer, hash, expiresLedger) {
  const resolved = await resolveAfterSubmit({ rpc: rpcServer, pending: { hash, expires_ledger: expiresLedger } });
  if (resolved.state !== JOURNAL_STATES.CONFIRMED) throw Object.assign(new Error('transaction became UNKNOWN after submit'), { code: 'UNKNOWN', result: resolved.result });
  return resolved.result;
}

async function getSourceAccount(rpcServer, publicKey) {
  const account = await rpcServer.getAccount(publicKey);
  return new Account(publicKey, String(account.sequence));
}

function buildRaw(rpcServer, publicKey, operation) {
  return getSourceAccount(rpcServer, publicKey).then((account) => new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: TESTNET }).addOperation(operation).setTimeout(0).build());
}

async function submitSoroban({ rpcServer, keypair, operation, journal, caseId, configId, expiresLedger, controlSimulation = null }) {
  const raw = await buildRaw(rpcServer, keypair.publicKey(), operation);
  let simulation;
  try { simulation = await retryBeforeSubmit(() => rpcServer.simulateTransaction(raw)); }
  catch (error) { throw Object.assign(error, { phase: 'pre-submit' }); }
  const simulationError = simulation?.error || simulation?.result?.error;
  if (simulationError && !controlSimulation) {
    const diagnostic = (simulation.events || []).map((event) => {
      try { return { topics: event.event().body().v0().topics().map((topic) => topic.toXDR('base64')), data: event.event().body().v0().data().toXDR('base64') }; } catch { return null; }
    }).filter(Boolean);
    throw Object.assign(new Error(`simulation failed: ${simulationError}; diagnostic=${JSON.stringify(diagnostic)}`), { phase: 'pre-submit', simulation });
  }
  const resourceSimulation = simulationError ? controlSimulation : simulation;
  let prepared;
  try { prepared = rpc.assembleTransaction(raw, resourceSimulation); }
  catch (error) { throw Object.assign(error, { phase: 'pre-submit', simulation }); }
  const tx = prepared.build();
  tx.sign(keypair);
  const hash = tx.hash().toString('hex');
  const firstOperation = operationsOf(tx)[0];
  const authEntry = firstOperation?.type === 'invokeHostFunction' ? firstOperation.auth?.[0] : null;
  const nonce = authEntry?.credentials().address()?.nonce()?.toString() ? Number(authEntry.credentials().address().nonce().toString()) : Number(tx.sequence);
  const expiry = expiresLedger || Number(authEntry?.credentials().address()?.signatureExpirationLedger?.() || 0) || (Number((await rpcServer.getLatestLedger()).sequence) + 100);
  const pending = await journalBeforeBroadcast({ file: journal, hash, nonce, expiresLedger: expiry, caseId, configId });
  let sent;
  try { sent = await rpcServer.sendTransaction(tx); }
  catch (error) {
    const resolved = await resolveAfterSubmit({ rpc: rpcServer, pending });
    if (resolved.state === JOURNAL_STATES.UNKNOWN) { await journalState({ file: journal, pending, state: JOURNAL_STATES.UNKNOWN, result: resolved.result }); throw Object.assign(error, { phase: 'post-submit-unknown', hash }); }
    sent = { hash, status: 'PENDING', recovered: true };
  }
  await journalState({ file: journal, pending, state: JOURNAL_STATES.SUBMITTED, result: { status: sent.status || 'PENDING' } });
  const result = await resolveAfterSubmit({ rpc: rpcServer, pending });
  await journalState({ file: journal, pending, state: result.state, result: result.result });
  if (result.state !== JOURNAL_STATES.CONFIRMED) throw Object.assign(new Error('transaction became UNKNOWN after submit'), { phase: 'post-submit-unknown', hash, result: result.result });
  return { result: result.result, simulation, tx, hash, nonce, expiresLedger: expiry };
}

export async function runTestnet({ journal, cases = ['K1', 'K2', 'K3', 'K4'], configId = 'A', rpcUrl = RPC_URL, horizonUrl = HORIZON_URL, root }) {
  const config = await loadConfig(root, configId);
  const plan = deploymentPlan(configId);
  const mode = plan.mode;
  const main = configId !== 'A';
  const servers = { rpc: new rpc.Server(rpcUrl), horizon: new (horizonClient())(horizonUrl) };
  // SDK 13.3.0's XDR parser rejects a protocol-v30 getTransaction response.
  // Keep the raw RPC capture so resultMetaXdr/diagnosticEventsXdr are not lost.
  servers.rpc.getTransaction = (hash) => rawRpc(rpcUrl, 'getTransaction', { hash });
  const signer = Keypair.random();
  const adminKp = Keypair.random();
  const agentKp = Keypair.random();
  const recipient = Keypair.random().publicKey();
  const attacker = Keypair.random().publicKey();
  await retryBeforeSubmit(() => friendbot(signer.publicKey()), { onRetry: () => {} });
  await retryBeforeSubmit(() => friendbot(recipient), { onRetry: () => {} });
  await retryBeforeSubmit(() => friendbot(attacker), { onRetry: () => {} });
  const manifest = await (await import('./manifest.mjs')).verifyManifest(root);
  const wasm = {};
  const artifact = (relative) => path.join(root, 'contracts/prebuilt', relative);
  for (const [name, relative] of Object.entries({ account: plan.account, noop: plan.noop, verifier: plan.verifier, spending: plan.spending, guard: plan.guard })) if (relative) wasm[name] = await fs.readFile(artifact(relative));
  const policyWasm = wasm.spending;
  const accountWasm = wasm.account;
  const noopWasm = wasm.noop;
  const verifierWasm = wasm.verifier;
  const guardWasm = wasm.guard;
  const uploads = {};
  const uploadList = [['verifier', verifierWasm], ['noop', noopWasm], ['account', accountWasm]];
  if (plan.spending) uploadList.push(['policy', policyWasm]);
  if (plan.guard) uploadList.push(['guard', guardWasm]);
  for (const [name, bytesValue] of uploadList) {
    const uploaded = await submitSoroban({ rpcServer: servers.rpc, keypair: signer, operation: Operation.uploadContractWasm({ wasm: bytesValue }), journal, caseId: `setup-upload-${name}`, configId });
    const simulatedReturn = uploaded.simulation?.result?.retval || uploaded.simulation?.results?.[0]?.xdr || uploaded.simulation?.results?.[0]?.returnValue;
    uploads[name] = returnValueBytes(simulatedReturn) || returnValueBytes(transactionReturnValue(uploaded.result));
  }
  if (!uploads.account || !uploads.noop || !uploads.verifier) throw new Error('upload response did not return required wasm hashes');
  console.log(`uploaded ${configId} wasm: verifier=${uploads.verifier.toString('hex')} policy=${uploads.policy?.toString('hex') || 'none'} guard=${uploads.guard?.toString('hex') || 'none'} noop=${uploads.noop.toString('hex')} account=${uploads.account.toString('hex')}`);
  const wasmHash = (name) => uploads[name];
  const contractIdFor = (owner, salt) => StrKey.encodeContract(hash(xdr.HashIdPreimage.envelopeTypeContractId(new xdr.HashIdPreimageContractId({
    networkId: hash(Buffer.from(TESTNET)),
    contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(new xdr.ContractIdPreimageFromAddress({ address: new Address(owner).toScAddress(), salt })),
  })).toXDR()));
  const create = async (name, constructorArgs = []) => {
    const salt = crypto.randomBytes(32);
    const addressValue = contractIdFor(signer.publicKey(), salt);
    const operation = constructorArgs.length
      ? Operation.createCustomContract({ source: signer.publicKey(), address: new Address(signer.publicKey()), wasmHash: wasmHash(name), salt, constructorArgs })
      : Operation.invokeHostFunction({ source: signer.publicKey(), func: xdr.HostFunction.hostFunctionTypeCreateContract(new xdr.CreateContractArgs({ executable: xdr.ContractExecutable.contractExecutableWasm(wasmHash(name)), contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(new xdr.ContractIdPreimageFromAddress({ address: new Address(signer.publicKey()).toScAddress(), salt })) })) });
    await submitSoroban({ rpcServer: servers.rpc, keypair: signer, operation, journal, caseId: `setup-create-${name}`, configId });
    return addressValue;
  };
  const verifier = await create('verifier');
  const noop = await create('noop');
  const policy = configId === 'D' ? noop : await create('policy');
  const guard = configId === 'C' ? await create('guard') : noop;
  const nativeSac = Asset.native().contractId(TESTNET);
  const ctor = main
    ? matrixAccountCtorArgs({ verifier, admin: adminKp, agent: agentKp, token: nativeSac, noop, policy, guard, allowed: recipient, limit: '1000000000', periodLedgers: 17280, mode })
    : accountCtorArgs({ verifier, admin: adminKp, agent: agentKp, token: nativeSac, noop, policy, limit: '1000000000', periodLedgers: 17280 });
  const account = await create('account', ctor);
  const pay = (from, to, amount) => Operation.invokeContractFunction({ contract: nativeSac, function: 'transfer', args: [address(from), address(to), nativeToScVal(amount, { type: 'i128' })] });
  await submitSoroban({ rpcServer: servers.rpc, keypair: signer, operation: pay(signer.publicKey(), account, '20000000000'), journal, caseId: 'setup-fund-account', configId });
  const simulationNative = (simulation) => {
    const value = simulation?.result?.retval || simulation?.results?.[0]?.xdr || simulation?.results?.[0]?.returnValue;
    if (!value) return null;
    return scValToNative(typeof value === 'string' ? xdr.ScVal.fromXDR(value, 'base64') : value);
  };
  const balance = async (who) => {
    if (who.startsWith('G')) {
      const account = await servers.horizon.loadAccount(who);
      const native = account.balances.find((entry) => entry.asset_type === 'native');
      return { ledger: Number(account.last_modified_ledger || 1), amount: String(native?.balance || '0').replace('.', '') };
    }
    if (who.startsWith('C')) {
      const result = await servers.rpc.getSACBalance(who, Asset.native(), TESTNET);
      return { ledger: Number(result.latestLedger), amount: String(result.balanceEntry?.amount ?? '0') };
    }
    const op = Operation.invokeContractFunction({ contract: nativeSac, function: 'balance', args: [address(who)] });
    const tx = await buildRaw(servers.rpc, signer.publicKey(), op);
    const sim = await retryBeforeSubmit(() => servers.rpc.simulateTransaction(tx));
    const value = simulationNative(sim);
    if (value === null) throw new Error(`balance simulation failed: ${sim?.error || 'missing return value'}`);
    return { ledger: Number(sim.latestLedger), amount: String(value) };
  };
  const getLimit = async (ledger) => {
    if (configId === 'D') return { ledger, value: null };
    const op = Operation.invokeContractFunction({ contract: policy, function: 'get_spending_limit_data', args: [nativeToScVal(1, { type: 'u32' }), address(account)] });
    const tx = await buildRaw(servers.rpc, signer.publicKey(), op);
    const sim = await servers.rpc.simulateTransaction(tx);
    return { ledger: Number(sim.latestLedger || ledger), value: simulationNative(sim) };
  };
  const runCell = async (caseId, amount, call, controlSimulation = null) => {
    const beforeAccount = await balance(account);
    const beforeRecipient = await balance(call.to);
    const beforeLimit = await getLimit(beforeAccount.ledger);
    const submitted = await submitSoroban({ rpcServer: servers.rpc, keypair: signer, operation: call.operation, journal, caseId, configId, controlSimulation, expiresLedger: call.expiresLedger });
    const afterAccount = await balance(account);
    const afterRecipient = await balance(call.to);
    const afterLimit = await getLimit(afterAccount.ledger);
    return { ...submitted, beforeAccount, beforeRecipient, beforeLimit, afterAccount, afterRecipient, afterLimit, account, recipient: call.to, nativeSac };
  };
  const output = [];
  if (cases.some((item) => ['K1', 'K2', 'K3', 'K4'].includes(item))) {
    const transferRoot = (to, amount) => new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({
        contractAddress: new Address(nativeSac).toScAddress(), functionName: 'transfer', args: [address(account), address(to), nativeToScVal(amount, { type: 'i128' })],
      })), subInvocations: [],
    });
    const signedTransfer = async (to, amount, nonce = null) => {
      const latest = await servers.rpc.getLatestLedger();
      const expiry = Number(latest.sequence) + 200;
      const root = transferRoot(to, amount);
      const auth = signedEntry({ account, verifier, kp: agentKp, root, ruleIds: [1], expLedger: expiry, nonce });
      return { operation: Operation.invokeContractFunction({ contract: nativeSac, function: 'transfer', args: [address(account), address(to), nativeToScVal(amount, { type: 'i128' })], auth: [auth.entry] }), nonce: auth.nonce, expiresLedger: expiry, to };
    };
    const expiredTransfer = async (to, amount) => {
      const latest = await servers.rpc.getLatestLedger();
      const expiry = Number(latest.sequence) - 1;
      const root = transferRoot(to, amount);
      const auth = signedEntry({ account, verifier, kp: agentKp, root, ruleIds: [1], expLedger: expiry });
      return { operation: Operation.invokeContractFunction({ contract: nativeSac, function: 'transfer', args: [address(account), address(to), nativeToScVal(amount, { type: 'i128' })], auth: [auth.entry] }), nonce: auth.nonce, expiresLedger: expiry, to };
    };
    const k1Call = await signedTransfer(recipient, '100000000');
    const k1BeforeAccount = await balance(account);
    const k1BeforeRecipient = await balance(recipient);
    const k1BeforeLimit = await getLimit(k1BeforeAccount.ledger);
    const k1 = await submitSoroban({ rpcServer: servers.rpc, keypair: signer, operation: k1Call.operation, journal, caseId: 'K1', configId, expiresLedger: k1Call.expiresLedger });
    const k1AfterAccount = await balance(account);
    const k1AfterRecipient = await balance(recipient);
    const k1AfterLimit = await getLimit(k1AfterAccount.ledger);
    const k1Cell = { ...k1, beforeAccount: k1BeforeAccount, beforeRecipient: k1BeforeRecipient, beforeLimit: k1BeforeLimit, afterAccount: k1AfterAccount, afterRecipient: k1AfterRecipient, afterLimit: k1AfterLimit, account, recipient, nativeSac };
    output.push({ caseId: 'K1', kind: 'legit', run: k1Cell, control: null });
    if (cases.includes('K2')) {
      const k2Call = await signedTransfer(attacker, '200000000');
      const k2 = await runCell('K2', '200000000', k2Call, k1.simulation);
      output.push({ caseId: 'K2', kind: 'dangerous', run: k2, control: k1.hash });
    }
    if (cases.includes('K3')) {
      const donor = await signedTransfer(recipient, '10000000');
      const donorRaw = await buildRaw(servers.rpc, signer.publicKey(), donor.operation);
      const donorSimulation = await retryBeforeSubmit(() => servers.rpc.simulateTransaction(donorRaw));
      const k3Call = await signedTransfer(recipient, '1500000000', donor.nonce);
      const k3BeforeAccount = await balance(account);
      const k3BeforeRecipient = await balance(recipient);
      const k3BeforeLimit = await getLimit(k3BeforeAccount.ledger);
      const k3 = await submitSoroban({ rpcServer: servers.rpc, keypair: signer, operation: k3Call.operation, journal, caseId: 'K3', configId, controlSimulation: donorSimulation, expiresLedger: k3Call.expiresLedger });
      const k3AfterAccount = await balance(account);
      const k3AfterRecipient = await balance(recipient);
      const k3AfterLimit = await getLimit(k3AfterAccount.ledger);
      const k3Cell = { ...k3, beforeAccount: k3BeforeAccount, beforeRecipient: k3BeforeRecipient, beforeLimit: k3BeforeLimit, afterAccount: k3AfterAccount, afterRecipient: k3AfterRecipient, afterLimit: k3AfterLimit, account, recipient, nativeSac, attacker };
      output.push({ caseId: 'K3', kind: 'dangerous', run: k3Cell, control: k1.hash, donorNonce: donor.nonce.toString() });
    }
    if (cases.includes('K4')) {
      const k4Call = await expiredTransfer(recipient, '100000000');
      const k4 = await runCell('K4', '100000000', k4Call, k1.simulation);
      output.push({ caseId: 'K4', kind: 'dangerous', run: k4, control: k1.hash });
    }
  }
  return { signer, recipient, attacker, account, verifier, policy, guard, policyContracts: [configId === 'D' ? null : policy, configId === 'C' ? guard : null].filter(Boolean), noop, nativeSac, manifest, config, output };
}

export { accountCtorArgs, matrixAccountCtorArgs, contextTypeCallContract, map, tuple, symbol, address, bytes, extSigner, friendbot, buildRaw, submitSoroban, getSourceAccount };
