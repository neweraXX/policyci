#!/usr/bin/env node
// Adds a guarded Blend permission for a bot key to your OpenZeppelin smart account on testnet, or removes a permission.
//   NET=1 scripts/noderun.sh node examples/bot-permission.mjs add    C…account G…bot owner.key
//   NET=1 scripts/noderun.sh node examples/bot-permission.mjs remove C…account 3     owner.key
// owner.key holds the S… secret of an Ed25519 owner key that signs through permission 0. It also pays the fee. *.key is git-ignored.
// Owners who use a passkey sign the same two calls with their own wallet code.
import fs from 'node:fs/promises';
import * as sdk from '@stellar/stellar-sdk';
import { signAuthorization } from '../live/attack.mjs';
import { guardedPermission } from '../live/guard-rule.mjs';
import { BLEND_POOL } from '../live/known.mjs';

const OWNER_PERMISSION = 0;
const { Keypair, Networks, Operation, StrKey, TransactionBuilder, nativeToScVal, rpc, scValToNative } = sdk;
const server = new rpc.Server('https://soroban-testnet.stellar.org');
const [action, account, subject, keyFile] = process.argv.slice(2);
if (!['add', 'remove'].includes(action) || !StrKey.isValidContract(account ?? '') || !keyFile) {
  console.error('usage: node examples/bot-permission.mjs add <C… account> <G… bot> <owner.key>\n       node examples/bot-permission.mjs remove <C… account> <permission id> <owner.key>');
  process.exit(2);
}
const owner = Keypair.fromSecret((await fs.readFile(keyFile, 'utf8')).trim());
const deployed = JSON.parse(await fs.readFile(new URL('../live/accounts.json', import.meta.url), 'utf8'));

function changeFor() {
  if (action === 'remove') return ['remove_context_rule', [nativeToScVal(Number(subject), { type: 'u32' })]];
  return ['add_context_rule', guardedPermission(sdk, {
    name: 'blend bot', pool: BLEND_POOL, botKey: StrKey.decodeEd25519PublicKey(subject), callsPerHour: 10,
    verifier: deployed.verifier, callGuard: deployed.policies.call_guard, rateLimit: deployed.policies.frequency_limit,
  })];
}

async function transaction(name, args, auth = []) {
  return new TransactionBuilder(await server.getAccount(owner.publicKey()), { fee: '1000000', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({ contract: account, function: name, args, auth })).setTimeout(60).build();
}

async function change() {
  const [name, args] = changeFor();
  const draft = await server.simulateTransaction(await transaction(name, args));
  if (draft.error) throw new Error(draft.error.split('\n')[0]);
  const entry = signAuthorization(sdk, {
    account, verifier: await ownerVerifier(), ruleId: OWNER_PERMISSION, key: owner, root: draft.result.auth[0].rootInvocation(), expires: draft.latestLedger + 60,
  });
  const prepared = await server.prepareTransaction(await transaction(name, args, [entry]));
  prepared.sign(owner);
  const { hash } = await server.sendTransaction(prepared);
  console.log(`${action === 'add' ? 'adding a guarded permission' : `removing permission ${subject}`}: ${hash}`);
  return { hash, status: await finalStatus(hash) };
}

/** The verifier contract through which permission 0 lists the owner's key. */
async function ownerVerifier() {
  const { result, error } = await server.simulateTransaction(await transaction('get_context_rule', [nativeToScVal(OWNER_PERMISSION, { type: 'u32' })]));
  if (error) throw new Error(error.split('\n')[0]);
  const signer = scValToNative(result.retval).signers.find(([, , key]) => key && Buffer.from(key).equals(owner.rawPublicKey()));
  if (!signer) throw new Error('permission 0 does not list this owner key');
  return signer[1];
}

async function finalStatus(hash) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const { status } = await server._getTransaction(hash);
    if (status !== 'NOT_FOUND') return status;
    await new Promise((resolve) => { setTimeout(resolve, 1500); });
  }
  return 'UNKNOWN';
}

try {
  const { hash, status } = await change();
  const next = `make check ACCOUNT=${account}`;
  if (status === 'SUCCESS') console.log(`done. Next: ${next}`);
  else if (status === 'UNKNOWN') console.error(`not confirmed yet. Do not run this again before you know: ${next}, or look up ${hash}`);
  else console.error(`the network refused it: ${status}. Nothing changed.`);
  process.exitCode = status === 'SUCCESS' ? 0 : 1;
} catch (error) {
  // SDK 13 cannot parse an answer that first needs an archived entry restored.
  const archived = /union switch/.test(error.message);
  console.error(archived ? `part of this account is archived. Restore it first: stellar contract restore --id ${account} --network testnet` : error.message);
  process.exitCode = 1;
}
