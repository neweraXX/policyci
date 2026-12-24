// Shared by chain.mjs and attack.mjs: both only ever call read-only RPC methods through this, so a failed
// attempt is always safe to repeat. `request` is a thunk, called fresh on every attempt.
const ATTEMPTS = 3;
// Retry-After can legally be an HTTP-date instead of a number of seconds; `Number()` on a date string is NaN,
// so that form is treated the same as no header at all (the attempt*500ms default) rather than parsed.
const MAX_BACKOFF_MS = 10_000;

// The RPC may say how long to wait (seconds); jitter keeps many browsers hitting a 429 at once from retrying
// in lockstep. Falls back to attempt*500ms when there is no usable Retry-After.
function backoffMs(attempt, error) {
  const retryAfter = Number(error?.response?.headers?.['retry-after']);
  const base = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : attempt * 500;
  return Math.min(base, MAX_BACKOFF_MS) + Math.random() * 200;
}

export async function withRetry(request, { timeoutMs }) {
  for (let attempt = 1; ; attempt += 1) {
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('the network did not answer in time')), timeoutMs); });
    try { return await Promise.race([request(), timeout]); } catch (error) {
      if (attempt === ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, backoffMs(attempt, error)));
    } finally { clearTimeout(timer); }
  }
}
