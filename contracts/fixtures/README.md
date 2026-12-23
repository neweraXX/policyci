# Test fixtures

Contracts the experiments run against. They are not products, and none is audited.

| Crate | Author | Role |
|---|---|---|
| `callguard-account` | this repo | smart account for the Blend matrices: one admin rule, others added later |
| `matrix-account`, `spike-account` | this repo | smart accounts for the token matrix (OpenZeppelin `main` and v0.8.0) |
| `spike-noop` | this repo | a contract that does nothing, used as a second target |
| `frequency-limit-policy` | [Policywright](https://github.com/NectarLabsio/policywright), MIT, unchanged from `01d5b64` | the call rate limit in P0, P1 and P2 |

The accounts only call OpenZeppelin's `stellar-accounts` library. The verifier and the
spending-limit and recipient-guard policies are OpenZeppelin's own examples.

`scripts/rebuild-prebuilt.sh` fetches OpenZeppelin at the pinned revisions, builds these crates and
OpenZeppelin's examples, and compares every hash with `contracts/prebuilt/MANIFEST.json`.
