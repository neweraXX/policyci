# Current status

## Done

- Schemas and lint; offline and online verifier with a test for each way we could think of to forge the published files.
- Token matrix: configurations A-D × cases K1-K4, 16 cells.
- `contracts/call_guard` with 24 Rust tests; `make build-contract` rebuilds the published WASM.
- Blend matrix: P0/P1/P2 × cases K1-K5, 15 cells.
- Blend extra: several requests in one call, rule bypass and repeated cost measurements, 28 cells.
- Two accounts: one bot key on an open, a guarded and a two-signer account, 12 cells, with real reward theft.
- `make check`: reads and judges the permissions of OpenZeppelin accounts on testnet, for the builds listed in [CHECK.md](CHECK.md).
- `make preview`: the same answer for a permission change that is not signed yet.
- Two stories played for real, each on its own testnet account, and re-read by `make verify-online`: one signature that opens a guarded account (first page, 5 transactions), and the Protect guide (6 transactions).
- A GitHub Action (`action.yml`) that stops a permission change in a pull request, run on every push here in `permission-gate`.
- Website tests in Chromium, also in CI.
- Website: five bot calls on two accounts, recorded and live; the same check for your own account, for all keys or the bot's; the evidence; a guide to a guarded permission.
- A small language model playing the bot, with and without the guard: 24 runs, simulated only ([notes and limits](../live/agent-replay-README.md)).
- `make demo`, `make verify-online` over all 71 published cells; both workflows run on GitHub (`ci` on push, `watch` daily).

## Not done

- An agent that holds the key and sends its own transactions; the model's calls are only simulated.
- No mainnet or production deployment is in scope. The page and the command can read mainnet accounts.

## Known gaps

- Balances before and after a call are stored values; the verifier does not re-read past state from the network.
- In the two older Blend files the bot could not hold BLND, so their claim-redirect cases show no measured harm. `two-accounts` measures it.
- `call_guard` is unaudited.
- No outside developer has used or reviewed this yet; see `USER-SIGNAL.md`.
