# Current status

This is the product status at the S12a-lite documentation slice. The detailed
design remains in `ARCHITECTURE.md`; this file keeps internal slice notes out of
the root README.

## Done

- S01 schema and lint foundations.
- S02 offline verifier, mutation checks, and the 41-cell call_guard fixture.
- S03a runner/journal core.
- S04a native-XLM testnet matrix: 4 configurations (A-D) × 4 cases (K1-K4),
  16 stored cells in `evidence/published/token-matrix-results.json`.
- S06 `contracts/call_guard`, including its 18 Rust tests and prebuilt WASM.
- S12a-lite repository front matter and an offline `make demo` for the 16-cell
  S04a snapshot.

## Not done

- Blend protocol cells and on-chain `call_guard` product evidence are not in
  this repository yet.
- The public report, agent harness, and online watch are not complete.
- No mainnet or production deployment is in scope.

## Not checked here

- The stored S04a cells are testnet evidence and are reported as
  `stored_snapshot_only`; this slice does not re-read their ledgers.
- `call_guard` is written by this project and unaudited.
- No outside developer has used or reviewed the product yet; see
  `USER-SIGNAL.md`.
