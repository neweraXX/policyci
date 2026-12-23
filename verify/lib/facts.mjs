import { StrKey } from '@stellar/stellar-sdk';
import { decodeDiagnosticEvent } from './core.mjs';

const CONTRACT_HEX = /^[0-9a-f]{64}$/i;
const PUBKEY_HEX = /^[0-9a-f]{64}$/i;

function contractFromHex(value) {
  if (typeof value !== 'string' || !CONTRACT_HEX.test(value)) return value ?? null;
  return StrKey.encodeContract(Buffer.from(value, 'hex'));
}

function asEvents(events = []) {
  return events.map((event) => {
    if (typeof event !== 'string') return event;
    return decodeDiagnosticEvent(event);
  });
}

function walk(value, visit) {
  visit(value);
  if (Array.isArray(value)) value.forEach((item) => walk(item, visit));
  else if (value && typeof value === 'object') Object.values(value).forEach((item) => walk(item, visit));
}

function mapValue(value, key) {
  if (!Array.isArray(value)) return undefined;
  const entry = value.find((item) => item && item.key === key);
  return entry?.val;
}

function recipientFromArgs(fn, args) {
  if (fn === 'submit') return typeof args?.[2] === 'string' ? args[2] : null;
  const addresses = [];
  const collect = (value) => {
    if (typeof value === 'string' && /^[CG][A-Z2-7]{55}$/.test(value)) addresses.push(value);
    else if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === 'object') {
      if (value.key === 'address' && typeof value.val === 'string') addresses.push(value.val);
      else Object.values(value).forEach(collect);
    }
  };
  collect(args);
  return addresses.at(-1) || null;
}

function rootCall(events) {
  const event = events.find((item) => item?.topics?.[0] === 'fn_call' && !item.contract);
  if (!event || event.topics.length < 3 || !Array.isArray(event.data)) return null;
  const contract = contractFromHex(event.topics[1]);
  const fn = event.topics[2];
  return { contract, fn, args: event.data, recipient: recipientFromArgs(fn, event.data) };
}

function authFacts(events) {
  const out = { account: null, ruleId: null, signers: [] };
  const authEvents = events.filter((item) => item?.topics?.[0] === 'fn_call' && item.topics?.[2] === '__check_auth');
  for (const event of authEvents) {
    out.account ||= contractFromHex(event.topics[1]);
    const payload = event.data?.[1];
    const ruleIds = mapValue(payload, 'context_rule_ids');
    if (out.ruleId === null && Array.isArray(ruleIds) && ruleIds.length) out.ruleId = String(ruleIds[0]);
    const signers = mapValue(payload, 'signers');
    if (Array.isArray(signers)) for (const signer of signers) {
      const key = signer?.key;
      if (Array.isArray(key) && key.length >= 3) {
        out.signers.push({ type: String(key[0]), verifier: String(key[1]), key: String(key[2]) });
      }
    }
  }
  return out;
}

function nestedAuthFacts(events, current) {
  const out = { ...current, signers: [...current.signers] };
  walk(events, (value) => {
    if (!Array.isArray(value) || value.length < 3) return;
    const [type, verifier, key] = value;
    if (typeof type === 'string' && typeof verifier === 'string' && PUBKEY_HEX.test(String(key))) {
      if (!out.signers.some((item) => item.type === type && item.verifier === verifier && item.key === key)) {
        out.signers.push({ type, verifier, key });
      }
    }
  });
  walk(events, (value) => {
    if (!Array.isArray(value)) return;
    const ruleIds = mapValue(value, 'context_rule_ids');
    if (out.ruleId === null && Array.isArray(ruleIds) && ruleIds.length) out.ruleId = String(ruleIds[0]);
    const contextRuleId = mapValue(value, 'context_rule_id');
    if (out.ruleId === null && contextRuleId !== undefined) out.ruleId = String(contextRuleId);
    const account = value.find((item) => item?.key === 'account')?.val;
    if (!out.account && typeof account === 'string') out.account = account;
  });
  const failedAuth = events.find((item) => item?.topics?.[0] === 'error' && item.data?.[0] === 'failed account authentication with error');
  if (!out.account && typeof failedAuth?.data?.[1] === 'string') out.account = failedAuth.data[1];
  return out;
}

