# `call_guard`

`call_guard` is a small, self-written and unaudited OpenZeppelin Stellar
`Policy` for a `CallContract` rule. It allowlists function names, requires an
exact argument count, pins selected top-level `Address` arguments to the smart
account, and restricts every `request_type` in one `Vec<Request>` argument.

The live-test configuration is intentionally narrow: `claim` has three
arguments and pins `[0, 2]`; `submit` has four arguments, pins `[0, 1, 2]`, and
allows only `WithdrawCollateral = 3`.

It does not protect `Request.address` or `Request.amount`, does not support
MuxedAddress (such values are rejected or fail decoding), does not guard other
rules selected for the same signer, and does not claim to protect every
protocol or every withdrawal. The tests use a verifier that always returns
true, so signature cryptography remains mocked; account routing, signer/rule
selection, policy installation, and enforcement use the real OZ paths.

This code has not been independently audited. It has run on Stellar testnet only;
the transactions are in `evidence/published/blend-matrix-results.json`.
