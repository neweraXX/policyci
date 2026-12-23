# How evidence is recorded and judged

Published evidence is three files: [`token-matrix-results.json`](../evidence/published/token-matrix-results.json) (16 cells), [`blend-matrix-results.json`](../evidence/published/blend-matrix-results.json) (15 cells) and [`blend-extra-results.json`](../evidence/published/blend-extra-results.json) (28 cells). The `two-accounts` plan adds a 12-cell testnet experiment for separate open, guarded, joint and joint-rate accounts; its official published ledger numbers are not recorded yet. Field definitions and experiment plans are in [SCHEMA.md](SCHEMA.md) and `configs/experiments.json`.

## From prediction to label

1. The expected label, error code, intent and call of each cell are in `configs/experiments.json`. For the runs published so far, the exact call and the policy code hashes were added to that file after the run: they are checks, not predictions. `make verify` prints which fields came later. The runner refuses to start without a commit that already contains the predictions, and writes that commit into every cell.
2. The runner writes the final transaction hash, nonce and expiry ledger to a journal before broadcasting. It polls that hash only; a timeout never creates a replacement transaction.
3. It saves the envelope, result metadata and diagnostic events, plus state before and after the call.
4. The label is derived from the outcome, never copied from the prediction. A cell that differs from its prediction is reported as different.

## What counts

- **Blocked by a policy**: the transaction FAILED, the first contract `ScError` names a policy that appears in the event-derived `policiesRun`, and a same-account, same-verifier, same-public-key SUCCESS control uses the same rule ID. The control fields are not trusted.
- **Leaked**: diagnostic transfers from the planned XLM SAC, from the account or Blend pool as applicable, are positive and agree with the measured state delta. SUCCESS alone is not a leak.
- **Guard bypassed** (`rule_bypass`): the identical call, same account and same signing key was blocked by policy under a different rule and succeeded with a positive transfer.
- **Not a result**: network failures are infrastructure errors. There is no separate verifier branch for `#3231`; it is checked through the normal failed-transaction evidence.

## How strong each check is

| Provenance | Meaning |
|---|---|
| `direct` | `make verify-online` re-read the transaction from Horizon (status, hash, ledger, envelope) and from Soroban RPC (diagnostic events) |
| `stored_snapshot_only` | only the saved capture was read. This proves the file is consistent, not that the network agrees |
| `unreadable` | the saved data could not be decoded; no claim is made |

Soroban RPC drops old transactions, usually after about a week. After that, Horizon still confirms status, hash, ledger and envelope, but the events exist only in the saved capture.

Online verification first collects facts for every cell, then checks all cells against one shared context. This keeps expired controls usable and rejects a control that points to itself. A saved snapshot remains a consistency check, not a new network observation.

## What tampering the verifier catches

| Change to the file | Caught by |
|---|---|
| envelope byte or transaction hash | XDR decoding and recomputed Stellar hash |
| recipient, arguments or rule ID | the decoded call and its authorization entry |
| two real transactions trading places | each cell's call, account, key, permission and number of policies must match `configs/experiments.json`, and cells planned under one permission must have used the same one |
| events, wholly or partly from another transaction | the first event must repeat the envelope's call, and the authorization in the events must equal the envelope's, signature included |
| error code, or which policy rejected the call | the first decoded `ScError` and event-derived policy calls |
| ledger | the ledger saved with the RPC capture |
| before/after state or transfer amount | in cells that claim stolen money, the recipient's saved balance change must equal the XLM transfers in the events; other saved balances are not checked |
| cells dropped, added or relabelled | `configs/experiments.json` lists every cell, its intent and its expected result |
| a control that failed, used another key or passed under another rule | the control's own transaction |

These cases are tests in [`verify/test/attacks.test.mjs`](../verify/test/attacks.test.mjs).

`make verify-online` also catches, with tests in [`online.test.mjs`](../verify/test/online.test.mjs): saved events or an envelope that differ from the network in any byte (the RPC's own timer excepted), a fee that differs from Horizon, a policy contract running other code than the plan names (this is what tells configurations A and B apart), and a prediction commit dated after the transaction. Commit dates come from git, which is not a trusted clock.

What it cannot catch offline: a file whose saved events were invented together with everything else. `make verify-online` reads the events and envelope from the network while the RPC still has them. Prediction ordering uses the git commit timestamp as a heuristic; git is not a trusted wall clock.
