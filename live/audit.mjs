// Turns what `readAccount` found into what each key may do, and what looks wrong. Pure: no network, no SDK.
import { BLEND_POOL, contractName, TOKENS } from './known.mjs';

const NO_REQUESTS = 0xffffffff; // call_guard's "this function takes no request list"
const WITHDRAW = 3;
// The only shapes of a Blend guard that keep money inside the account.
const BLEND_GUARDS = {
  claim: { args: 3, pins: [0, 2], requests: NO_REQUESTS, types: [], may: 'claim rewards, paid to this account only' },
  submit: { args: 4, pins: [0, 1, 2], requests: 3, types: [WITHDRAW], may: 'withdraw its deposit, to this account only' },
};

const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const policy = (rule, kind) => rule.policies.find((item) => item.kind === kind);
const asSet = (values) => [...new Set(values.map(Number))].sort((a, b) => a - b);

function guardMatches(guard, shape) {
  return guard.arg_count === shape.args && equal(asSet(guard.pinned_to_account), shape.pins)
    && guard.requests_arg === shape.requests && equal(asSet(guard.allowed_request_types), shape.types);
}

function guardedScope(rule) {
  const guards = policy(rule, 'call_guard').settings;
  if (!guards) return { kind: 'unknown', may: 'call only the functions its guard lists, which could not be read' };
  const names = guards.map((guard) => String(guard.fn_name));
  if (rule.contract !== BLEND_POOL) {
    return { kind: 'narrow', may: `call only ${names.join(', ')}`, unjudged: 'these checks have no rule for what its guard should pin on this contract' };
  }
  const weak = guards.filter((guard) => BLEND_GUARDS[guard.fn_name] && !guardMatches(guard, BLEND_GUARDS[guard.fn_name]));
  const other = names.filter((name) => !BLEND_GUARDS[name]);
  return {
    kind: 'narrow',
    may: guards.map((guard) => (weak.includes(guard) || other.includes(String(guard.fn_name))
      ? `call ${guard.fn_name}` : BLEND_GUARDS[guard.fn_name].may)).join('; '),
    weak: weak.map((guard) => String(guard.fn_name)),
    unjudged: other.length ? `these checks have no rule for ${other.join(', ')}` : null,
  };
}

function transferScope(rule) {
  const limit = policy(rule, 'spending_limit')?.settings;
  const recipients = policy(rule, 'recipient_guard')?.settings;
  const units = (value) => (TOKENS[rule.contract] ? `${Number(value) / 1e7} ${TOKENS[rule.contract]}` : `${value} units`);
  const amount = limit ? `up to ${units(limit.spending_limit)} every ${limit.period_ledgers} ledgers` : 'any amount';
  const to = recipients ? `to ${recipients.length} listed address${recipients.length === 1 ? '' : 'es'} only` : 'to anyone';
  return { kind: 'narrow', may: `transfer ${amount}, ${to}`, unjudged: 'whether that amount and those recipients are right is for you to decide' };
}

const LIMITS_CALLS = ['call_guard', 'spending_limit', 'recipient_guard'];
const isTransferPair = (rule) => !policy(rule, 'call_guard')
  && rule.policies.filter(({ kind }) => kind === 'spending_limit').length < 2
  && rule.policies.filter(({ kind }) => kind === 'recipient_guard').length < 2;

/** How far one permission reaches: everything, one whole contract, a narrow set of calls, or unknown. */
function scopeOf(rule, account) {
  if (rule.policies.some(({ kind }) => kind === 'unknown')) return { kind: 'unknown', may: 'do what a policy unknown to these checks allows' };
  if (rule.policies.filter(({ kind }) => LIMITS_CALLS.includes(kind)).length > 1 && !isTransferPair(rule)) {
    return { kind: 'unknown', may: 'do what all of its policies allow together', unjudged: 'these checks do not combine those policies' };
  }
  if (policy(rule, 'call_guard')) return guardedScope(rule);
  if (policy(rule, 'spending_limit') || policy(rule, 'recipient_guard')) return transferScope(rule);
  if (rule.context === 'Default') return { kind: 'everything', may: 'do anything, including change permissions' };
  if (rule.context !== 'CallContract') return { kind: 'unknown', may: 'deploy contracts', unjudged: 'these checks do not cover deployments' };
  if (rule.contract === account) return { kind: 'everything', may: 'call this account itself, so it can change permissions' };
  return { kind: 'contract', may: `call every function${rule.contract === BLEND_POOL ? ', withdrawals to anyone included,' : ''}` };
}

// How many signatures a permission takes. With a policy the account leaves that to the policy, and only a threshold counts them.
function signaturesNeeded(rule) {
  if (!rule.policies.length) return rule.signers.length;
  return Math.max(1, ...rule.policies.filter(({ kind }) => kind === 'threshold').map(({ settings }) => Number(settings ?? 1)));
}

const keyOf = ({ publicKey, address }) => publicKey ?? address;

function permission(rule, state, key) {
  const needed = signaturesNeeded(rule);
  const held = rule.signers.filter((signer) => keyOf(signer) === key).length; // one key can be listed through two verifiers
  const frequency = policy(rule, 'frequency_limit')?.settings;
  const scope = scopeOf(rule, state.account);
  return {
    id: rule.id, name: rule.name, contract: rule.contract, on: rule.contract && contractName(rule.contract),
    may: scope.may, scope, needed, held, alone: held >= needed, signers: rule.signers.length,
    uncounted: rule.policies.length > 0 && !policy(rule, 'threshold'),
    limit: frequency ? `up to ${frequency.max_calls} calls ${Number(frequency.window_secs) === 3600 ? 'an hour' : `every ${frequency.window_secs} seconds`}` : null,
    // Expired before the first answer. One that ran out during the reading may have been renewed, so it still counts.
    expired: rule.validUntil !== null && rule.validUntil < state.ledgers.from,
  };
}

