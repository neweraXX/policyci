# Evidence

**Current state (S01): there is no evidence.** No transaction has been produced by this repository.

How evidence will be recorded (contract: [SCHEMA.md](SCHEMA.md)):

| Provenance | Meaning | Strength |
|---|---|---|
| `direct` | the verifier re-read the transaction from Horizon (status, hash, envelope) and, while still retained, RPC (error code in the diagnostic events of that transaction) | independent re-check |
| `stored_snapshot_only` | only our stored capture exists (RPC retention passed); a checksum of our own file proves nothing about the network | not independent |
| `unreadable` | neither re-check nor snapshot is available | no claim |

Rules:
- Execution status (SUCCESS / FAILED / UNKNOWN / PENDING) is recorded separately from the evaluation label.
- A policy is credited with a block only when the transaction FAILED, the error code comes from that policy contract in that transaction's own events, and a successful same-signer control exists.
- A leak is claimed only with measured before/after state (balances, Blend position, recipient balance), never from SUCCESS alone.
- Testnet transactions leave RPC retention after about seven days; the re-check uses `oldestLedger`, not age.

Evidence files will live in `evidence/` (S03 onward).
