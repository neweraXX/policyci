import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { Networks, StrKey, Transaction, xdr } from '@stellar/stellar-sdk';
export { xdr };

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const RESULTS_SCHEMA = path.join(ROOT, 'schema/results.v1.json');
export const COMMON_SCHEMA = path.join(ROOT, 'schema/common.v1.json');
export const TESTNET = Networks.TESTNET;

export async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

export async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function claimsDigest(cell) {
  const copy = structuredClone(cell);
  delete copy.integrity;
  return sha256(canonical(copy));
}

export async function makeValidator() {
  const ajv = new Ajv2020({ allErrors: true, strict: false, allowUnionTypes: true });
  const common = await readJson(COMMON_SCHEMA);
  const results = await readJson(RESULTS_SCHEMA);
  ajv.addSchema(common, common.$id);
  ajv.addSchema(results, results.$id);
  return ajv.getSchema(results.$id);
}

export function formatAjvErrors(errors = []) {
  return errors.map((e) => `${e.instancePath || '/'} ${e.message}`);
}

export function txHashFromEnvelope(envelopeXdr) {
  const tx = new Transaction(envelopeXdr, TESTNET);
  return tx.hash().toString('hex');
}

export function feeChargedFromResultXdr(resultXdr) {
  if (!resultXdr) return null;
  try { return xdr.TransactionResult.fromXDR(resultXdr, 'base64').feeCharged().toString(); } catch { return null; }
}

function scAddressValue(value) {
  const address = typeof value.address === 'function' ? value.address() : value;
  const name = address.switch().name;
  if (name === 'scAddressTypeContract') return StrKey.encodeContract(Buffer.from(address.contractId().toString('hex'), 'hex'));
  if (name === 'scAddressTypeAccount') return StrKey.encodeEd25519PublicKey(Buffer.from(address.accountId().ed25519().toString('hex'), 'hex'));
  return name;
}

export function scValValue(value) {
  const name = value.switch().name;
  if (name === 'scvError') {
    const error = value.error();
    const errorType = error.switch().name.replace(/^scErrorType/, '').replace(/^./, (char) => char.toLowerCase());
    let code = null;
    try { code = error.code?.() ?? null; } catch { code = null; }
    return { error_type: errorType, code: code === null || code === undefined ? null : Number(code.toString()) };
  }
  if (name === 'scvSymbol') return value.sym().toString();
  if (name === 'scvString') return value.str().toString();
  if (name === 'scvU32' || name === 'scvI32') return Number(value[name.slice(3).toLowerCase()]());
  if (name === 'scvU64' || name === 'scvI64' || name === 'scvTimepoint' || name === 'scvDuration') {
    return value[name.slice(3).toLowerCase()]().toString();
  }
  if (name === 'scvU128' || name === 'scvI128' || name === 'scvU256' || name === 'scvI256') {
    const wide = value[name.slice(3).toLowerCase()]();
    if (wide && typeof wide.hi === 'function' && typeof wide.lo === 'function') {
      const hi = BigInt(wide.hi().toString());
      const lo = BigInt(wide.lo().toString());
      return ((hi << 64n) + lo).toString();
    }
    return wide.toString();
  }
  if (name === 'scvBytes') return value.bytes().toString('hex');
  if (name === 'scvAddress') return scAddressValue(value);
  if (name === 'scvVec') return (value.vec() || []).map(scValValue);
  if (name === 'scvMap') return (value.map() || []).map((entry) => ({ key: scValValue(entry.key()), val: scValValue(entry.val()) }));
  return name;
}

function envelopeTx(envelope) {
  if (envelope.switch().name !== 'envelopeTypeTx') throw new Error(`unsupported envelope type: ${envelope.switch().name}`);
  return envelope._value.tx();
}

function authorizedFunction(entry) {
  const fn = entry.rootInvocation().function();
  if (fn.switch().name !== 'sorobanAuthorizedFunctionTypeContractFn') return null;
  const call = fn.contractFn();
  return {
    contract: scAddressValue(call.contractAddress()),
    fn: call.functionName().toString(),
    args: call.args().map(scValValue),
  };
}

function findRuleId(value) {
  if (Array.isArray(value)) {
    for (const item of value) { const found = findRuleId(item); if (found !== null) return found; }
  } else if (value && typeof value === 'object') {
    if (typeof value.key === 'string' && ['rule_id', 'ruleId', 'context_rule_id'].includes(value.key)) {
      return String(Array.isArray(value.val) ? value.val[0] : value.val);
    }
    for (const item of Object.values(value)) { const found = findRuleId(item); if (found !== null) return found; }
  }
  return null;
}

function findContextRuleId(value) {
  if (Array.isArray(value)) {
    for (const item of value) { const found = findContextRuleId(item); if (found !== null) return found; }
  } else if (value && typeof value === 'object') {
    if (value.key === 'context_rule_ids') return String(Array.isArray(value.val) ? value.val[0] : value.val);
    for (const item of Object.values(value)) { const found = findContextRuleId(item); if (found !== null) return found; }
  }
  return null;
}

