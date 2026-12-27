// Reads a smart account's permissions with simulated calls and ledger entries. Signs and sends nothing.
// `sdk` is @stellar/stellar-sdk, imported in Node or taken from window.StellarSdk in the browser.
import { KNOWN_WASM } from './known.mjs';
import { withRetry as retry } from './retry.mjs';

const MAX_IDS = 512;
const PARALLEL = 8;
const TIMEOUT_MS = 15_000;
const NO_SUCH_RULE = 3000;
// Storage key under which each policy keeps the settings of one (account, permission) pair.
const SETTINGS_KEY = {
  call_guard: 'Functions', recipient_guard: 'Recipients', spending_limit: 'AccountContext', frequency_limit: 'AccountContext',
  threshold: 'AccountContext',
};

export class NotAnAccount extends Error {}

export class ContractError extends Error {
  constructor(code) { super(`contract error #${code}`); this.code = code; }
}

const withRetry = (request) => retry(request, { timeoutMs: TIMEOUT_MS });

async function mapLimit(items, worker) {
  const output = [];
  const queue = items.entries();
  const run = async () => { for (const [index, item] of queue) output[index] = await worker(item); };
  await Promise.all(Array.from({ length: PARALLEL }, run));
  return output;
}

/**
 * Asks the network, and remembers each question with its raw answer, so that `unchanged` can ask again and compare.
 * Every round trip costs a visitor about 0.4 s, so questions that do not depend on each other go out together.
 */
function reader(server, sdk) {
  const { xdr, scValToNative, nativeToScVal, Address } = sdk;
  const source = sdk.Keypair.random().publicKey();
  const u32 = (value) => nativeToScVal(value, { type: 'u32' });
  const ledgers = { from: Infinity, to: 0 };
  const asked = [];

  function seenAt(ledger) {
    ledgers.from = Math.min(ledgers.from, ledger);
    ledgers.to = Math.max(ledgers.to, ledger);
  }

  async function ask(question) {
    const said = await question();
    asked.push({ question, said });
    return said;
  }

  function simulation(contract, name, args) {
    const operation = sdk.Operation.invokeContractFunction({ contract, function: name, args });
    const transaction = new sdk.TransactionBuilder(new sdk.Account(source, '0'), { fee: '100', networkPassphrase: sdk.Networks.TESTNET })
      .addOperation(operation).setTimeout(60).build();
    return async () => {
      // The raw answer: this SDK cannot parse the usual one when an entry has to be restored from the archive first.
      const { results, error, latestLedger } = await withRetry(() => server._simulateTransaction(transaction));
      seenAt(latestLedger);
      return error ? `error ${/Error\(Contract, #(\d+)\)/.exec(error)?.[1] ?? error.split('\n')[0]}` : results[0].xdr;
    };
  }

  function valueOf(said) {
    if (!said.startsWith('error ')) return scValToNative(xdr.ScVal.fromXDR(said, 'base64'));
    const reason = said.slice('error '.length);
    throw /^\d+$/.test(reason) ? new ContractError(Number(reason)) : new Error(reason);
  }

  /** The values one contract keeps under these keys, null where there is none. */
  async function stored(contract, keys) {
    const ledgerKeys = keys.map((key) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
      contract: new Address(contract).toScAddress(), key, durability: xdr.ContractDataDurability.persistent(),
    })));
    const said = await ask(async () => {
      const { entries, latestLedger } = await withRetry(() => server.getLedgerEntries(...ledgerKeys));
      seenAt(latestLedger);
      const found = new Map(entries.map(({ key, val }) => [key.toXDR('base64'), val.contractData().val().toXDR('base64')]));
      return JSON.stringify(ledgerKeys.map((key) => found.get(key.toXDR('base64')) ?? null));
    });
    return JSON.parse(said).map((value) => value && xdr.ScVal.fromXDR(value, 'base64'));
  }

  const INSTANCE = xdr.ScVal.scvLedgerKeyContractInstance();
  function instanceOf(value) {
    if (!value) return { kind: 'unknown', storage: new Map() };
    const executable = value.instance().executable();
    const wasm = executable.switch().name === 'contractExecutableWasm' ? executable.wasmHash().toString('hex') : null;
    const storage = (value.instance().storage() ?? []).map((item) => [String(scValToNative(item.key())), item.val()]);
    return { kind: KNOWN_WASM[wasm] ?? 'unknown', storage: new Map(storage) };
  }

  const kinds = new Map();
  return {
    ledgers,
    signer: signerReader(sdk),
    /** A change is simulated once and never repeated by `unchanged`. */
    change: async (account, name, args) => valueOf(await simulation(account, name, args)()),
    rule: async (account, id) => valueOf(await ask(simulation(account, 'get_context_rule', [u32(id)]))),
    async size(account) {
      const [count, [value]] = await Promise.all([ask(simulation(account, 'get_context_rules_count', [])), stored(account, [INSTANCE])]);
      const { kind, storage } = instanceOf(value);
      const nextId = storage.get('NextId');
      return { count: valueOf(count), nextId: nextId ? scValToNative(nextId) : null, kind };
    },
    kind(contract) {
      if (!kinds.has(contract)) kinds.set(contract, stored(contract, [INSTANCE]).then(([value]) => instanceOf(value).kind));
      return kinds.get(contract);
    },
    /** What a policy is, and its settings for one permission. Its kind decides which key holds them, so all of them are asked for. */
    async policy(contract, account, ruleId) {
      const names = [...new Set(Object.values(SETTINGS_KEY))];
      const keys = names.map((name) => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name), nativeToScVal(account, { type: 'address' }), u32(ruleId)]));
      const [value, ...settings] = await stored(contract, [INSTANCE, ...keys]);
      const { kind } = instanceOf(value);
      const own = settings[names.indexOf(SETTINGS_KEY[kind])];
      return { kind, settings: own ? scValToNative(own) : null };
    },
    /** Whether every question asked so far still has the same answer. */
    async unchanged() {
      const same = await mapLimit([...asked], async ({ question, said }) => await question() === said);
      return same.every(Boolean);
    },
  };
}

