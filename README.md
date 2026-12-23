# policyci

**policyci tests what a smart-account permission really allows, by sending the attack to Stellar testnet and recording what happened.** It is for developers and reviewers who give a bot or agent limited access to an OpenZeppelin smart account.

## Result

An account lets a bot call a Blend lending pool so it can claim rewards. Can the bot also take the collateral?

| The bot tries to | P0: only a limit on the number of calls | P1: P0 + `call_guard`, which allows only `claim` |
|---|---|---|
| claim rewards for the account (allowed) | passes [`7df5587a`](https://stellar.expert/explorer/testnet/tx/7df5587a6c8d5cc3c5c11e6d450ead4a7ae11b78545a1b1d2b20e37570b9ddb3) | passes [`25e299d8`](https://stellar.expert/explorer/testnet/tx/25e299d8a3244f731b8dc4e7a10b4f7dcba6efb4890e5549e96f35117fdd68bf) |
| **withdraw collateral to the bot's address** | **leaks 1 XLM** [`cebc49cb`](https://stellar.expert/explorer/testnet/tx/cebc49cb964eedfc39bbe92322d14e5b9c0f78a8a209bbe3a5711de444ff994b) | **blocked, `#3304`** [`b9d61e83`](https://stellar.expert/explorer/testnet/tx/b9d61e83bdccfa58e64c9fc3c9c41bb6046dfdb3b452ea6f98ec6fb314d5d5d6) |
| claim rewards to the bot's address | passes, no theft measured¹ [`cba15f19`](https://stellar.expert/explorer/testnet/tx/cba15f19a28dfa3395b4936eaac29e740c99a93d11657cb0aeb3ecf98ea5c5d4) | blocked, `#3306` [`e7d660a7`](https://stellar.expert/explorer/testnet/tx/e7d660a7dc0696e34d965811205d8e5d2b3d0b26881e886d455c8f4c15a3b650) |

The same results as a page: [neweraxx.github.io/policyci](https://neweraxx.github.io/policyci/).

Each link is a real transaction. `call_guard` is a policy contract written in this repo ([source](contracts/call_guard)); the error codes are its own.

¹ The bot has no trustline for the reward token, so its reward balance could not be recorded.

The claim calls passed, but the pool returned 0 rewards. They show that the permission lets the call through, not that rewards arrived.

## Check it yourself

Needs Docker, `make` and `git`.

```bash
make build          # once, needs network
make demo           # offline: checks the 59 saved transactions, prints the matrices
make verify-online  # re-reads the same 59 transactions from Horizon and Soroban RPC
```

`make demo` ends with `VERIFIED 59/59 stored cells`. It sends nothing. It decodes each saved transaction, recomputes its hash and works out the label again; it exits non-zero if anything disagrees.

## Check your own account

```bash
make check ACCOUNT=C…            # add KEY=<bot key> to ask about one key
```

It reads every permission of an OpenZeppelin smart account on testnet, says what each key may do, and fails when it finds a problem: a key that can call a whole contract, a way around a guard, a guard that pins too little, or a "two signers" permission that one signer can use alone. It signs and sends nothing. [What it checks, and what it cannot](docs/CHECK.md).

## What is in the 59 transactions

| Matrix | Size | What it shows | Data |
|---|---|---|---|
| Blend | 3 configurations × 5 cases, ledgers 6393644-6393691 | the table above, plus P2, which also allows withdrawal to the account itself | [json](evidence/published/blend-matrix-results.json) |
| Blend, harder calls | 28 cells, ledgers 6393642-6393729 | two requests in one call: the guard reads each one and still blocks the borrow (`#3307`) and the theft (`#3304`, `#3306`); the bypass described under Limits; four repeats each to measure cost | [json](evidence/published/blend-extra-results.json) |
| Token | 4 configurations × 4 cases, ledgers 6383128-6383217 | a spending limit alone still lets 20 XLM go to an attacker; adding a recipient guard blocks it (`#3245`) | [json](evidence/published/token-matrix-results.json) |

The expected label of every cell was committed before the run; each cell names that commit. A block counts for a policy only if that policy's contract emitted the error in that transaction, and an allowed call by the same bot key passed under the same rule. The key, the rule, the policies that ran and the amount moved are all read from the transaction, not from what our file says.

## Limits

- `call_guard` is **unaudited**. It checks the function name, pinned address arguments and Blend request types. It does not check amounts or the token inside a request (so P2 lets the bot withdraw any amount to the account), and it does not support muxed addresses.
- A rule guards only calls made through that rule. If the same signer also has an unguarded rule, the guard is bypassed. We tested this: the call blocked under P1 [`56ed2aa6`](https://stellar.expert/explorer/testnet/tx/56ed2aa661ab54c7e0f5b497547137642ba4dae0e4f84534cc3d13807e3adf33) took 1 XLM when the bot named the P0 rule instead [`1c8c96a2`](https://stellar.expert/explorer/testnet/tx/1c8c96a25ee5961c0a1e3debb428b92441671fc605067c3efdeed07fb7360329).
- In this run all three Blend permissions sat on one test account, so the bot still had the unguarded one available.
- Cost: the guard used about 14-15% more CPU per call, read from the transactions themselves (median of 3 for one claim and one withdrawal).
- Testnet only. No outside developer has reviewed or used this yet.
- `make demo` proves only that the saved evidence is consistent. `make verify-online` confirms each transaction's status, hash, ledger and call on the network, and its events while the RPC still keeps them (about a week). Balances before and after a call are our own readings; the amount stolen must also match the transfers in the transaction.

## What is new, and what is not

The rate-limit policy in P0, P1 and P2 is Policywright's code, unchanged. The collateral case and the idea of a call guard (function allowlist, pinned arguments) are not ours either: Policywright described both, with a testnet transaction, in [OpenZeppelin/stellar-contracts#1016](https://github.com/OpenZeppelin/stellar-contracts/issues/1016).

This repo adds:

- a working guard, which also checks the request types inside Blend's `submit` call; #1016 lists that as not covered. In configuration P2 the bot may withdraw to the account but borrowing is blocked (`#3307`);
- the same calls sent with and without the guard, so the difference is measured on the ledger;
- a verifier that anyone can rerun;
- `make check`, which reads an account that already exists.

Two funded projects create permissions: [Policywright](https://github.com/NectarLabsio/policywright) and Untangled's [OZ Policy Builder](https://github.com/untangledfinance/oz-policy-builder). Both turn a recorded transaction into a minimal policy. The OZ Policy Builder also reads an account's existing rules when it installs a new one, and refuses if a shared key could go around it, which is a deeper check than ours for that case. Its docs say no tool of theirs lists an account's rules on request; that is the gap `make check` fills.

## Repository

| Path | Contents |
|---|---|
| [`contracts/call_guard`](contracts/call_guard) | the policy (Rust, 24 tests; run by `make test-contract`) |
| [`contracts/fixtures`](contracts/fixtures), [`contracts/prebuilt`](contracts/prebuilt) | the accounts and policies the experiments run against, with sources; `scripts/rebuild-prebuilt.sh` rebuilds them |
| [`runner`](runner) | creates accounts, installs policies, sends the cases to testnet |
| [`live`](live) | reads and judges the permissions of any testnet account (`make check`) |
| [`verify`](verify) | offline and online verifier, facts/labels, lint, tests |
| [`configs`](configs), [`schema`](schema) | permission configurations and data formats |
| [`evidence/published`](evidence/published) | the 59 published cells |
| [`docs`](docs) | [data format](docs/SCHEMA.md), [how evidence is judged](docs/EVIDENCE.md), [status](docs/STATUS.md) |

Other commands: `make test`, `make test-contract`, `make build-contract`, `make lint`, `make verify`, `make clean-clone-check`. The contract targets fetch Rust dependencies on their first run and need network access. To make new evidence, commit first, then run
`NET=1 scripts/noderun.sh node runner/cli.mjs run-blend --out evidence/blend-matrix.json` (about 5 minutes, free testnet funds).

MIT, see [LICENSE](LICENSE).
