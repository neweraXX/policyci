# Evidence

**Current state (S03a review):** `verify/testdata/results.json` remains the 41-cell S02 stored fixture. The S03a runner writes `evidence/journal.jsonl` (gitignored) before every broadcast, but has not yet produced an accepted `evidence/results.json`: testnet setup reaches WASM upload, then the prebuilt account constructor returns `InvalidAction` while policy installation reads an uninitialized account instance. This is not reported as a policy block.

`spike-matrix/results.json` has 32 real rows, but supplies no envelope/auth entry or capture RPC response. The converter can retain them as `results-matrix.json` with `UNKNOWN/unreadable`; it does not invent terminal evidence. Therefore the 10 XLM legit rows (A-D K1) are documented as non-derivable from that source, not silently promoted to `legit_ok`.

How evidence will be recorded (contract: [SCHEMA.md](SCHEMA.md)):

| Provenance | Meaning | Strength |
|---|---|---|
| `direct` | the verifier re-read the transaction from Horizon (status, hash, ledger, envelope) and, while still retained, RPC (diagnostic events of that transaction) | independent re-check |
| `stored_snapshot_only` | only our stored capture exists (RPC retention passed); a checksum of our own file proves nothing about the network | not independent |
| `unreadable` | the required saved data cannot be decoded/read | no claim |

`result` is separate from provenance: a readable snapshot with a mismatch is `result: mismatch, provenance: stored_snapshot_only`; `unreadable` is reserved for unavailable/undecodable data.

Rules:
- Execution status (SUCCESS / FAILED / UNKNOWN / PENDING) is recorded separately from the evaluation label.
- A policy is credited with a block only when the transaction FAILED, the error code comes from that policy contract in that transaction's own events, and a successful same-signer control exists.
- A leak is claimed only with measured before/after state (balances, Blend position, recipient balance), never from SUCCESS alone.
- RPC HTTP/network failure is `rpc_unreachable`/infrastructure (exit 3), never silently treated as retention expiry. `NOT_FOUND` is `expired` only when the transaction ledger is below the RPC's current `oldestLedger`; otherwise it is a mismatch/unreadable result.
- Testnet transactions leave RPC retention according to the node's current boundary; the re-check uses `oldestLedger`, not a hard-coded age.
- The report's claims SHA-256 detects changes to the stored cell but is not independent network confirmation.

Mutation coverage:

| Mutation | Independent check | Checksum needed? |
|---|---|---|
| envelope byte / envelope hash | XDR decode or recomputed Stellar hash | no |
| recipient or args, even after checksum recomputation | decoded `invokeHostFunction` call | no |
| rule ID when present in auth entry | decoded auth invocation; absent IDs remain unclaimed | no |
| capture event byte | diagnostic XDR decode/chain/origin | no |
| execution/capture ledger | saved RPC ledger equality | no |
| stored-only claim fields | claims digest | only as a secondary signal |

Evidence files will live in `evidence/` (S03 onward).

The S03a journal records the final transaction hash, authorization nonce, expiry ledger, and `PENDING` before submission. After submission, polling always uses that same hash; a timeout does not create a replacement transaction. A raw JSON-RPC read is used for `getTransaction` because the pinned SDK parser rejects the current protocol-v30 response union before the saved XDR fields can be captured.