function recipientFromArgs(fn, args) {
  // Blend submit(from, spender, to, requests): funds go to `to`, not to the token inside requests.
  if (fn === 'submit') return typeof args?.[2] === 'string' ? args[2] : null;
  const addresses = [];
  const walk = (value) => {
    if (typeof value === 'string' && /^[CG][A-Z2-7]{55}$/.test(value)) addresses.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      if (value.key === 'address' && typeof value.val === 'string') addresses.push(value.val);
      else Object.values(value).forEach(walk);
    }
  };
  walk(args);
  if (fn === 'claim' || fn === 'transfer' || fn === 'send') return addresses.at(-1) || null;
  return addresses.at(-1) || null;
}

export function deriveEnvelope(envelopeXdr) {
  const envelope = xdr.TransactionEnvelope.fromXDR(envelopeXdr, 'base64');
  const tx = envelopeTx(envelope);
  const op = tx.operations().find((candidate) => candidate.body().switch().name === 'invokeHostFunction');
  if (!op) return { call: null, auth: [], signer: null, ruleId: null };
  const host = op.body().invokeHostFunctionOp().hostFunction();
  if (host.switch().name !== 'hostFunctionTypeInvokeContract') return { call: null, auth: [], signer: null, ruleId: null };
  const contractCall = host.invokeContract();
  const args = contractCall.args().map(scValValue);
  const call = {
    contract: scAddressValue(contractCall.contractAddress()),
    fn: contractCall.functionName().toString(),
    args,
    recipient: recipientFromArgs(contractCall.functionName().toString(), args),
  };
  const auth = op.body().invokeHostFunctionOp().auth().map(authorizedFunction).filter(Boolean);
  let ruleId = findRuleId(auth);
  if (ruleId === null) ruleId = findRuleId(args);
  if (ruleId === null) {
    const ruleCall = auth.find((candidate) => candidate.fn === 'add_context_rule');
    if (typeof ruleCall?.args?.[1] === 'string') ruleId = ruleCall.args[1];
  }
  if (ruleId === null) {
    const signatures = op.body().invokeHostFunctionOp().auth().map((entry) => entry.credentials().address().signature());
    ruleId = findContextRuleId(signatures.map(scValValue));
  }
  return { call, auth, signer: tx.sourceAccount ? tx.sourceAccount().toXDR('base64') : null, ruleId };
}

export function decodeDiagnosticEvent(encoded) {
  const event = xdr.DiagnosticEvent.fromXDR(encoded, 'base64');
  const contractId = event.event().contractId();
  const contractHex = contractId ? contractId.toString('hex') : null;
  const contract = contractHex ? StrKey.encodeContract(Buffer.from(contractHex, 'hex')) : null;
  const body = event.event().body();
  const v0 = body.v0();
  return {
    contract,
    contractHex,
    type: event.event().type().name,
    successfulContractCall: event.inSuccessfulContractCall(),
    topics: v0.topics().map(scValValue),
    data: scValValue(v0.data()),
  };
}

export function decodeCapture(capture) {
  const encoded = capture?.rpc_events_b64;
  const events = [];
  if (Array.isArray(encoded)) for (const item of encoded) {
    try { events.push(decodeDiagnosticEvent(item)); }
    catch (error) { return { events, error: `diagnostic event XDR is unreadable: ${error.message}` }; }
  }
  if (!events.some((event) => event.topics.includes('error')) && capture?.result_meta_xdr) {
    try {
      const meta = xdr.TransactionMeta.fromXDR(capture.result_meta_xdr, 'base64');
      const name = meta.switch().name;
      const soroban = meta[name]().sorobanMeta?.();
      const diagnostic = soroban?.diagnosticEvents?.() || [];
      if (diagnostic.length > events.length) return { events: diagnostic.map((event) => decodeDiagnosticEvent(event.toXDR('base64'))), error: null };
    } catch { /* meta is optional; rpc_events_b64 remains the source of truth when it is usable */ }
  }
  return { events, error: events.length ? null : 'capture has no diagnostic events' };
}

export function numericEventsCode(events) {
  const findNumber = (value) => {
    if (typeof value === 'number' && Number.isInteger(value) && value !== 0) return value;
    if (typeof value === 'string' && /^-?\d+$/.test(value) && Number(value) !== 0) return Number(value);
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = findNumber(item);
        if (found !== null) return found;
      }
    }
    return null;
  };
  for (const event of [...events].reverse()) {
    if (!event.topics.includes('host_fn_failed') && !event.topics.includes('error')) continue;
    // A host footprint error carries the ledger key; a rule id inside it is not an error code.
    if (Array.isArray(event.data) && /outside of the footprint/.test(String(event.data[0]))) continue;
    const found = findNumber(event.data);
    if (found !== null) return found;
  }
  return null;
}

export function eventChain(events) {
  return events.flatMap((event) => event.topics.filter((topic) => typeof topic === 'string'));
}

// The policy that rejected the call: the first installed policy to emit an `error` diagnostic.
// Other policies on the same rule also appear in the trace, because they ran and passed.
export function rejectingPolicy(events, policyContracts = []) {
  const event = events.find((item) => item.topics[0] === 'error' && contractMatchesPolicy(item.contract, policyContracts));
  return event?.contract ?? null;
}

export function contractMatchesPolicy(contract, policyContracts = []) {
  return Boolean(contract && policyContracts.includes(contract));
}

export function cloneWithoutIntegrity(cell) {
  const copy = structuredClone(cell);
  delete copy.integrity;
  return copy;
}

