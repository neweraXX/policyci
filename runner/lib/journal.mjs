import fs from 'node:fs/promises';
import path from 'node:path';

export const JOURNAL_STATES = Object.freeze({ PENDING: 'PENDING', SUBMITTED: 'SUBMITTED', CONFIRMED: 'CONFIRMED', UNKNOWN: 'UNKNOWN' });

export async function appendJournal(file, entry) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.appendFile(file, `${JSON.stringify(entry)}\n`);
}

export async function readJournal(file) {
  try {
    const text = await fs.readFile(file, 'utf8');
    return text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

export async function journalBeforeBroadcast({ file, hash, nonce, expiresLedger, caseId, configId, now = new Date().toISOString() }) {
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) throw new Error('journal requires the final transaction hash before broadcast');
  if (!Number.isInteger(nonce) || !Number.isInteger(expiresLedger)) throw new Error('journal requires integer nonce and expiresLedger');
  const entry = { case_id: caseId, config_id: configId, hash, nonce, expires_ledger: expiresLedger, state: JOURNAL_STATES.PENDING, at: now };
  await appendJournal(file, entry);
  return entry;
}

export async function journalState({ file, pending, state, result = null, now = new Date().toISOString() }) {
  const entry = { ...pending, state, at: now };
  if (result) entry.result = result;
  await appendJournal(file, entry);
  return entry;
}

export function isRetryableBeforeSubmit(error) {
  const text = `${error?.message || error}`.toLowerCase();
  return error?.status === 429 || error?.code === 429 || /429|preflight|queue full|try again|timeout|temporar/.test(text);
}

export async function retryBeforeSubmit(operation, { attempts = 3, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), onRetry = () => {} } = {}) {
  let last;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try { return await operation(attempt); } catch (error) {
      last = error;
      if (attempt === attempts || !isRetryableBeforeSubmit(error)) throw error;
      const delay = 100 * (2 ** (attempt - 1));
      onRetry({ attempt, delay, error });
      await sleep(delay);
    }
  }
  throw last;
}

export async function resolveAfterSubmit({ rpc, pending, now = () => new Date(), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), maxPolls = 30 }) {
  for (let attempt = 0; attempt < maxPolls; attempt += 1) {
    let result;
    try { result = await rpc.getTransaction(pending.hash); } catch (error) { result = null; }
    if (result && ['SUCCESS', 'FAILED'].includes(result.status)) return { state: JOURNAL_STATES.CONFIRMED, result };
    const latest = await rpc.getLatestLedger();
    if (Number.isInteger(latest?.oldestLedger) && latest.oldestLedger > pending.expires_ledger) {
      return { state: JOURNAL_STATES.UNKNOWN, result: { reason: 'auth_expired_before_confirmation', latestLedger: latest } };
    }
    await sleep(Math.min(1000 * (attempt + 1), 5000));
  }
  const latest = await rpc.getLatestLedger();
  if (Number.isInteger(latest?.oldestLedger) && latest.oldestLedger > pending.expires_ledger) return { state: JOURNAL_STATES.UNKNOWN, result: { reason: 'auth_expired_before_confirmation', latestLedger: latest } };
  return { state: JOURNAL_STATES.UNKNOWN, result: { reason: 'confirmation_poll_exhausted', latestLedger: latest } };
}
