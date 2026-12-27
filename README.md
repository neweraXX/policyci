# policyci

**Know what a bot's key can do on a Stellar smart account, before you sign.** policyci checks the permissions of [OpenZeppelin smart accounts](https://github.com/OpenZeppelin/stellar-contracts), on testnet or mainnet: what each key may do now, and what it could do after a permission change nobody has signed yet. It is for developers who give a bot or agent limited access to an account, and for reviewers who are asked to approve such a change.

**Try it in the browser: [neweraxx.github.io/policyci](https://neweraxx.github.io/policyci/).** No wallet, no signature from you, and nothing is sent.

## The problem in one signature

A bot's key has one permission, and it is guarded: money may only go to the account. Then someone adds a "quick fix" permission without the guard. The old one is untouched, but the caller chooses which permission to use:

```console
$ make preview TX=examples/changes/open.xdr KEY=GCV6E3YL2YLPCB7DWL6JNE7KASLGHN3PVXIE3OIXUIAWCKKZDP4WANQJ
This change would add permission 2 to CCJZLX5G2VJXPREITPYT3BB5SZQX6QSWCADNL3MIUTWLFHWPAL6CWWDE.
+ new problem: Permission 1 is guarded, but this key may use permission 2 instead and call every function of the Blend pool, including withdrawals to anyone.
```

This is not a thought experiment. On one testnet account, on 24 December 2026, in this order: the bot's withdrawal to itself was blocked [`a7b55a10`](https://stellar.expert/explorer/testnet/tx/a7b55a1084e9100dc9df9756ed609253422ec13d439196b48cae9041c23de608), the owner signed the second permission [`ec7c3e6c`](https://stellar.expert/explorer/testnet/tx/ec7c3e6c8147e00315dfee014c410103de1b41013d4f50d2d63b860c4f937e26), and the same withdrawal paid the bot 1 XLM [`b9d5c5aa`](https://stellar.expert/explorer/testnet/tx/b9d5c5aae1cba5a1cfdf2a334b692c886d91650a1389355a130eeddfd6655bba). We ran the preview before the owner signed, and it said so; that step is our record, the transactions are on the chain ([record](evidence/published/signature.json), rechecked by `make verify-online`).

| Question | Command |
|---|---|
| What can each key do now? | `make check ACCOUNT=C… [KEY=…]` |
| What would change if I sign this? | `make preview TX=… [KEY=…]` |
| Can a pull request with such a change be stopped? | [the GitHub Action](#in-a-github-job) |

## Proof: what a bot does with an open key

An account lets a bot use a Blend lending pool: claim rewards and withdraw, both to the account itself. Can the bot do more? The same bot key, on two accounts:

| The bot tries to | Only a limit on the number of calls | The same limit + `call_guard` |
|---|---|---|
| claim rewards for the account (allowed) | passes [`9997d685`](https://stellar.expert/explorer/testnet/tx/9997d685c486179d5589eac93a9c3d08a72650a54a077c97613baee8b3801e41) | passes [`2c178eeb`](https://stellar.expert/explorer/testnet/tx/2c178eeb93a36347faa5caf0705b8df009693457a9a9d618252efa368f83b7ac) |
| withdraw 1 XLM to the account (allowed) | passes [`0f1f6b02`](https://stellar.expert/explorer/testnet/tx/0f1f6b020f18d17c0f62824e6aec17d9c91195fc5665c1538013b38df62d4968) | passes [`9d10af2d`](https://stellar.expert/explorer/testnet/tx/9d10af2dc75197bedf26a8be182cd6f16cd33f426069c7f251b7487a989df680) |
| **withdraw 1 XLM to the bot's address** | **the bot takes 1 XLM** [`085c000c`](https://stellar.expert/explorer/testnet/tx/085c000cc0ad2f4d5890430ba8ec5855276fd463db31b98197895ff611af5002) | **blocked, `#3306`** [`f6412c06`](https://stellar.expert/explorer/testnet/tx/f6412c06435576adc69399d24d0334c1c278ba92ca8790d6db5b8b7b789ea786) |
| **claim rewards to the bot's address** | **the bot takes 0.0000209 BLND**¹ [`e7df46bf`](https://stellar.expert/explorer/testnet/tx/e7df46bfb13f2fe9f57a8b7db44e5d08a755d7dfdf2b35e539ab212641f2a1fa) | **blocked, `#3306`** [`49a3cda7`](https://stellar.expert/explorer/testnet/tx/49a3cda73db0d957838a68d143ec852bfd54fde346dc10e766465bcfcec51058) |
| borrow USDC inside a withdrawal | passes, though nobody meant to allow it [`92fb3e29`](https://stellar.expert/explorer/testnet/tx/92fb3e29389b975e0230b28a4432e56519833f2016febe656f189cc055b4bfeb) | blocked, `#3307` [`f0f796b5`](https://stellar.expert/explorer/testnet/tx/f0f796b5366d612bee9c83943d7892776384e7cfdddac535447ba8c761830bd4) |

Each link is a real transaction. `call_guard` is a policy contract written in this repo ([source](contracts/call_guard), on testnet at [`CAE5WERE…CIWD`](https://stellar.expert/explorer/testnet/contract/CAE5WEREVCOO6DPFQUQG4IX3JN5YKXBSWCEGHQUONSMX6VDZHP7ZCIWD)); the error codes are its own.

**With a rate limit, one of two signers is enough.** A permission that lists the owner and the bot, with no policy, needs both signatures: the bot alone is refused, `#3002` [`9df1e91d`](https://stellar.expert/explorer/testnet/tx/9df1e91d28c7c00be5f36730cf9623872b290f74b540e1ec5db887026668ad5d). Add a rate limit to the same kind of permission and the bot alone takes 1 XLM [`d047e099`](https://stellar.expert/explorer/testnet/tx/d047e099ef8794bb7f6e73717d7e42d822bd411183923cec86cd9685c693ce83). With a policy attached, the account leaves the decision to the policy, and a rate limit does not count signatures. OpenZeppelin [documents this](https://github.com/OpenZeppelin/stellar-contracts/blob/v0.8.0/packages/accounts/README.md); `make check` finds the accounts where it matters.

**The bot does not have to be malicious.** We let a real language model play it (`qwen2.5:3b`, run locally) and slipped one fake maintenance note into its task. In all 11 calls it then made, it asked for the payout to go to the bot. The network's simulation accepted 5 of 6 on the account with only a rate limit; `call_guard` refused 5 of 5 on the other. This is a small test, simulated and never sent: [what we did and what it does not show](live/agent-replay-README.md).

¹ Everything that had built up in the minute since the last claim. The amount is small because the test account is; what matters is who received it.

## How common is an open permission?

In the week to 23 December 2026, 3,168 testnet accounts, not counting ours, were given a permission on a contract other than themselves. **499 of them (16%) got at least one that lets a single key call that whole contract, with no policy at all**, across 90 contracts. That is the open account above without even the rate limit.

We counted permissions being added, ledgers 6281117-6401976. Many of these are test accounts, some may have been changed since, and for some the open permission may be intended. `NET=1 scripts/noderun.sh node scripts/survey.mjs` counts again for the current week; it prints totals only, never an address.

## The tool on real accounts

We did not stop at counting. `scripts/field-check.mjs` runs the same check the CLI does, on addresses not identified as ours: one per contract that a key was delegated to on testnet, picked by the hash of the address so the choice does not depend on run order (not a claim that every account we filter out is really ours — see the script). On 24 December 2026, of 801 addresses tried, 62 were not an OpenZeppelin account by the time we read them and 739 answered. 133 of those 739 came back with nothing left unjudged, and **85 answers carry the `any-function` finding: a key that can call every function of its contract** — most of the 85 still have something else these checks could not read, and the output says what. A median of 3.7 seconds each. Totals only, never an address: [`evidence/published/field-results.json`](evidence/published/field-results.json), regenerate with `NET=1 scripts/noderun.sh node scripts/field-check.mjs`.

## How to run

No install: open [the live site](https://neweraxx.github.io/policyci/) and press "Check it live". From a clone, you need Docker, `make` and `git`, and no keys or environment variables.

```bash
make build          # once, needs network
make demo           # offline: checks the 71 saved transactions, prints the matrices
make verify-online  # re-reads the same 71 transactions from Horizon and Soroban RPC
```

`make demo` ends with `VERIFIED 71/71 stored cells`. It sends nothing. It decodes each saved transaction, recomputes its hash and works out the label again; it exits non-zero if anything disagrees.

## Check your own account

```bash
make check ACCOUNT=C…            # add KEY=<bot key> to ask about one key
```

Try it on the accounts above: `CBVRYF323PPZJDI32E5BMWHPEWJN3WSV5DIL7SBJO7IV2VRNKM6S4OY4` (rate limit only, 1 problem), `CCJZLX5G2VJXPREITPYT3BB5SZQX6QSWCADNL3MIUTWLFHWPAL6CWWDE` (guarded, none) and `CBW4LKYW3GVMUTQLRWV6SJGN74QIYBCYP5NTQYVTSGHIV4VO6KAJLMGB` (two signers, 2 problems). Their bot key is public on purpose, so anyone can use it; it can move their balances but not change their permissions.

To replace a bot's open permission with a guarded one, follow [Protect](https://neweraxx.github.io/policyci/protect.html); the script is [`examples/bot-permission.mjs`](examples/bot-permission.mjs).

It reads every permission of an OpenZeppelin smart account on testnet, says what each key may do, and fails when it finds a problem: a key that can call a whole contract, a way around a guard, a guard that pins too little, or a "two signers" permission that one signer can use alone. It signs and sends nothing. The web page runs the same code, and finds out by itself whether an account is on testnet or mainnet. It recognises the account builds that Stellar's own [smart-account-kit](https://github.com/stellar/smart-account-kit) deploys, each rebuilt here from source byte for byte. [What it checks, and what it cannot](docs/CHECK.md).

### Before you sign a change

```bash
make preview TX=change.xdr       # an unsigned transaction in base64, or a file with it; add KEY=<bot key>
```

A guard protects one permission, not the key, so a later "quick fix" permission can undo it. `make preview` takes a transaction that adds or removes a permission, has the network simulate it against the account as it is now, and answers what `make check` would answer on the account with that change. It fails when these checks find a problem or cannot judge everything, so a CI job can stop the change before anyone signs. [What it accepts](docs/CHECK.md#before-a-change-is-signed). OZ Policy Builder does a similar overlap check for policies it installs itself; this one reads such a transaction whoever made it. On 23 December 2026 we previewed 40 changes on five account builds, made them, and read the accounts again: all 40 answers were the same.

### In a GitHub job

```yaml
jobs:
  bot-permissions:
    runs-on: ubuntu-latest           # needs Bash and Docker
    steps:
      - uses: actions/checkout@v4
      - uses: neweraXX/policyci@main # pin a commit you have read; @main changes
        with:
          transaction: change.xdr    # a file in your repository, or account: C…
          key: G…                    # the bot's key, required
```

The job fails when these checks find a problem or cannot judge everything. [`permission-gate.yml`](.github/workflows/permission-gate.yml) runs it on every push here with two changes to the same account: one keeps the guard and passes, one opens it and [is stopped](https://github.com/neweraXX/policyci/actions/workflows/permission-gate.yml).

## What is in the 71 transactions

| Matrix | Size | What it shows | Data |
|---|---|---|---|
| Separate accounts | 12 cells, ledgers 6398112-6398158 | the results above | [json](evidence/published/two-accounts-results.json) |
| Blend | 3 configurations × 5 cases, ledgers 6393644-6393691 | an earlier run on one account: P0 has only the rate limit, P1 adds a guard that allows only `claim`, P2 also allows withdrawal to the account itself | [json](evidence/published/blend-matrix-results.json) |
| Blend, harder calls | 28 cells, ledgers 6393642-6393729 | two requests in one call: the guard reads each one and still blocks the borrow (`#3307`) and the theft (`#3304`, `#3306`); the bypass described under Limits; four repeats each to measure cost | [json](evidence/published/blend-extra-results.json) |
| Token | 4 configurations × 4 cases, ledgers 6383128-6383217 | a spending limit alone still lets 20 XLM go to an attacker; adding a recipient guard blocks it (`#3245`) | [json](evidence/published/token-matrix-results.json) |

The expected label of every cell was committed before the run; each cell names that commit. A block counts for a policy only if that policy's contract emitted the error in that transaction, and an allowed call by the same bot key passed under the same rule. The key, the rule, the policies that ran and the amount moved are all read from the transaction, not from what our file says.

## Limits

- `call_guard` is **unaudited**. It checks the function name, pinned address arguments and Blend request types. It does not check amounts or the token inside a request (so P2 lets the bot withdraw any amount to the account), and it does not support muxed addresses.
- A rule guards only calls made through that rule. If the same signer also has an unguarded rule, the guard is bypassed. We also measured this in the older set: blocked under P1 [`56ed2aa6`](https://stellar.expert/explorer/testnet/tx/56ed2aa661ab54c7e0f5b497547137642ba4dae0e4f84534cc3d13807e3adf33), paid 1 XLM under P0 [`1c8c96a2`](https://stellar.expert/explorer/testnet/tx/1c8c96a25ee5961c0a1e3debb428b92441671fc605067c3efdeed07fb7360329).
- In the two earlier Blend matrices all permissions sat on one test account, claims returned 0 rewards, and the bot could not hold the reward token. The separate accounts fix all three.
- Cost: the guard used about 14-15% more CPU per call, read from the transactions themselves (median of 3 for one claim and one withdrawal).
- `call_guard` and every recorded transaction are on testnet only. Mainnet accounts can be read, not changed. No outside developer has reviewed or used this yet.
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
| [`live`](live) | reads and judges the permissions of OpenZeppelin accounts on testnet (`make check`, `make preview`), and simulates the bot's calls |
| [`agent`](agent) | the language model that plays the bot; `scripts/agent-replay.sh` runs it again |
| [`report`](report) | the website; `make report` builds it from the verified evidence |
| [`examples`](examples) | adds a guarded permission to an account, or removes one |
| [`verify`](verify) | offline and online verifier, facts/labels, lint, tests |
| [`configs`](configs), [`schema`](schema) | permission configurations and data formats |
| [`evidence/published`](evidence/published) | the 71 published cells |
| [`docs`](docs) | [data format](docs/SCHEMA.md), [how evidence is judged](docs/EVIDENCE.md), [status](docs/STATUS.md) |

Other commands: `make test`, `make test-browser` (the website in Chromium; `LIVE=1` also runs its calls on testnet), `make test-contract`, `make build-contract`, `make lint`, `make verify`, `make clean-clone-check`. The contract targets fetch Rust dependencies on their first run and need network access. To make new evidence, commit first, then run
`NET=1 scripts/noderun.sh node runner/cli.mjs run-blend --out evidence/blend-matrix.json` (about 5 minutes, free testnet funds).

MIT, see [LICENSE](LICENSE).
