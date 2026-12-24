#!/usr/bin/env node
// Runs `make check` on accounts we did not make: one for every contract that strangers let a second key call.
// Prints totals and never an address: a list of open accounts would be a list of targets.
//   NET=1 scripts/noderun.sh node scripts/field-check.mjs          a few minutes
//   ... field-check.mjs <file>                                     also writes the addresses, for a private look
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import * as sdk from '@stellar/stellar-sdk';
import { audit } from '../live/audit.mjs';
import { readAccount } from '../live/chain.mjs';
import { strangersPermissions } from './strangers.mjs';

const PARALLEL = 3;
const digest = (text) => crypto.createHash('sha256').update(text).digest('hex');
/** The same sentence for every account: without numbers and addresses. */
const general = (text) => text.replace(/\b[CG][A-Z2-7]{55}\b/g, 'C…').replace(/\b\d+\b/g, 'N');
const tally = (items) => Object.fromEntries([...items.reduce((count, item) => count.set(item, (count.get(item) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1]));

const { ledgers, delegated } = await strangersPermissions();
const byContract = Map.groupBy(delegated, ({ target }) => target);
// The account is picked by the hash of its address, so nobody chose the easy ones.
const picked = new Map();
for (const [target, rules] of byContract) {
  const accounts = [...new Set(rules.map(({ account }) => account))].sort((a, b) => digest(a).localeCompare(digest(b)));
  const account = accounts.find((item) => !picked.has(item));
  if (account) picked.set(account, { account, target, accounts_on_this_contract: accounts.length });
}

const server = new sdk.rpc.Server('https://soroban-testnet.stellar.org');
const checked = [];
const queue = picked.values();
await Promise.all(Array.from({ length: PARALLEL }, async () => {
  for (const item of queue) {
    const start = performance.now();
    try {
      const { findings, unknown, permissions } = audit(await readAccount(server, sdk, item.account), { key: null });
      checked.push({ ...item, seconds: (performance.now() - start) / 1000, permissions: permissions.read, findings: findings.map(({ id, text }) => ({ id, text })), unknown });
    } catch (error) { checked.push({ ...item, error: error.message }); }
  }
}));

const read = checked.filter(({ error }) => !error);
const complete = read.filter(({ unknown }) => !unknown.length);
const seconds = read.map((item) => item.seconds).sort((a, b) => a - b);
const at = (share) => Number(seconds[Math.floor((seconds.length - 1) * share)]?.toFixed(1));
if (process.argv[2]) await fs.writeFile(process.argv[2], JSON.stringify(checked, null, 1));
const summary = {
  date: new Date().toISOString().slice(0, 10),
  method: 'ran `node live/cli.mjs check` on one account per contract that a non-ours account delegated a CallContract permission to, picked by sha256 of the address',
  note: 'totals only, no addresses: a list of open accounts would be a list of targets',
  network: 'testnet', ledgers, contracts: byContract.size, accounts_checked: checked.length,
  complete_answer: complete.length, complete_with_a_problem: complete.filter(({ findings }) => findings.length).length,
  incomplete: read.length - complete.length, incomplete_but_already_shows_a_problem: read.filter(({ unknown, findings }) => unknown.length && findings.length).length,
  failed: tally(checked.filter(({ error }) => error).map(({ error }) => general(error))),
  problems: tally(read.flatMap(({ findings }) => [...new Set(findings.map(({ id }) => id))])),
  why_incomplete: tally(read.flatMap(({ unknown }) => [...new Set(unknown.map(general))])),
  seconds_per_account: { median: at(0.5), slowest_tenth: at(0.9) },
};
await fs.writeFile(new URL('../evidence/published/field-results.json', import.meta.url), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify(summary, null, 2));
