import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { journalBeforeBroadcast, readJournal, resolveAfterSubmit, retryBeforeSubmit, JOURNAL_STATES } from '../lib/journal.mjs';

async function tempJournal() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'policyci-journal-'));
  return path.join(dir, 'journal.jsonl');
}

test('PENDING is written before a submit and preserves the final hash/nonce/expiry', async () => {
  const file = await tempJournal();
  const pending = await journalBeforeBroadcast({ file, hash: 'a'.repeat(64), nonce: 44, expiresLedger: 99, caseId: 'K1', configId: 'A', now: '2026-12-21T00:00:00Z' });
  assert.equal(pending.state, JOURNAL_STATES.PENDING);
  assert.deepEqual((await readJournal(file))[0], pending);
});

test('post-submit timeout looks up the exact hash until it is found', async () => {
  const seen = [];
  let calls = 0;
  const result = await resolveAfterSubmit({
    pending: { hash: 'b'.repeat(64), expires_ledger: 200 },
    rpc: { getTransaction: async (hash) => { seen.push(hash); calls += 1; return calls === 2 ? { status: 'SUCCESS', ledger: 123 } : { status: 'NOT_FOUND' }; }, getLatestLedger: async () => ({ oldestLedger: 1, sequence: 123 }) },
    sleep: async () => {},
    maxPolls: 3,
  });
  assert.equal(result.state, JOURNAL_STATES.CONFIRMED);
  assert.deepEqual(seen, ['b'.repeat(64), 'b'.repeat(64)]);
});

test('post-submit timeout becomes UNKNOWN after auth retention expires', async () => {
  let calls = 0;
  const result = await resolveAfterSubmit({
    pending: { hash: 'c'.repeat(64), expires_ledger: 20 },
    rpc: { getTransaction: async () => { calls += 1; return { status: 'NOT_FOUND' }; }, getLatestLedger: async () => ({ oldestLedger: 21, sequence: 30 }) },
    sleep: async () => {},
    maxPolls: 3,
  });
  assert.equal(result.state, JOURNAL_STATES.UNKNOWN);
  assert.equal(calls, 1);
});

test('429/preflight retries are limited before submit; no submit retry is hidden here', async () => {
  let calls = 0;
  const delays = [];
  const value = await retryBeforeSubmit(async () => {
    calls += 1;
    if (calls < 3) throw Object.assign(new Error('preflight queue full'), { status: 429 });
    return 'ready';
  }, { sleep: async (ms) => delays.push(ms) });
  assert.equal(value, 'ready');
  assert.equal(calls, 3);
  assert.deepEqual(delays, [100, 200]);
  await assert.rejects(() => retryBeforeSubmit(async () => { throw Object.assign(new Error('429'), { status: 429 }); }, { attempts: 3, sleep: async () => {} }), /429/);
});
