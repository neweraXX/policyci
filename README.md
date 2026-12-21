# policyci

**Planned result:** run one fixed set of cases against several OpenZeppelin smart-account permission configurations on Stellar testnet, and show for each cell (case × configuration) one on-ledger transaction labelled as *leaked*, *blocked for the right cause*, or *legit call blocked*, with a way to re-check each label.

## Status: S03a implementation in review (runner core + journal; testnet acceptance pending).

- `runner/` now contains the S03a config-A core: manifest-verified prebuilt WASM uploads, RAM-only Ed25519 signer, native-XLM K1/K3 transaction path, and a pre-broadcast journal. The account constructor wiring still needs the exact spike setup to reach two accepted K1/K3 cells on testnet.
- `make verify` validates the results document, re-decodes saved diagnostic-event XDR, recomputes transaction hashes from `envelope_xdr`, re-derives labels, and exits non-zero for any mismatch.
- `make verify-online` re-reads Horizon and Soroban RPC. It reports `direct`, `stored_snapshot_only`, or `unreadable` per cell and uses `oldestLedger` for retention decisions.
- `make demo` exits with an error on purpose: there is nothing to demo.
- `.github/workflows/*.yml` were never executed: the repository has no remote yet.
- The `call_guard` policy (planned, written by us) will be **unaudited**. policyci measures behaviour; it is not a safety guarantee.

What exists: `schema/` (results, corpus case, configuration), a Python lint that enforces rules JSON Schema cannot express, the Node verifier in `verify/`, the S03a runner/journal, a 41-cell real callguard XDR fixture, a converter for both supplied spikes, a scan for personal machine paths / secrets / commit identity over the tree **and** git history, and mutation tests. See [docs/SCHEMA.md](docs/SCHEMA.md) and [docs/EVIDENCE.md](docs/EVIDENCE.md).

## Run everything (Docker only, nothing is installed on your machine)

Requirements: Docker, `make`, `git`.

```bash
make build   # legacy S01 tooling image target
make test    # Node verifier, mutation tests, and S01 tests when Python is present
make lint    # schema validity, examples, corpus/ and configs/, scan of tree and git history
make verify  # offline evidence verification; writes verify-report.json
make verify-online  # needs network and HORIZON_URL/SOROBAN_RPC_URL when non-default
NET=1 scripts/noderun.sh node runner/cli.mjs run --config A --cases K1,K3 --out evidence/results.json  # S03a testnet run
make clean-clone-check   # clone committed HEAD to a temp dir, run build test lint verify, append a line to docs/DAILY-VERIFY.md
```

The repository is designed to be invoked through the provided Docker runner, with the Node 22 image for `verify`/`test` and Python 3.13 plus `docker/requirements.txt` for `lint`. No home directory, ssh keys or secrets are mounted. `package-lock.json` pins the Node dependencies.

## Layout

| Path | Purpose | Slice |
|---|---|---|
| `schema/` | `results.v1.json`, `corpus.v1.json`, `config.v1.json`, shared defs, valid examples | S01 (done) |
| `verify/lint/` | validator, semantic lint, hygiene scan, tests | S01 (done); real verifier S02 |
| `contracts/` `corpus/` `configs/` `runner/` `agent/` `report/` `evidence/` | empty on purpose | S03 to S09 |
| `docs/` | `SCHEMA.md`, `EVIDENCE.md`, `USER-SIGNAL.md`, `DAILY-VERIFY.md` | S01 templates |
| `.github/workflows/` | `ci.yml`, `watch.yml` (stub) | files only, not run |

## Licence

MIT, see `LICENSE`. No third-party code is copied yet; if OpenZeppelin code is vendored later a `NOTICE` file will be added.