// One entry per private key: whoever holds it can use every permission that accepts it, in either form.
function groupByKey(state) {
  const keys = new Map();
  for (const rule of state.rules) {
    for (const key of rule.signers.map(keyOf)) {
      if (!keys.has(key)) keys.set(key, { key, permissions: [] });
      const { permissions } = keys.get(key);
      if (!permissions.some(({ id }) => id === rule.id)) permissions.push(permission(rule, state, key));
    }
  }
  return [...keys.values()];
}

function looseFinding(item, usable) {
  const guard = usable.find((other) => other.scope.kind === 'narrow' && (item.contract === null || other.contract === item.contract));
  const reach = item.scope.kind === 'everything' ? item.may
    : `call every function of ${item.on}${item.contract === BLEND_POOL ? ', including withdrawals to anyone' : ''}`;
  if (!guard) return { id: 'any-function', permissions: [item.id], text: `Permission ${item.id} lets this key ${reach}.` };
  return {
    id: 'way-around', permissions: [guard.id, item.id],
    text: `Permission ${guard.id} is guarded, but this key may use permission ${item.id} instead and ${reach}.`,
  };
}

function keyFindings(key, chosen) {
  const usable = key.permissions.filter((item) => !item.expired);
  const findings = [];
  for (const item of usable) {
    const loose = item.scope.kind === 'contract' || (item.scope.kind === 'everything' && chosen);
    if (loose && item.alone) findings.push(looseFinding(item, usable));
    for (const name of item.scope.weak ?? []) {
      findings.push({
        id: 'weak-guard', permissions: [item.id],
        text: `Permission ${item.id} is guarded, but its rule for ${name} does not keep the money in this account.`,
      });
    }
    if (item.signers > 1 && item.uncounted && item.scope.kind !== 'unknown') {
      findings.push({
        id: 'one-signer-is-enough', permissions: [item.id],
        text: `Permission ${item.id} lists ${item.signers} signers, but any one of them can use it alone: `
          + 'once a permission has a policy, the account no longer asks for every signature, and none of these policies count them.',
      });
    }
    if (item.needed > 1 && item.alone) {
      findings.push({
        id: 'one-signer-is-enough', permissions: [item.id],
        text: `Permission ${item.id} asks for ${item.needed} signatures, but this one key is listed ${item.held} times and can give them all.`,
      });
    }
  }
  return findings;
}

// A delegated signer is another account. Whoever controls that account can sign, and we did not read who does.
function delegations(state) {
  return state.rules.flatMap((rule) => rule.signers.filter(({ type }) => type !== 'External')
    .map(({ address }) => `permission ${rule.id} accepts the account ${address}; who else can sign for that account was not read`));
}

// Without a signer a permission belongs to no key. The policies known here refuse a call nobody signed; an unknown one may not.
function signerless(state) {
  return state.rules.filter((rule) => !rule.signers.length).map((rule) => ({
    id: rule.id, name: rule.name, on: rule.contract && contractName(rule.contract), open: rule.policies.some(({ kind }) => kind === 'unknown'),
  }));
}

function openToOthers(state) {
  return signerless(state).filter(({ open }) => open)
    .map(({ id }) => `permission ${id} lists no signer: a policy unknown to these checks decides who may use it, perhaps anyone`);
}

const whyUnjudged = ({ kind, unjudged }) => unjudged ?? (kind === 'unknown' ? 'these checks cannot judge that' : null);

function unknowns(keys, state) {
  const unjudged = keys.flatMap((key) => key.permissions).filter((item) => !item.expired)
    .filter((item) => whyUnjudged(item.scope))
    .map((item) => `permission ${item.id}: it may ${item.may}; ${whyUnjudged(item.scope)}`);
  return [...new Set([...state.missing, ...openToOthers(state), ...delegations(state), ...unjudged])];
}

// Keys that share a permission share its problem: say it once and name them.
function mergeFindings(found) {
  const merged = new Map();
  for (const { key, ...finding } of found) {
    if (!merged.has(finding.text)) merged.set(finding.text, { ...finding, keys: [] });
    merged.get(finding.text).keys.push(key);
  }
  return [...merged.values()];
}

/** `key` (hex public key) limits the answer to one key. Without it, full control is not a finding. */
export function audit(state, { key = null } = {}) {
  const keys = groupByKey(state).filter((item) => !key || item.key === key);
  const findings = mergeFindings(keys.flatMap((item) => keyFindings(item, Boolean(key)).map((finding) => ({ ...finding, key: item.key }))));
  return {
    account: state.account, ledgers: state.ledgers, permissions: { read: state.rules.length, total: state.count },
    keys: keys.map(({ key: publicKey, permissions }) => ({
      key: publicKey, permissions: permissions.map(({ scope, uncounted, ...item }) => ({ ...item, reach: scope.kind, unjudged: whyUnjudged(scope) })),
    })),
    signerless: signerless(state), findings, unknown: unknowns(keys, state),
  };
}

/** One permission of one key, as a phrase. */
export function describe(item) {
  const signatures = item.needed === item.signers ? `all ${item.signers} signers` : `${item.needed} of ${item.signers} signers`;
  const parts = [`may ${item.may}${item.on ? ` on ${item.on}` : ''}`, item.limit, item.alone ? 'with this key alone' : `with ${signatures}`, item.expired && 'EXPIRED'];
  return parts.filter(Boolean).join(', ');
}
