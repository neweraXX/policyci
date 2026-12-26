#!/usr/bin/env node
import fs from 'node:fs/promises';
import * as sdk from '@stellar/stellar-sdk';
import { audit, describe } from './audit.mjs';
import { ContractError, NotAnAccount, readAccount } from './chain.mjs';
import { NotAChange, preview } from './preview.mjs';

const USAGE = `usage: node live/cli.mjs check <C… account> [--key <hex or G…>] [--json] [--rpc <url>]
       node live/cli.mjs preview <transaction XDR, or a file with it> [--key <hex or G…>] [--json] [--rpc <url>]`;
const EXIT = { CLEAN: 0, PROBLEM: 1, INCOMPLETE: 2, NETWORK: 3 };
// Permission names are chosen by strangers: drop control characters before they reach a terminal.
const plain = (value) => String(value).replace(/\p{Cc}/gu, '');

class UsageError extends Error {}

function parse([command, subject, ...rest]) {
  const options = { command, subject, key: null, json: false, rpc: 'https://soroban-testnet.stellar.org' };
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--json') options.json = true;
    else if (['--key', '--rpc'].includes(rest[i]) && rest[i + 1]) { options[rest[i].slice(2)] = rest[i + 1]; i += 1; } else throw new UsageError(USAGE);
  }
  const usable = command === 'check' ? sdk.StrKey.isValidContract(subject ?? '') : command === 'preview' && subject;
  if (!usable) throw new UsageError(USAGE);
  return { ...options, key: options.key && publicKeyHex(options.key) };
}

function publicKeyHex(key) {
  if (/^[0-9a-f]{64}$/i.test(key)) return key.toLowerCase();
  if (sdk.StrKey.isValidEd25519PublicKey(key)) return sdk.StrKey.decodeEd25519PublicKey(key).toString('hex');
  throw new UsageError('--key must be 64 hex characters or a G… address');
}

const permissionLine = (item) => `  permission ${item.id} "${plain(item.name)}": ${describe(item)}`;

function print({ findings, unknown, keys, permissions, ledgers }) {
  const headline = findings.length ? `${findings.length} problem${findings.length === 1 ? '' : 's'} found` : 'No problem found by these checks';
  console.log(unknown.length ? `${headline}; the check is incomplete` : headline);
  console.log(`Read ${permissions.read} of ${permissions.total} permissions, ledgers ${ledgers.from}-${ledgers.to}`);
  for (const { text, keys: holders } of findings) console.log(`\n! ${text}\n  key ${holders.map((key) => `${key.slice(0, 8)}…`).join(', ')}`);
  for (const text of unknown) console.log(`\n? Not judged: ${plain(text)}`);
  for (const key of keys) {
    console.log(`\nkey ${key.key}`);
    for (const item of key.permissions) console.log(permissionLine(item));
  }
  console.log('\nThis lists what these checks cover, not whether the account is secure. See docs/CHECK.md.');
}

function printPreview({ account, adds, id, appears, goes }) {
  console.log(`This change on testnet would ${adds ? 'add' : 'remove'} permission ${id} ${adds ? 'to' : 'from'} ${account}.`);
  console.log('Only the change was simulated, not the fee, sequence, expiry or signatures of the transaction.');
  for (const { text } of appears) console.log(`+ new problem: ${text}`);
  for (const { text } of goes) console.log(`- no longer a problem: ${text}`);
  console.log(appears.length || goes.length ? '\nAfter that:\n' : 'The problems found stay the same.\n\nAfter that:\n');
}

async function transactionFrom(subject) {
  try { return await fs.readFile(subject, 'utf8'); } catch { return subject; }
}

async function main() {
  const { command, subject, key, json, rpc } = parse(process.argv.slice(2));
  const server = new sdk.rpc.Server(rpc, { allowHttp: true });
  const change = command === 'preview' ? await preview(server, sdk, await transactionFrom(subject), { key }) : null;
  const result = change ? change.then : audit(await readAccount(server, sdk, subject), { key });
  if (key && !result.keys.length) result.unknown.push('this key signs none of the permissions that were read');
  if (json) console.log(JSON.stringify(change ?? result, (_, value) => (typeof value === 'bigint' ? String(value) : value), 2));
  else {
    if (change) printPreview(change);
    print(result);
  }
  if (result.unknown.length) return EXIT.INCOMPLETE;
  return result.findings.length ? EXIT.PROBLEM : EXIT.CLEAN;
}

// A request that was given up on may still hold its connection open, and a CI job would wait for it. So leave, once all is printed.
const leave = (code) => process.stdout.write('', () => process.stderr.write('', () => process.exit(code)));

try { leave(await main()); } catch (error) {
  console.error(plain(error.message));
  leave(error instanceof NotAnAccount || error instanceof UsageError || error instanceof NotAChange || error instanceof ContractError ? EXIT.INCOMPLETE : EXIT.NETWORK);
}
