# Current status

## Done

- Schemas and lint; offline and online verifier with a test for each way we could think of to forge the published files.
- Token matrix: configurations A-D × cases K1-K4, 16 cells.
- `contracts/call_guard` with 24 Rust tests; `make build-contract` rebuilds the published WASM.
- Blend matrix: P0/P1/P2 × cases K1-K5, 15 cells.
- Blend extra: several requests in one call, rule bypass and repeated cost measurements, 28 cells.
- Public report page, built only from verified cells.
- `make demo`, `make verify-online` over all 59 published cells; both workflows run on GitHub (`ci` on push, `watch` daily).

## Not done

- An agent driving the delegate key.
- A guided setup for protecting an existing account.
- No mainnet or production deployment is in scope.

## Known gaps

- Balances before and after a call are stored values; the verifier does not re-read past state from the network.
- The delegate has no BLND trustline, so its BLND balance is not recorded; the claim-redirect case shows no measured harm.
- `call_guard` is unaudited.
- No outside developer has used or reviewed this yet; see `USER-SIGNAL.md`.
