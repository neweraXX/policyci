# policyci

**Planned result:** run one fixed set of cases against several OpenZeppelin smart-account permission configurations on Stellar testnet, and show for each cell (case × configuration) one on-ledger transaction labelled as *leaked*, *blocked for the right cause*, or *legit call blocked*, with a way to re-check each label.

## Status: S01 (repo skeleton, CI files, data schema). There is no evidence yet.

- No transaction, no matrix, no report page, no contract exists in this repository yet.
- `make verify` is a **placeholder**: it checks the JSON Schema and the validator's own self-test, nothing on-ledger.
- `make demo` exits with an error on purpose: there is nothing to demo.
- `.github/workflows/*.yml` were never executed: the repository has no remote yet.
- The `call_guard` policy (planned, written by us) will be **unaudited**. policyci measures behaviour; it is not a safety guarantee.

What exists: `schema/` (results, corpus case, configuration), a lint that enforces rules JSON Schema cannot express, a scan for personal machine paths / secrets / commit identity over the tree **and** git history, and tests proving that 22 broken results documents and a set of broken corpus/config files are rejected. See [docs/SCHEMA.md](docs/SCHEMA.md).

## Run everything (Docker only, nothing is installed on your machine)

Requirements: Docker, `make`, `git`.

```bash
make build   # the only step that needs network: pulls the pinned python image, installs pinned packages
make test    # unit tests of schema + lint + scan (container has no network)
make lint    # schema validity, examples, corpus/ and configs/, scan of tree and git history
make verify  # S01 placeholder: schema + validator self-test
make clean-clone-check   # clone committed HEAD to a temp dir, run build test lint verify, append a line to docs/DAILY-VERIFY.md
```

Containers run as your uid (not root), with all capabilities dropped, `--network none`, and only this repository mounted at `/work`. No home directory, ssh keys or secrets are mounted. The image is `python:3.13-slim` pinned by digest plus exact package versions (`docker/requirements.txt`); wheel hashes are not pinned yet.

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