const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

// `publicKey` is the same whether the key signs through a verifier contract or as its own G account.
function signerReader({ StrKey }) {
  return ([type, owner, key]) => {
    if (type === 'External') return { type, verifier: owner, publicKey: hex(key) };
    const isKey = StrKey.isValidEd25519PublicKey(owner);
    return { type, address: owner, publicKey: isKey ? hex(StrKey.decodeEd25519PublicKey(owner)) : null };
  };
}

// What the network says when there is no contract, no such function, or (InvalidInput) a token, which runs no code of its own.
const NO_ANSWER = /MissingValue|non-existent|not a contract|InvokeHostFunction|Error\(Value, InvalidInput\)/i;

async function firstLook(chain, account) {
  try { return await chain.size(account); } catch (error) {
    if (NO_ANSWER.test(error.message) || error instanceof ContractError) {
      throw new NotAnAccount('no OpenZeppelin smart account answers at this address');
    }
    throw error;
  }
}

/** One permission as `audit` reads it. `policyOf` finds a policy's kind and settings: on the ledger, or in a call that would install it. */
async function toRule(chain, raw, id, { missing, policyOf }) {
  const signers = raw.signers.map(chain.signer);
  const [policies, verifiers] = await Promise.all([
    Promise.all(raw.policies.map(async (contract) => ({ contract, ...await policyOf(contract) }))),
    Promise.all(signers.filter(({ verifier }) => verifier).map(({ verifier }) => chain.kind(verifier))),
  ]);
  for (const { kind, settings } of policies) {
    if (kind in SETTINGS_KEY && !settings) missing.push(`the settings of ${kind} on permission ${id} could not be read`);
  }
  if (verifiers.some((kind) => kind !== 'verifier')) missing.push(`permission ${id} uses a signature verifier these checks do not know`);
  const [context, contract = null] = raw.context_type;
  return { id, name: String(raw.name), context, contract, signers, policies, validUntil: raw.valid_until ?? null };
}

async function readRule(chain, account, id) {
  const missing = []; // its own list: the answers arrive in any order, the notes should not
  let raw;
  try { raw = await chain.rule(account, id); } catch (error) {
    return { rule: null, missing: error.code === NO_SUCH_RULE ? [] : [`permission ${id} could not be read: ${error.message}`] };
  }
  const rule = await toRule(chain, raw, id, { missing, policyOf: (contract) => chain.policy(contract, account, id) });
  return { rule, missing };
}

