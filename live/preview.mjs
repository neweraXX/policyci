// "What will this key be able to do if I sign?" Reads a transaction that adds or removes a permission, before it is signed.
import { audit } from './audit.mjs';
import { readAfter } from './chain.mjs';

const CHANGES = ['add_context_rule', 'remove_context_rule'];

export class NotAChange extends Error {}

/** The one permission change in a base64 transaction, or NotAChange with the reason. Anything else in it would go unjudged. */
export function changeIn(sdk, encoded) {
  let transaction;
  try { transaction = sdk.TransactionBuilder.fromXDR(encoded.replace(/\s/g, ''), sdk.Networks.TESTNET); } catch {
    throw new NotAChange('this is not a transaction in base64 XDR');
  }
  const { operations } = transaction.innerTransaction ?? transaction;
  const [operation] = operations;
  if (operations.length !== 1 || operation.type !== 'invokeHostFunction' || operation.func.switch().name !== 'hostFunctionTypeInvokeContract') {
    throw new NotAChange('this transaction is not a single contract call');
  }
  const call = operation.func.invokeContract();
  const fn = call.functionName().toString();
  if (!CHANGES.includes(fn)) throw new NotAChange(`this transaction calls ${fn}; only ${CHANGES.join(' and ')} can be previewed`);
  return { account: sdk.Address.fromScAddress(call.contractAddress()).toString(), fn, args: call.args() };
}

/** What `audit` says now and would say after the change. `appears` and `goes` are the problems that differ. */
export async function preview(server, sdk, encoded, { key = null } = {}) {
  const change = changeIn(sdk, encoded);
  const { before, after, id } = await readAfter(server, sdk, change);
  const [now, then] = [audit(before, { key }), audit(after, { key })];
  const missingFrom = (list, others) => list.filter(({ text }) => !others.some((other) => other.text === text));
  return {
    account: change.account, adds: change.fn === 'add_context_rule', id, now, then,
    appears: missingFrom(then.findings, now.findings), goes: missingFrom(now.findings, then.findings),
  };
}