function policiesRun(events) {
  const policies = [];
  const add = (value) => {
    if (Array.isArray(value)) for (const item of value) if (typeof item === 'string' && /^[CG][A-Z2-7]{55}$/.test(item)) policies.push(item);
  };
  for (const event of events) {
    if (event?.topics?.[0] !== 'fn_call' || event.topics?.[2] !== 'enforce') continue;
    add(mapValue(event.data?.[2], 'policies'));
  }
  walk(events, (value) => add(mapValue(value, 'policies')));
  return [...new Set(policies)];
}

function errorType(value) {
  if (value && typeof value === 'object' && value.error_type) return value.error_type;
  if (value && typeof value === 'object' && value.type) return value.type;
  return 'contract';
}

function rejectionFrom(events, run) {
  const event = events.find((item) => item?.topics?.[0] === 'error' && item.data?.[0] === 'failing with contract error');
  if (!event) {
    const failedPolicyCall = events.findLast((item) => item?.topics?.[0] === 'fn_call'
      && item.topics?.[2] === 'enforce' && item.successfulContractCall === false);
    const contract = contractFromHex(failedPolicyCall?.topics?.[1]);
    return contract && run.includes(contract) ? { contract, code: null, type: 'contract' } : null;
  }
  const raw = event.data[1];
  const code = raw && typeof raw === 'object' && raw.code !== undefined ? raw.code : raw;
  return {
    contract: event.contract || null,
    code: Number.isInteger(Number(code)) ? Number(code) : null,
    type: errorType(raw),
    inPoliciesRun: run.includes(event.contract),
  };
}

function transfers(events) {
  return events.flatMap((event) => {
    if (event?.topics?.[0] !== 'transfer' || event.topics.length < 4) return [];
    const amount = event.data;
    if (amount === null || amount === undefined || !/^-?\d+$/.test(String(amount))) return [];
    return [{ asset_contract: event.contract || null, from: event.topics[1], to: event.topics[2], amount: String(amount) }];
  });
}

function metric(events, name) {
  const event = events.findLast((item) => item?.topics?.[0] === 'core_metrics' && item.topics?.[1] === name);
  return event && /^\d+$/.test(String(event.data)) ? Number(event.data) : null;
}

function returnValue(events) {
  const event = events.findLast((item) => item?.topics?.[0] === 'fn_return');
  return event?.data ?? null;
}

export function factsFrom({ envelope_xdr: envelopeXdr, events: inputEvents }) {
  const events = asEvents(inputEvents);
  const auth = nestedAuthFacts(events, authFacts(events));
  const run = policiesRun(events);
  const rejection = rejectionFrom(events, run);
  const root = rootCall(events);
  return {
    call: root ? { contract: root.contract, fn: root.fn, args: root.args, recipient: root.recipient } : null,
    account: auth.account || root?.args?.[0] || null,
    ruleId: auth.ruleId,
    signers: auth.signers,
    policiesRun: run,
    rejection: rejection ? { contract: rejection.contract, code: rejection.code, type: rejection.type } : null,
    succeeded: events.length > 0 && events.every((item) => item.successfulContractCall !== false && item.inSuccessfulContractCall !== false),
    transfers: transfers(events),
    cpuInsn: metric(events, 'cpu_insn'),
    returnValue: returnValue(events),
  };
}

export function sameSigner(left = [], right = []) {
  const normalize = (items) => items.map((item) => `${item.type}\u0000${item.verifier}\u0000${item.key}`).sort();
  return JSON.stringify(normalize(left)) === JSON.stringify(normalize(right));
}
