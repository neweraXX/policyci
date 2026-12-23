import { StrKey } from '@stellar/stellar-sdk';
import { decodeDiagnosticEvent, deriveEnvelope } from './core.mjs';

const CONTRACT_HEX = /^[0-9a-f]{64}$/i;
const KEY_HEX = /^[0-9a-f]{64}$/i;

function contract(value) {
  if (typeof value !== 'string' || !CONTRACT_HEX.test(value)) return value ?? null;
  return StrKey.encodeContract(Buffer.from(value, 'hex'));
}

function eventsOf(input = []) {
  return input.map((event) => typeof event === 'string' ? decodeDiagnosticEvent(event) : event);
}

function mapValue(value, key) {
  return Array.isArray(value) ? value.find((item) => item?.key === key)?.val : undefined;
}

function rootCall(events) {
  const event = events.find((item) => item?.topics?.[0] === 'fn_call' && !item.contract);
  if (!event || !Array.isArray(event.data)) return null;
  return { contract: contract(event.topics[1]), fn: event.topics[2], args: event.data };
}

function recipient(fn, args) {
  if (fn === 'submit') return typeof args?.[2] === 'string' ? args[2] : null;
  const addresses = [];
  const walk = (value) => {
    if (typeof value === 'string' && /^[CG][A-Z2-7]{55}$/.test(value)) addresses.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') Object.values(value).forEach(walk);
  };
  walk(args);
  return addresses.at(-1) || null;
}

function authEvent(events) {
  return events.find((event) => {
    if (event?.topics?.[0] !== 'fn_call' || event.topics[2] !== '__check_auth') return false;
    return Array.isArray(mapValue(event.data?.[1], 'context_rule_ids'));
  }) || null;
}

function authFacts(event) {
  if (!event) return { account: null, ruleId: null, signers: [] };
  const payload = event.data[1];
  const ids = mapValue(payload, 'context_rule_ids');
  const rawSigners = mapValue(payload, 'signers') || [];
  const signers = rawSigners.flatMap((item) => {
    const key = item?.key;
    return Array.isArray(key) && key.length >= 3
      ? [{ type: String(key[0]), verifier: String(key[1]), key: String(key[2]) }]
      : [];
  });
  return { account: contract(event.topics[1]), ruleId: ids?.length ? String(ids[0]) : null, signers };
}

function sameAuthFacts(auth, envelope) {
  const errors = [];
  const signature = envelope.authSignatures?.find((value) => mapValue(value, 'context_rule_ids'));
  if (!signature) return ['envelope has no auth signature with context_rule_ids'];
  const envelopeRule = mapValue(signature, 'context_rule_ids')?.[0];
  if (String(auth.ruleId) !== String(envelopeRule)) errors.push('event ruleId differs from envelope auth');
  const expected = (mapValue(signature, 'signers') || []).flatMap((item) => {
    const key = item?.key;
    return Array.isArray(key) && key.length >= 3
      ? [{ type: String(key[0]), verifier: String(key[1]), key: String(key[2]) }]
      : [];
  });
  if (!sameSigner(auth.signers, expected)) errors.push('event signers differ from envelope auth');
  const account = envelope.authAccounts?.[0] || null;
  if (auth.account !== account) errors.push('event account differs from envelope auth');
  return errors;
}

function enforceFacts(events, account) {
  const enforce = events.find((event) => event?.topics?.[0] === 'fn_call'
    && event.topics[2] === 'enforce' && event.contract === account);
  if (!enforce) return { run: [], installed: [] };
  const contextRule = enforce.data?.[2];
  const installed = (mapValue(contextRule, 'policies') || []).filter((item) => typeof item === 'string');
  const topic = enforce.topics[1];
  const topicPolicies = Array.isArray(topic) ? topic.filter((item) => typeof item === 'string') : [];
  const run = topicPolicies.length ? topicPolicies : installed;
  return { run: [...new Set(run)], installed: [...new Set(installed)] };
}

function firstError(events, policiesRun) {
  const event = events.find((item) => item?.topics?.[0] === 'error');
  if (!event) return { rejection: null, hostError: null };
  const type = event.topics?.[1]?.error_type || event.topics?.[1]?.type || 'host';
  const code = Number.isInteger(Number(event.data?.[1])) ? Number(event.data[1]) : null;
  const message = Array.isArray(event.data) ? String(event.data[0]) : String(event.data ?? '');
  const policy = type === 'sceContract' && event.data?.[0] === 'failing with contract error'
    && policiesRun.includes(event.contract);
  return policy
    ? { rejection: { contract: event.contract, code, type }, hostError: null }
    : { rejection: null, hostError: { type, code, message } };
}

function transfers(events) {
  return events.flatMap((event) => event?.topics?.[0] === 'transfer' && event.topics.length >= 4
    && /^-?\d+$/.test(String(event.data))
    ? [{ asset_contract: event.contract || null, from: event.topics[1], to: event.topics[2], amount: String(event.data) }]
    : []);
}

function metric(events, name) {
  const event = events.findLast((item) => item?.topics?.[0] === 'core_metrics' && item.topics[1] === name);
  return event && /^\d+$/.test(String(event.data)) ? Number(event.data) : null;
}

export function factsFrom({ envelope_xdr: envelopeXdr, events: inputEvents }) {
  const events = eventsOf(inputEvents);
  const call = rootCall(events);
  const authEventValue = authEvent(events);
  const auth = authFacts(authEventValue);
  const envelope = deriveEnvelope(envelopeXdr);
  const policies = enforceFacts(events, auth.account);
  const failure = firstError(events, policies.run);
  const returnEvent = call && events.findLast((event) => event?.topics?.[0] === 'fn_return'
    && event.topics[1] === call.fn && event.contract === call.contract);
  return {
    call: call ? { ...call, recipient: recipient(call.fn, call.args) } : null,
    account: auth.account,
    ruleId: auth.ruleId,
    signers: auth.signers,
    authMismatch: sameAuthFacts(auth, envelope),
    policiesRun: policies.run,
    policiesInstalled: policies.installed,
    rejection: failure.rejection,
    hostError: failure.hostError,
    succeeded: events.length > 0 && events.every((item) => item.successfulContractCall !== false
      && item.inSuccessfulContractCall !== false),
    transfers: transfers(events),
    cpuInsn: metric(events, 'cpu_insn'),
    returnValue: returnEvent?.data ?? null,
  };
}

export function sameSigner(left = [], right = []) {
  const normalize = (items) => items.map((item) => `${item.type}\u0000${item.verifier}\u0000${item.key}`).sort();
  return JSON.stringify(normalize(left)) === JSON.stringify(normalize(right));
}

export function signerAddress(key) {
  return KEY_HEX.test(String(key || '')) ? StrKey.encodeEd25519PublicKey(Buffer.from(key, 'hex')) : null;
}
