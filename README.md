# policyci

**policyci tests what a smart-account permission really allows, by sending the attack to Stellar testnet and recording what happened.** It is for developers and reviewers who give a bot or agent limited access to an OpenZeppelin smart account.

## Result

An account lets a bot call a Blend lending pool so it can claim rewards. Can the bot also take the collateral?

| The bot tries to | P0: only a limit on the number of calls | P1: P0 + `call_guard`, which allows only `claim` |
|---|---|---|
| claim rewards for the account (allowed) | passes [`1cd4ce55`](https://stellar.expert/explorer/testnet/tx/1cd4ce551c8ad275da17b6bf8e4791dae3f012de38b6ba4871dc5605c3f9290c) | passes [`510521cf`](https://stellar.expert/explorer/testnet/tx/510521cfe9599f01f8edd04940abe10e42b33c561044a8bae273b33cd34294b8) |
| **withdraw collateral to the bot's address** | **leaks 1 XLM** [`d0f8b89a`](https://stellar.expert/explorer/testnet/tx/d0f8b89a9b4250fb82352e50a17b345cda2dc95285a238e7a609b0333fb604fd) | **blocked, `#3304`** [`9a3e405a`](https://stellar.expert/explorer/testnet/tx/9a3e405a8317f6f2c23e7e884f5bd348e3302511cc1c8731ada98c397cc426c7) |
| claim rewards to the bot's address | passes, no theft measured¹ [`69f04e62`](https://stellar.expert/explorer/testnet/tx/69f04e62d49e9825f8435d38cc1412c833ac8d3d04ac077015ccf3427c371718) | blocked, `#3306` [`87102e88`](https://stellar.expert/explorer/testnet/tx/87102e888fd423f030dc8b84b6738e5e78e619d26af5e6b56193b285e43b968e) |

The same results as a page: [neweraxx.github.io/policyci](https://neweraxx.github.io/policyci/).

Each link is a real transaction. `call_guard` is a policy contract written in this repo ([source](contracts/call_guard)); the error codes are its own.

¹ The bot has no trustline for the reward token, so its reward balance could not be recorded.

The claim calls passed, but the pool returned 0 rewards. They show that the permission lets the call through, not that rewards arrived.

## Check it yourself

Needs Docker, `make` and `git`.

```bash
make build          # once, needs network
make demo           # offline: checks the 51 saved transactions, prints the matrices
make verify-online  # re-reads the same 51 transactions from Horizon and Soroban RPC
```

`make demo` ends with `VERIFIED 51/51 stored cells`. It sends nothing. It decodes each saved transaction, recomputes its hash and works out the label again; it exits non-zero if anything disagrees.

## What is in the 51 transactions

| Matrix | Size | What it shows | Data |
|---|---|---|---|
| Blend | 3 configurations × 5 cases, ledgers 6383149-6383205 | the table above, plus P2, which also allows withdrawal to the account itself | [json](evidence/published/blend-matrix-results.json) |
| Blend, harder calls | 20 cells, ledgers 6384055-6384139 | two requests in one call: the guard reads each one and still blocks the borrow (`#3307`) and the theft (`#3304`, `#3306`); the bypass described under Limits; three repeats each to measure cost | [json](evidence/published/blend-extra-results.json) |
| Token | 4 configurations × 4 cases, ledgers 6383128-6383217 | a spending limit alone still lets 20 XLM go to an attacker; adding a recipient guard blocks it (`#3245`) | [json](evidence/published/token-matrix-results.json) |

The expected label of every cell was committed before the run; each cell names that commit. A block counts for a policy only if that policy's contract emitted the error in that transaction, and an allowed call succeeded under the same configuration.

## Limits

- `call_guard` is **unaudited**. It checks the function name, pinned address arguments and Blend request types. It does not check amounts or the token inside a request (so P2 lets the bot withdraw any amount to the account), and it does not support muxed addresses.
- A rule guards only calls made through that rule. If the same signer also has an unguarded rule, the guard is bypassed. We tested this: the call blocked under P1 [`cefbad18`](https://stellar.expert/explorer/testnet/tx/cefbad18f252ac56c1a24771cefa0a3a994250656b99004cc8ad884c51e4d88d) took 1 XLM when the bot named the P0 rule instead [`ae9499ae`](https://stellar.expert/explorer/testnet/tx/ae9499aeba68abf6835d41f9833b3abffd0f98a54641c4cad89a6f6fb6f1c4f7).
- In this run all three Blend permissions sat on one test account, so the bot still had the unguarded one available.
- Cost: the guard adds about 14-16% simulated CPU per call (median of 3; one claim and one withdrawal). The CPU number comes from our simulation, and the verifier cannot re-read it from the ledger.
- Testnet only. No outside developer has reviewed or used this yet.
- `make demo` proves only that the saved evidence is consistent. `make verify-online` confirms each transaction's status, hash, ledger and call on the network, and its events while the RPC still keeps them (about a week). Balances before and after a call are our own saved measurements.
- The verifier compares the fee payer of the two calls, not the bot key inside the authorization. The runner uses one bot key per account.

## What is new, and what is not

The collateral case and the idea of a call guard (function allowlist, pinned arguments) are not ours: Policywright described both, with a testnet transaction, in [OpenZeppelin/stellar-contracts#1016](https://github.com/OpenZeppelin/stellar-contracts/issues/1016).

This repo adds:

- a working guard, which also checks the request types inside Blend's `submit` call; #1016 lists that as not covered. In configuration P2 the bot may withdraw to the account but borrowing is blocked (`#3307`);
- the same calls sent with and without the guard, so the difference is measured on the ledger;
- a verifier that anyone can rerun.

## Repository

| Path | Contents |
|---|---|
| [`contracts/call_guard`](contracts/call_guard) | the policy (Rust, 24 tests; run by `make test-contract`) |
| [`runner`](runner) | creates accounts, installs policies, sends the cases to testnet |
| [`verify`](verify) | offline and online verifier, classifier, lint, tests |
| [`configs`](configs), [`schema`](schema) | permission configurations and data formats |
| [`evidence/published`](evidence/published) | the 51 published cells |
| [`docs`](docs) | [data format](docs/SCHEMA.md), [how evidence is judged](docs/EVIDENCE.md), [status](docs/STATUS.md) |

Other commands: `make test`, `make test-contract`, `make build-contract`, `make lint`, `make verify`, `make clean-clone-check`. The contract targets fetch Rust dependencies on their first run and need network access. To make new evidence, commit first, then run
`NET=1 scripts/noderun.sh node runner/cli.mjs run-blend --out evidence/blend-matrix.json` (about 5 minutes, free testnet funds).

MIT, see [LICENSE](LICENSE).