async function readOnce(chain, account) {
  const { count, nextId, kind } = await firstLook(chain, account);
  const missing = [];
  if (nextId === null) missing.push('the account does not say how many permissions it ever had');
  if (nextId > MAX_IDS) missing.push(`only the first ${MAX_IDS} of ${nextId} permission ids were read`);
  if (kind !== 'account') missing.push('the account runs code these checks do not know');
  const ids = Array.from({ length: Math.min(nextId ?? 0, MAX_IDS) }, (_, id) => id);
  const read = await mapLimit(ids, (id) => readRule(chain, account, id));
  const rules = read.map(({ rule }) => rule).filter(Boolean);
  missing.push(...read.flatMap((item) => item.missing));
  if (rules.length !== count) missing.push(`${rules.length} of ${count} permissions were found`);
  return { account, count, nextId, rules, missing };
}

/** Everything `audit` needs. `missing` says what could not be read; an incomplete read is never a clean result. */
export async function readAccount(server, sdk, account) {
  const chain = reader(server, sdk);
  const { missing, ...state } = await readOnce(chain, account);
  const after = await chain.size(account);
  if (after.count !== state.count || after.nextId !== state.nextId) missing.push('the account changed while it was being read');
  return { ...state, ledgers: { ...chain.ledgers }, missing: [...new Set(missing)] };
}

// What each policy is told when it is installed, in the shape it later keeps.
const INSTALLED_SETTINGS = {
  call_guard: ({ functions }) => functions, threshold: ({ threshold }) => threshold,
  frequency_limit: (settings) => settings, spending_limit: (settings) => settings, recipient_guard: ({ recipients }) => recipients,
};

/**
 * The account as it would be after a permission is added or removed, from the arguments of that call.
 * The network simulates the call, so a change it would refuse now throws, and the new permission gets its real number.
 */
export async function readAfter(server, sdk, { account, fn, args }) {
  const chain = reader(server, sdk);
  const { missing, ...state } = await readOnce(chain, account);
  const before = { ...state, ledgers: { ...chain.ledgers }, missing: [...missing] };
  const result = await chain.change(account, fn, args);
  const adds = fn === 'add_context_rule';
  const id = Number(adds ? result.id : sdk.scValToNative(args[0]));
  let rule = before.rules.find((item) => item.id === id);
  const readAdded = async () => {
    if (id !== before.nextId) missing.push(`the new permission would be number ${id}, not ${before.nextId} as expected`);
    if (id >= MAX_IDS) missing.push(`only the first ${MAX_IDS} permission ids are read`);
    const parameters = sdk.scValToNative(args[4]);
    rule = await toRule(chain, result, id, {
      missing,
      policyOf: async (contract) => {
        const kind = await chain.kind(contract);
        return { kind, settings: INSTALLED_SETTINGS[kind]?.(parameters[contract]) ?? null };
      },
    });
  };
  // Ask everything again: an edited signer, policy or expiry leaves the number of permissions as it was. Every answer of
  // the first reading came before the change and every one of these after it, so equal answers all held
  // at that moment, as long as no RPC node answers from an older ledger than the ones before it.
  const [unchanged] = await Promise.all([chain.unchanged(), adds && readAdded()]);
  if (!unchanged) {
    before.missing.push('the account changed while the change was being previewed');
    missing.push('the account changed while the change was being previewed');
  }
  // The account calls each policy when it is installed or removed, and the policy may do more than that.
  for (const { contract, kind } of rule?.policies ?? []) {
    if (kind === 'unknown') missing.push(`what the policy ${contract} does when it is ${adds ? 'installed' : 'removed'} is not known, so other permissions may change too`);
  }
  const rules = adds ? [...before.rules, rule] : before.rules.filter((item) => item.id !== id);
  return { before, id, after: { ...before, count: before.count + (adds ? 1 : -1), rules, ledgers: { ...chain.ledgers, from: before.ledgers.from }, missing: [...new Set(missing)] } };
}
