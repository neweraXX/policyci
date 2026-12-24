// Signs one of the bot's planned calls with the public demo key and has the network simulate it. Nothing is sent.
// `sdk` is @stellar/stellar-sdk, imported in Node or taken from window.StellarSdk in the browser.
import { DEMO_BOT_SEED_TEXT } from './demo-key.mjs';

const REQUEST = { WithdrawCollateral: 3, Borrow: 4 };
const REWARD_IDS = [6]; // the reward stream of the pool's USDC borrowers
const VALID_LEDGERS = 60;
const TIMEOUT_MS = 15_000;
const ATTEMPTS = 3;

export function demoBot(sdk) {
  return sdk.Keypair.fromRawEd25519Seed(sdk.hash(new TextEncoder().encode(DEMO_BOT_SEED_TEXT)));
}

function values({ xdr, nativeToScVal }) {
  const typed = (type) => (value) => nativeToScVal(value, { type });
  return {
    address: typed('address'), u32: typed('u32'), i128: typed('i128'),
    symbol: (value) => xdr.ScVal.scvSymbol(value), bytes: (value) => xdr.ScVal.scvBytes(value), vec: (items) => xdr.ScVal.scvVec(items),
    map: (entries) => xdr.ScVal.scvMap(entries.map(([key, val]) => new xdr.ScMapEntry({ key, val }))),
  };
}

/** The arguments of a call in configs/experiments.json, for this account and bot. */
export function callArguments(sdk, call, { account, bot, assets }) {
  const { address, i128, map, symbol, u32, vec } = values(sdk);
  const recipient = address(call.recipient === 'bot' ? bot : account);
  if (call.fn === 'claim') return [address(account), vec(REWARD_IDS.map(u32)), recipient];
  const requests = call.requests.map(({ type, asset, amount }) => map([
    [symbol('address'), address(assets[asset])], [symbol('amount'), i128(BigInt(amount))], [symbol('request_type'), u32(REQUEST[type])],
  ]));
  return [address(account), address(account), recipient, vec(requests)];
}

function randomNonce({ xdr }) {
  const [high, low] = crypto.getRandomValues(new Uint32Array(2));
  return xdr.Int64.fromString(String((BigInt(high >>> 1) << 32n) | BigInt(low)));
}

export function signAuthorization(sdk, { account, verifier, ruleId, key, root, expires }) {
  const { xdr, hash, Networks, Address } = sdk;
  const { address, bytes, map, symbol, u32, vec } = values(sdk);
  const nonce = randomNonce(sdk);
  const payload = hash(xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(new xdr.HashIdPreimageSorobanAuthorization({
    networkId: hash(new TextEncoder().encode(Networks.TESTNET)), nonce, signatureExpirationLedger: expires, invocation: root,
  })).toXDR());
  const rules = vec([u32(ruleId)]);
  const digest = hash(map([
    [symbol('account'), address(account)], [symbol('context_rule_ids'), rules], [symbol('signature_payload'), bytes(payload)],
  ]).toXDR());
  const signer = vec([symbol('External'), address(verifier), bytes(key.rawPublicKey())]);
  const signature = map([[symbol('context_rule_ids'), rules], [symbol('signers'), map([[signer, bytes(key.sign(digest))]])]]);
  return new xdr.SorobanAuthorizationEntry({
    rootInvocation: root,
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({
      address: new Address(account).toScAddress(), nonce, signatureExpirationLedger: expires, signature,
    })),
  });
}

/** The first contract error in the events: which contract refused, and with which code. */
function refusal(sdk, events) {
  for (const encoded of events ?? []) {
    const event = sdk.xdr.DiagnosticEvent.fromXDR(encoded, 'base64').event();
    const body = event.body().v0();
    const [name, reason] = body.topics().map((topic) => (topic.switch().name === 'scvError' ? topic.error() : sdk.scValToNative(topic)));
    if (name === 'error' && event.contractId() && reason?.switch?.().name === 'sceContract') {
      return { contract: sdk.StrKey.encodeContract(event.contractId()), code: reason.contractCode() };
    }
  }
  return null;
}

// `request` is called fresh on every attempt: simulating the same built transaction again is harmless, nothing is sent.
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

/**
 * Simulates one planned call, signed by the bot alone.
 * `passed` with the call's return value, or not, with the contract and code that refused it (null when no contract did).
 */
export async function simulateCall(server, sdk, { call, account, ruleId, verifier, pool, assets, key = demoBot(sdk) }) {
  const args = callArguments(sdk, call, { account, bot: key.publicKey(), assets });
  const simulate = (auth) => {
    const transaction = new sdk.TransactionBuilder(new sdk.Account(sdk.Keypair.random().publicKey(), '0'), {
      fee: '100', networkPassphrase: sdk.Networks.TESTNET,
    }).addOperation(sdk.Operation.invokeContractFunction({ contract: pool, function: call.fn, args, auth })).setTimeout(60).build();
    return withRetry(() => server._simulateTransaction(transaction));
  };
  // Unsigned first: the network answers with the authorization this call needs, or with the pool's own refusal.
  const draft = await simulate([]);
  if (draft.error) return { passed: false, ledger: draft.latestLedger, ...refusal(sdk, draft.events) };
  const entries = draft.results[0].auth.map((entry) => sdk.xdr.SorobanAuthorizationEntry.fromXDR(entry, 'base64'));
  const root = entries.find((entry) => entry.credentials().switch().name === 'sorobanCredentialsAddress').rootInvocation();
  const signed = await simulate([signAuthorization(sdk, { account, verifier, ruleId, key, root, expires: draft.latestLedger + VALID_LEDGERS })]);
  if (signed.error) return { passed: false, ledger: signed.latestLedger, ...refusal(sdk, signed.events) };
  return { passed: true, ledger: signed.latestLedger, value: sdk.scValToNative(sdk.xdr.ScVal.fromXDR(signed.results[0].xdr, 'base64')) };
}
