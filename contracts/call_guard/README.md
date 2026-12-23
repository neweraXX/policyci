# `call_guard`

`call_guard` is a small, self-written and unaudited OpenZeppelin Stellar
`Policy` for a `CallContract` rule. It allowlists function names, requires an
exact argument count, pins selected top-level `Address` arguments to the smart
account, and restricts every `request_type` in one `Vec<Request>` argument.

The live-test configuration is intentionally narrow: `claim` has three
arguments and pins `[0, 2]`; `submit` has four arguments, pins `[0, 1, 2]`, and
allows only `WithdrawCollateral = 3`.

It does not protect `Request.address` or `Request.amount`, does not support
MuxedAddress (a real MuxedAddress is rejected as a malformed pinned argument), does not guard other
rules selected for the same signer, and does not claim to protect every
protocol or every withdrawal. The tests use a verifier that always returns
true, so signature cryptography remains mocked; account routing, signer/rule
selection, policy installation, and enforcement use the real OZ paths.

The installed configuration is persistent and is extended immediately for 30
days of ledgers. A blocked enforcement does not extend the TTL: the failed
transaction is rolled back. If nothing passes for 30 days, the network archives
the entry. A call then fails until the entry is restored; it never passes
unguarded. Restoring brings the same configuration back.

`get_config(account, rule_id)` is a read-only inspection endpoint and does not
require account authorization. `install` rejects empty or ambiguous
configurations with `InvalidConfig = 3310`.

`make test-contract` and `make build-contract` run in the official Stellar CLI
image pinned in `docker/contract.Dockerfile`.

This code has not been independently audited. It has run on Stellar testnet only;
the transactions are in `evidence/published/blend-matrix-results.json`.
