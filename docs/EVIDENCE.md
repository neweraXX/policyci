# How evidence is recorded and judged

Published evidence is three files: [`token-matrix-results.json`](../evidence/published/token-matrix-results.json) (16 cells), [`blend-matrix-results.json`](../evidence/published/blend-matrix-results.json) (15 cells) and [`blend-extra-results.json`](../evidence/published/blend-extra-results.json) (28 cells). Field definitions and experiment plans are in [SCHEMA.md](SCHEMA.md) and `configs/experiments.json`.

## From prediction to label

1. The expected label, error code and intent of each cell are in `configs/experiments.json`. The runner refuses to start without a commit that already contains them, and writes that commit into every cell.
2. The runner writes the final transaction hash, nonce and expiry ledger to a journal before broadcasting. It polls that hash only; a timeout never creates a replacement transaction.
3. It saves the envelope, result metadata and diagnostic events, plus state before and after the call.
4. The label is derived from the outcome, never copied from the prediction. A cell that differs from its prediction is reported as different.

## What counts

- **Blocked by a policy**: the transaction FAILED, the first contract `ScError` names a policy that appears in the event-derived `policiesRun`, and a same-account, same-verifier, same-public-key SUCCESS control uses the same rule ID. The control fields are not trusted.
- **Leaked**: diagnostic SAC transfers (or Blend transfers emitted by SAC) are positive and agree with the measured state delta. SUCCESS alone is not a leak.
- **Guard bypassed** (`rule_bypass`): the identical call, same account and same signing key was blocked by policy under a different rule and succeeded with a positive transfer.
- **Not a result**: network failures, and the rate limiter running out of calls (`#3231`), are infrastructure errors.

## How strong each check is

| Provenance | Meaning |
|---|---|
| `direct` | `make verify-online` re-read the transaction from Horizon (status, hash, ledger, envelope) and from Soroban RPC (diagnostic events) |
| `stored_snapshot_only` | only the saved capture was read. This proves the file is consistent, not that the network agrees |
| `unreadable` | the saved data could not be decoded; no claim is made |

Soroban RPC drops old transactions, usually after about a week. After that, Horizon still confirms status, hash, ledger and envelope, but the events exist only in the saved capture.

## What tampering the verifier catches

| Change to the file | Caught by |
|---|---|
| envelope byte or transaction hash | XDR decoding and recomputed Stellar hash |
| recipient, arguments or rule ID | the decoded call and its authorization entry |
| events, wholly or partly from another transaction | the first event must repeat the envelope's call, and the authorization in the events must equal the envelope's, signature included |
| error code, or which policy rejected the call | the first decoded `ScError` and event-derived policy calls |
| ledger | the ledger saved with the RPC capture |
| before/after state or transfer amount | the recipient's saved balance change must equal the token transfers in the events |
| cells dropped, added or relabelled | `configs/experiments.json` lists every cell, its intent and its expected result |
| a control that failed, used another key or passed under another rule | the control's own transaction |

These cases are tests in [`verify/test/attacks.test.mjs`](../verify/test/attacks.test.mjs).

What it cannot catch offline: a file whose saved events were invented together with everything else. `make verify-online` reads the events from the network while the RPC still has them.
