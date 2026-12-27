# `make check`

`make check ACCOUNT=C… [KEY=…] [JSON=1]` reads an OpenZeppelin smart account on Stellar testnet and says what each key may do. For a mainnet account, call the script with a mainnet server: `NET=1 scripts/noderun.sh node live/cli.mjs check C… --rpc https://mainnet.sorobanrpc.com`. It simulates read calls and reads ledger entries. It never signs or sends anything.

The [web page](https://neweraxx.github.io/policyci/#check) asks both networks at once and says which one the account is on. A contract address is hashed from the network too, so one address cannot be a contract on both. If one server does not answer and the other has no such account, the page says it could not check, not that there is no account. What you paste goes to both public servers, `soroban-testnet.stellar.org` and `mainnet.sorobanrpc.com`; our own examples only go to the first.

## What it reports

| Problem | Meaning |
|---|---|
| `any-function` | The key can use a permission that names a contract, and nothing limits which functions. A rate limit does not count: it limits how often, not what. With `KEY`, a permission for everything, or for the account itself, is reported here too. |
| `way-around` | The key has a guarded permission and also a looser one that covers the same contract. The caller chooses which one to use. |
| `weak-guard` | `call_guard` on the Blend pool does not pin `claim` or `submit` tightly enough to keep the money in the account. |
| `one-signer-is-enough` | The permission lists several signers and has a policy. OpenZeppelin accounts ask for every signature only when a permission has no policy; with one, the policies decide, and of the known policies only OpenZeppelin's threshold policy counts signers. With that policy, the output says how many are needed. Also reported when one key is listed several times and can give all the signatures itself. |

Without `KEY`, a key that may do anything is listed but not reported, because it may be the owner's.

## Before a change is signed

`make preview TX=… [KEY=…] [JSON=1]` reads a transaction that is not signed yet. It accepts exactly one kind: a single call of `add_context_rule` or `remove_context_rule` on the account, as base64 XDR. Anything else, such as a second operation, `add_signer` or a call wrapped in `execute`, is refused with code 2, because part of it would go unjudged.

The network simulates the call, so a change the account refuses at that moment is an error, and the new permission gets the number it would really have. The settings of its policies come from the arguments of the call. The rest is the same check as above, on the account with the change applied. The exit codes are the same too.

The answer holds for the account as it was when it was read. If someone changes the account before the transaction is sent, preview it again. Only the call is read. XDR does not say which network a transaction is for, and the command asks testnet unless `--rpc` names another server. The sequence number, fee, expiry and signatures are not checked, so a change that previews well can still fail to go through.

An account calls a policy when it is installed or removed. What an unknown policy does then is not known, so such a change is always incomplete, code 2. And as with `make check`, a key with full control is only reported when you name it with `KEY`.

`scripts/known-behaviour.mjs` previews eight changes on each of the five account builds it creates, makes them, and compares the preview with a fresh check. All 40 were the same on 23 December 2026. They use only policies these checks know.

## Which accounts it knows

It recognises code by WASM hash, and only builds that can be rebuilt from public source:

- the accounts and policies of this repo's experiments;
- the account, verifier, threshold and spending-limit builds that [stellar/smart-account-kit](https://github.com/stellar/smart-account-kit) deploys, from three OpenZeppelin revisions;
- two more builds of OpenZeppelin's v0.8.0 account that are common on testnet.

[`scripts/rebuild-known.sh`](../scripts/rebuild-known.sh) rebuilds the last two groups from [`known-builds.txt`](../scripts/known-builds.txt), byte for byte. A matching hash does not prove that these checks understand the code, so [`scripts/known-behaviour.mjs`](../scripts/known-behaviour.mjs) creates an account from each of the five account builds on testnet, gives it seven two-signer permissions, and compares the check's answer and its reported problems with what the network accepts. All 35 agreed on 23 December 2026. The test signs with Ed25519 keys and uses the v0.8.0 threshold and spending-limit policies; passkey verifiers and the older policy builds are matched by hash only.

On 23 December 2026 we checked 137 testnet accounts, taken in random order from 7,922 accounts that had added a permission in the previous week (an incomplete list: a later full count found about 12,000). 87 got a complete answer; the version before these builds were added completed none of 151. Most of the 87 are simple: 80 have no policy at all. The other 50 use code or a delegated signer these checks cannot judge, and the output says which.

## What it cannot judge

These are printed as "Not judged" and make the result incomplete:

- policies, signature verifiers or accounts whose code it does not know. It recognises the builds in [`live/known.mjs`](../live/known.mjs) by WASM hash;
- `call_guard` on any contract other than the Blend testnet pool, and Blend functions other than `claim` and `submit`;
- whether a spending limit or a recipient list is right for you;
- anything it failed to read. It compares the number of permissions found with the number the account reports, and at the end compares the account's permission counters again. A change that leaves both counters alone, such as an edited signer, is not noticed;
- who controls a delegated signer. That is another account, and its own keys are not read;
- a permission that combines `call_guard` with another policy that limits calls.

It does not look at contract code, amounts, or how the keys are stored. "No problem found by these checks" does not mean the account is secure.

## Exit codes

These are the codes of `scripts/noderun.sh node live/cli.mjs check …`. `make check` succeeds only on 0 and turns every other code into its own 2, so call the script when you need to tell them apart.

| Code | Meaning |
|---|---|
| 0 | complete, no problem found |
| 1 | complete, at least one problem |
| 2 | incomplete, not an account it can read, or wrong arguments. Problems found so far are still printed |
| 3 | the network could not be read |

## In CI

```yaml
on:
  schedule: [{ cron: "0 6 * * *" }]
  workflow_dispatch:
jobs:
  bot-permissions:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { repository: neweraXX/policyci }
      - run: make build
      - run: make check ACCOUNT=${{ vars.ACCOUNT }} KEY=${{ vars.BOT_KEY }}
```

The job checks the account as it is on the ledger at that moment, not a change waiting in a pull request.
