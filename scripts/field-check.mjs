#!/usr/bin/env node
// Runs the same check (readAccount + audit) that `make check` runs, on accounts we did not make:
// one for every contract that a non-ours account let a second key call.
// Prints totals and writes evidence/published/field-results.json (totals only, never an address: a
// list of open accounts would be a list of targets). The addresses go only to a git-ignored file.
//   NET=1 scripts/noderun.sh node scripts/field-check.mjs
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import * as sdk from '@stellar/stellar-sdk';
import { audit } from '../live/audit.mjs';
import { ContractError, NotAnAccount, readAccount } from '../live/chain.mjs';
import { strangersPermissions } from './strangers.mjs';

const PARALLEL = 3;
const RAW_FILE = new URL('../field-raw.json', import.meta.url); // git-ignored; the only place addresses are written
const digest = (text) => crypto.createHash('sha256').update(text).digest('hex');
/** The same sentence for every account: without numbers and addresses. */
const general = (text) => text.replace(/\b[CG][A-Z2-7]{55}\b/g, 'C…').replace(/\b\d+\b/g, 'N');
const tally = (items) => Object.fromEntries([...items.reduce((count, item) => count.set(item, (count.get(item) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1]));
// A read error we expected (the account is gone, is not an account, or the network faltered); anything else is a bug.
// A JS runtime bug (a null property, a wrong argument) throws TypeError/ReferenceError/RangeError, never these; excluding
// those keeps a real bug from being filed away just because its message happens to contain a word like "fetch".
const isRuntimeBug = (error) => error instanceof TypeError || error instanceof ReferenceError || error instanceof RangeError;
// The exact message an SDK or network failure throws varies, so this stays a word match; what keeps a real bug from
// hiding behind it is the isRuntimeBug check above, since a bug throws one of those three built-in error types.
const expected = (error) => !isRuntimeBug(error) && (error instanceof NotAnAccount || error instanceof ContractError
  || /network|did not answer|timed out|fetch|rpc http|rpc error|horizon|getLedgerEntries|simulat/i.test(error.message));

const { ledgers, delegated } = await strangersPermissions();
const accountsOf = (rules) => [...new Set(rules.map(({ account }) => account))];
const byContract = Map.groupBy(delegated, ({ target }) => target);
// One account per contract, picked by the hash of its address so none of the choosing is ours; both the
// contract order and the account are decided by the hash, so the same ledgers always give the same sample.
const picked = new Map();
for (const target of [...byContract.keys()].sort()) {
  const accounts = accountsOf(byContract.get(target));
  const account = [...accounts].sort((a, b) => digest(a).localeCompare(digest(b)))[0];
  if (!picked.has(account)) picked.set(account, { account, target, accounts_on_this_contract: accounts.length });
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
    } catch (error) {
      if (!expected(error)) throw error; // a bug must not be filed away as a survey result
      checked.push({ ...item, error: error.message });
    }
  }
}));

const read = checked.filter(({ error }) => !error);
if (!read.length) throw new Error('not one account could be read; refusing to publish an empty survey');
const complete = read.filter(({ unknown }) => !unknown.length);
const seconds = read.map((item) => item.seconds).sort((a, b) => a - b);
const median = (xs) => (xs.length % 2 ? xs[(xs.length - 1) / 2] : (xs[xs.length / 2 - 1] + xs[xs.length / 2]) / 2);
const round = (value) => Number(value.toFixed(1));
await fs.writeFile(RAW_FILE, JSON.stringify(checked, null, 1), { mode: 0o600 });
await fs.chmod(RAW_FILE, 0o600); // writeFile's mode only applies to a file it creates; force it narrow either way
const summary = {
  date: new Date().toISOString().slice(0, 10),
  method: 'ran the same check (live/chain.mjs readAccount + live/audit.mjs audit) on one account per contract that a non-ours account delegated a CallContract permission to, picked by sha256 of the address',
  note: 'totals only, no addresses: a list of open accounts would be a list of targets',
  network: 'testnet', ledgers, contracts: byContract.size, accounts_tried: checked.length, answered: read.length,
  complete_answer: complete.length, complete_with_a_problem: complete.filter(({ findings }) => findings.length).length,
  incomplete: read.length - complete.length, incomplete_but_already_shows_a_problem: read.filter(({ unknown, findings }) => unknown.length && findings.length).length,
  failed: tally(checked.filter(({ error }) => error).map(({ error }) => general(error))),
  problems: tally(read.flatMap(({ findings }) => [...new Set(findings.map(({ id }) => id))])),
  why_incomplete: tally(read.flatMap(({ unknown }) => [...new Set(unknown.map(general))])),
  seconds_per_account: { median: round(median(seconds)), slowest_tenth: round(seconds[Math.floor((seconds.length - 1) * 0.9)]) },
};
await fs.writeFile(new URL('../evidence/published/field-results.json', import.meta.url), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify(summary, null, 2));
