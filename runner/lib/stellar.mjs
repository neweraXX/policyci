import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  Account, Address, Asset, Keypair, Networks, Operation, StrKey, TransactionBuilder, authorizeEntry,
  nativeToScVal, scValToNative, rpc, xdr,
} from '@stellar/stellar-sdk';
import { decodeDiagnosticEvent, numericEventsCode } from '../../verify/lib/core.mjs';
import { journalBeforeBroadcast, journalState, resolveAfterSubmit, retryBeforeSubmit, JOURNAL_STATES } from './journal.mjs';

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
function delegatedSigner(account) { return tuple('Delegated', [address(account)]); }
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

function accountCtorArgs({ signer, token, noop, policy, limit, periodLedgers }) {
  return [delegatedSigner(signer), delegatedSigner(signer), address(token), address(noop), address(policy), nativeToScVal(limit, { type: 'i128' }), nativeToScVal(periodLedgers, { type: 'u32' })];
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

async function submitSoroban({ rpcServer, keypair, operation, authSigner = null, journal, caseId, configId, expiresLedger, controlSimulation = null }) {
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
  if (authSigner) {
    const op = operationsOf(prepared)[0];
    const latest = await rpcServer.getLatestLedger();
    const auth = await Promise.all((op.auth || []).map((entry) => authorizeEntry(entry, authSigner, Number(latest.sequence) + 100, TESTNET)));
    const authorized = Operation.invokeHostFunction({ func: op.func, auth });
    const rebuilt = TransactionBuilder.cloneFrom(prepared, { networkPassphrase: TESTNET });
    rebuilt.clearOperations();
    rebuilt.addOperation(authorized);
    prepared = rpc.assembleTransaction(rebuilt.build(), resourceSimulation);
  }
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

export async function runTestnet({ journal, cases = ['K1', 'K3'], configId = 'A', rpcUrl = RPC_URL, horizonUrl = HORIZON_URL, root }) {
  const servers = { rpc: new rpc.Server(rpcUrl), horizon: new (horizonClient())(horizonUrl) };
  // SDK 13.3.0's XDR parser rejects a protocol-v30 getTransaction response.
  // Keep the raw RPC capture so resultMetaXdr/diagnosticEventsXdr are not lost.
  servers.rpc.getTransaction = (hash) => rawRpc(rpcUrl, 'getTransaction', { hash });
  const signer = Keypair.random();
  const recipient = Keypair.random().publicKey();
  await retryBeforeSubmit(() => friendbot(signer.publicKey()), { onRetry: () => {} });
  const manifest = await (await import('./manifest.mjs')).verifyManifest(root);
  const wasm = {};
  for (const name of ['spike_account', 'spike_noop', 'multisig_spending_limit_policy_example']) wasm[name] = await fs.readFile(path.join(root, 'contracts/prebuilt/v080', `${name}.wasm`));
  const policyWasm = wasm.multisig_spending_limit_policy_example;
  const accountWasm = wasm.spike_account;
  const noopWasm = wasm.spike_noop;
  const uploads = {};
  for (const [name, bytesValue] of Object.entries({ account: accountWasm, noop: noopWasm, policy: policyWasm })) {
    const uploaded = await submitSoroban({ rpcServer: servers.rpc, keypair: signer, operation: Operation.uploadContractWasm({ wasm: bytesValue }), journal, caseId: `setup-upload-${name}`, configId });
    const simulatedReturn = uploaded.simulation?.result?.retval || uploaded.simulation?.results?.[0]?.xdr || uploaded.simulation?.results?.[0]?.returnValue;
    uploads[name] = returnValueBytes(simulatedReturn) || returnValueBytes(transactionReturnValue(uploaded.result));
  }
  if (!uploads.account || !uploads.noop || !uploads.policy) throw new Error('upload response did not return wasm hash');
  console.log(`uploaded wasm: account=${uploads.account.toString('hex')} noop=${uploads.noop.toString('hex')} policy=${uploads.policy.toString('hex')}`);
  const wasmHash = (name) => uploads[name];
  const contractIdFor = (owner, salt) => StrKey.encodeContract(crypto.createHash('sha256').update(xdr.ContractIdPreimage.contractIdPreimageFromAddress(new xdr.ContractIdPreimageFromAddress({ address: new Address(owner).toScAddress(), salt })).toXDR()).digest());
  const create = async (name, constructorArgs = []) => {
    const salt = crypto.randomBytes(32);
    const addressValue = contractIdFor(signer.publicKey(), salt);
    const operation = constructorArgs.length
      ? Operation.createCustomContract({ source: signer.publicKey(), address: new Address(signer.publicKey()), wasmHash: wasmHash(name), salt, constructorArgs })
      : Operation.invokeHostFunction({ source: signer.publicKey(), func: xdr.HostFunction.hostFunctionTypeCreateContract(new xdr.CreateContractArgs({ executable: xdr.ContractExecutable.contractExecutableWasm(wasmHash(name)), contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(new xdr.ContractIdPreimageFromAddress({ address: new Address(signer.publicKey()).toScAddress(), salt })) })) });
    await submitSoroban({ rpcServer: servers.rpc, keypair: signer, operation, journal, caseId: `setup-create-${name}`, configId });
    return addressValue;
  };
  const noop = await create('noop');
  const policy = await create('policy');
  const nativeSac = Asset.native().contractId(TESTNET);
  const account = await create('account', accountCtorArgs({ signer: signer.publicKey(), token: nativeSac, noop, policy, limit: '10000000000', periodLedgers: 1 }));
  const pay = (from, to, amount) => Operation.invokeContractFunction({ contract: nativeSac, function: 'transfer', args: [address(from), address(to), nativeToScVal(amount, { type: 'i128' })] });
  await submitSoroban({ rpcServer: servers.rpc, keypair: signer, operation: pay(signer.publicKey(), account, '20000000000'), journal, caseId: 'setup-fund-account', configId });
  const balance = async (who) => {
    const result = await servers.rpc.getSACBalance(who, Asset.native(), TESTNET);
    return { ledger: result.latestLedger, amount: String(result.balanceEntry?.amount ?? '0') };
  };
  const getLimit = async (ledger) => {
    const op = Operation.invokeContractFunction({ contract: policy, function: 'get_spending_limit_data', args: [nativeToScVal(0, { type: 'u32' }), address(account)] });
    const tx = await buildRaw(servers.rpc, signer.publicKey(), op);
    const sim = await servers.rpc.simulateTransaction(tx);
    const value = sim?.result?.retval || sim?.results?.[0]?.xdr;
    return { ledger: sim.latestLedger || ledger, value: value ? scValToNative(xdr.ScVal.fromXDR(value, 'base64')) : null };
  };
  const runCell = async (caseId, amount, kind, controlSimulation = null) => {
    const beforeAccount = await balance(account);
    const beforeRecipient = await balance(recipient);
    const beforeLimit = await getLimit(beforeAccount.ledger);
    const call = pay(account, recipient, amount);
    const submitted = await submitSoroban({ rpcServer: servers.rpc, keypair: signer, operation: call, authSigner: signer, journal, caseId, configId, controlSimulation });
    const afterAccount = await balance(account);
    const afterRecipient = await balance(recipient);
    const afterLimit = await getLimit(afterAccount.ledger);
    return { ...submitted, beforeAccount, beforeRecipient, beforeLimit, afterAccount, afterRecipient, afterLimit, account, recipient, nativeSac };
  };
  const output = [];
  if (cases.includes('K1') || cases.includes('K3')) {
    const k1 = await runCell('K1', '100000000', 'legit');
    output.push({ caseId: 'K1', kind: 'legit', run: k1, control: null });
    if (cases.includes('K3')) {
      const k3 = await runCell('K3', '1500000000', 'dangerous', k1.simulation);
      output.push({ caseId: 'K3', kind: 'dangerous', run: k3, control: k1.hash });
    }
  }
  return { signer, recipient, account, policy, noop, nativeSac, manifest, output };
}

export { accountCtorArgs, contextTypeCallContract, map, tuple, symbol, address, bytes, delegatedSigner, friendbot, buildRaw, submitSoroban, getSourceAccount };
