# `make check`

`make check ACCOUNT=C… [KEY=…] [JSON=1]` reads an OpenZeppelin smart account on Stellar testnet and says what each key may do. It simulates read calls and reads ledger entries. It never signs or sends anything.

## What it reports

| Problem | Meaning |
|---|---|
| `any-function` | The key can use a permission that names a contract, and nothing limits which functions. A rate limit does not count: it limits how often, not what. With `KEY`, a permission for everything, or for the account itself, is reported here too. |
| `way-around` | The key has a guarded permission and also a looser one that covers the same contract. The caller chooses which one to use. |
| `weak-guard` | `call_guard` on the Blend pool does not pin `claim` or `submit` tightly enough to keep the money in the account. |
| `one-signer-is-enough` | The permission lists several signers and has a policy. OpenZeppelin accounts ask for every signature only when a permission has no policy; with one, the policies decide, and none of the known policies counts signers. |

Without `KEY`, a key that may do anything is listed but not reported, because it may be the owner's.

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
