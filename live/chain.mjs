// Reads a smart account's permissions with simulated calls and ledger entries. Signs and sends nothing.
// `sdk` is @stellar/stellar-sdk, imported in Node or taken from window.StellarSdk in the browser.
import { KNOWN_WASM } from './known.mjs';

const MAX_IDS = 512;
const PARALLEL = 6;
const ATTEMPTS = 3;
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

async function withRetry(request) {
  for (let attempt = 1; ; attempt += 1) {
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('the network did not answer in time')), TIMEOUT_MS); });
    try { return await Promise.race([request(), timeout]); } catch (error) {
      if (attempt === ATTEMPTS) throw error;
      // A rate-limited RPC (429) needs a moment, not a second request right away.
      await new Promise((resolve) => setTimeout(resolve, attempt * 500));
    } finally { clearTimeout(timer); }
  }
}

async function mapLimit(items, worker) {
  const output = [];
  const queue = items.entries();
  const run = async () => { for (const [index, item] of queue) output[index] = await worker(item); };
  await Promise.all(Array.from({ length: PARALLEL }, run));
  return output;
}

function reader(server, sdk) {
  const { xdr, scValToNative, nativeToScVal, Address } = sdk;
  const source = sdk.Keypair.random().publicKey();
  const u32 = (value) => nativeToScVal(value, { type: 'u32' });

  async function call(contract, name, ...args) {
    const operation = sdk.Operation.invokeContractFunction({ contract, function: name, args });
    const transaction = new sdk.TransactionBuilder(new sdk.Account(source, '0'), { fee: '100', networkPassphrase: sdk.Networks.TESTNET })
      .addOperation(operation).setTimeout(60).build();
    // The raw answer: this SDK cannot parse the usual one when an entry has to be restored from the archive first.
    const { results, error } = await withRetry(() => server._simulateTransaction(transaction));
    if (error) {
      const code = /Error\(Contract, #(\d+)\)/.exec(error)?.[1];
      throw code ? new ContractError(Number(code)) : new Error(error.split('\n')[0]);
    }
    return scValToNative(xdr.ScVal.fromXDR(results[0].xdr, 'base64'));
  }

  async function entry(contract, key) {
    const ledgerKey = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
      contract: new Address(contract).toScAddress(), key, durability: xdr.ContractDataDurability.persistent(),
    }));
    const { entries } = await withRetry(() => server.getLedgerEntries(ledgerKey));
    return entries[0]?.val.contractData().val() ?? null;
  }

  async function instance(contract) {
    const value = (await entry(contract, xdr.ScVal.scvLedgerKeyContractInstance()))?.instance();
    if (!value) return null;
    const executable = value.executable();
    const isWasm = executable.switch().name === 'contractExecutableWasm';
    const storage = (value.storage() ?? []).map((item) => [String(scValToNative(item.key())), item.val()]);
    return { wasm: isWasm ? executable.wasmHash().toString('hex') : null, storage: new Map(storage) };
  }

  return {
    call,
    signer: signerReader(sdk),
    ledger: async () => (await withRetry(() => server.getLatestLedger())).sequence,
    kind: async (contract) => KNOWN_WASM[(await instance(contract))?.wasm] ?? 'unknown',
    ruleCount: (account) => call(account, 'get_context_rules_count'),
    rule: (account, id) => call(account, 'get_context_rule', u32(id)),
    async nextId(account) {
      const value = (await instance(account))?.storage.get('NextId');
      return value ? scValToNative(value) : null;
    },
    async settings(policy, kind, account, ruleId) {
      const key = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(SETTINGS_KEY[kind]), nativeToScVal(account, { type: 'address' }), u32(ruleId)]);
      const value = await entry(policy, key);
      return value && scValToNative(value);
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

async function readSize(chain, account) {
  const [count, nextId] = await Promise.all([chain.ruleCount(account), chain.nextId(account)]);
  return { count, nextId };
}

async function firstLook(chain, account) {
  try { return await readSize(chain, account); } catch (error) {
    if (/MissingValue|non-existent|not a contract|InvokeHostFunction/i.test(error.message) || error instanceof ContractError) {
      throw new NotAnAccount('no OpenZeppelin smart account answers at this address on testnet');
    }
    throw error;
  }
}

/** One permission as `audit` reads it. `settingsOf` finds a policy's settings: on the ledger, or in a call that would install it. */
async function toRule(chain, raw, id, { kinds, missing, settingsOf }) {
  const kindOf = (contract) => {
    if (!kinds.has(contract)) kinds.set(contract, chain.kind(contract));
    return kinds.get(contract);
  };
  const signers = raw.signers.map(chain.signer);
  const policies = await Promise.all(raw.policies.map(async (contract) => {
    const kind = await kindOf(contract);
    const settings = kind in SETTINGS_KEY ? await settingsOf(contract, kind) : null;
    if (kind in SETTINGS_KEY && !settings) missing.push(`the settings of ${kind} on permission ${id} could not be read`);
    return { contract, kind, settings };
  }));
  for (const { verifier } of signers) {
    if (verifier && await kindOf(verifier) !== 'verifier') missing.push(`permission ${id} uses a signature verifier these checks do not know`);
  }
  const [context, contract = null] = raw.context_type;
  return { id, name: String(raw.name), context, contract, signers, policies, validUntil: raw.valid_until ?? null };
}

async function readRule(chain, account, id, kinds, missing) {
  let raw;
  try { raw = await chain.rule(account, id); } catch (error) {
    if (error.code !== NO_SUCH_RULE) missing.push(`permission ${id} could not be read: ${error.message}`);
    return null;
  }
  return toRule(chain, raw, id, { kinds, missing, settingsOf: (contract, kind) => chain.settings(contract, kind, account, id) });
}

/** Everything `audit` needs. `missing` says what could not be read; an incomplete read is never a clean result. */
export async function readAccount(server, sdk, account) {
  const chain = reader(server, sdk);
  const from = await chain.ledger();
  const before = await firstLook(chain, account);
  const missing = [];
  const kinds = new Map();
  if (before.nextId === null) missing.push('the account does not say how many permissions it ever had');
  if (before.nextId > MAX_IDS) missing.push(`only the first ${MAX_IDS} of ${before.nextId} permission ids were read`);
  if (await chain.kind(account) !== 'account') missing.push('the account runs code these checks do not know');
  const ids = Array.from({ length: Math.min(before.nextId ?? 0, MAX_IDS) }, (_, id) => id);
  const rules = (await mapLimit(ids, (id) => readRule(chain, account, id, kinds, missing))).filter(Boolean);
  if (rules.length !== before.count) missing.push(`${rules.length} of ${before.count} permissions were found`);
  const after = await readSize(chain, account);
  if (after.count !== before.count || after.nextId !== before.nextId) missing.push('the account changed while it was being read');
  return { account, ledgers: { from, to: await chain.ledger() }, count: before.count, nextId: before.nextId, rules, missing: [...new Set(missing)] };
}

// What each policy is told when it is installed, in the shape it later keeps.
const INSTALLED_SETTINGS = {
  call_guard: ({ functions }) => functions, threshold: ({ threshold }) => threshold,
  frequency_limit: (settings) => settings, spending_limit: (settings) => settings, recipient_guard: ({ recipients }) => recipients,
};

const plainRules = ({ rules }) => JSON.stringify(rules, (_, value) => (typeof value === 'bigint' ? String(value) : value));

/**
 * The account as it would be after a permission is added or removed, from the arguments of that call.
 * The network simulates the call, so a change it would refuse now throws, and the new permission gets its real number.
 */
export async function readAfter(server, sdk, { account, fn, args }) {
  const before = await readAccount(server, sdk, account);
  const chain = reader(server, sdk);
  const missing = [...before.missing];
  const result = await chain.call(account, fn, ...args);
  // Read it all again: an edited signer, policy or expiry leaves the number of permissions as it was.
  const again = await readAccount(server, sdk, account);
  missing.push(...again.missing);
  if (plainRules(again) !== plainRules(before) || again.nextId !== before.nextId) missing.push('the account changed while the change was being previewed');
  const adds = fn === 'add_context_rule';
  const id = Number(adds ? result.id : sdk.scValToNative(args[0]));
  let rule = before.rules.find((item) => item.id === id);
  if (adds) {
    if (id !== before.nextId) missing.push(`the new permission would be number ${id}, not ${before.nextId} as expected`);
    if (id >= MAX_IDS) missing.push(`only the first ${MAX_IDS} permission ids are read`);
    const parameters = sdk.scValToNative(args[4]);
    rule = await toRule(chain, result, id, {
      kinds: new Map(), missing, settingsOf: async (contract, kind) => INSTALLED_SETTINGS[kind](parameters[contract]) ?? null,
    });
  }
  // The account calls each policy when it is installed or removed, and the policy may do more than that.
  for (const { contract, kind } of rule?.policies ?? []) {
    if (kind === 'unknown') missing.push(`what the policy ${contract} does when it is ${adds ? 'installed' : 'removed'} is not known, so other permissions may change too`);
  }
  const rules = adds ? [...before.rules, rule] : before.rules.filter((item) => item.id !== id);
  return { before, id, after: { ...before, count: before.count + (adds ? 1 : -1), rules, missing: [...new Set(missing)] } };
}
