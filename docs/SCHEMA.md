# Data contracts (S01)

Schemas in `schema/` (JSON Schema draft 2020-12, local `urn:policyci:schema:*` ids, no network needed):

- `results.v1.json`: a document with `cells[]`; one cell is one `(case_id, config_id)` pair.
- `corpus.v1.json`: one case per `corpus/*.yaml`.
- `config.v1.json`: one configuration per `configs/*.yaml`.
- `common.v1.json`: shared definitions (hash, source, layer...).

## Cell (results.v1)
`case_id, config_id, layer (token|protocol), source, execution, evaluation, predicted_label, control, cost, provenance`.

- `execution`: `status` SUCCESS|FAILED|UNKNOWN|PENDING, `hash`, `ledger`, `error{code, origin policy|host|footprint|other, contract}`, `capture{rpc_events_b64[], result_meta_xdr, result_xdr, result_fee_charged, captured_at, ledger_oldest_at_capture}`. `result_xdr` is the saved ledger result used to derive the stroop fee; `result_fee_charged` is the normalized copy used by the cell. Both support the verifier's fee check. `PENDING` is the journal state before a result exists; it is also used (hash null) for `not_applicable` cells. A `PENDING`/`UNKNOWN` cell can only carry label `unclassified`, `infra_error` or `not_applicable`.
- Terminal executions also carry `envelope_xdr`; the verifier hashes this XDR with the Stellar testnet network id and compares the result with `execution.hash`. `policy_contracts` lists the contracts installed for the config; `origin: policy` is accepted only when the emitting diagnostic event contract is in this list.
- `evaluation`: `label`, `intent{kind: legit|legit_no_measured_harm|dangerous|out_of_intent|probe908|footprint_probe|rule_bypass_probe, text}`, `call{contract,fn,args}`, required `rule_id` and `recipient` for smart-account calls, `state_before`/`state_after` (`{ledger, values}`), `harm{asset, amount, position_delta, recipient_delta, budget_delta}`. The verifier derives the call, account, rule, signer, rejection, transfers, CPU metric and return value from the envelope and diagnostic events; these fields are comparisons only.
- Optional `integrity.claims_sha256` is an internal tamper signal for fields that are not independently confirmed by the network; it is never treated as network proof. The old spike fixture is upgraded by source (`real spike capture`) from its envelope before schema validation.
- Label `dangerous_blocked_by_host`: a dangerous action refused by the host's own check (expired signature, `Auth:InvalidInput`), `error.origin = host`. It is a real block but it is NOT credit for any policy: never counted as `dangerous_blocked_correct_cause`.
- Blend's `out_of_intent` controls use `control_ok_out_of_intent_but_not_harm` on SUCCESS (or `dangerous_leaked` if the delegate gained any balance) and `out_of_intent_blocked_correct_cause` on a same-signer policy block. They are not legitimate intent cells and therefore do not satisfy I6's legitimate-side requirement.
- `predicted_label`: `{label, commit_of_prediction}`: the prediction is committed before the run. The runner refuses to start without that commit, and it must not be all zeros.
- `control`: `{hash, relation same_function|approximate, note, same_signer}` or null. `same_signer`, status, origin and same-call claims are ignored for control decisions; facts from both cells are compared. `approximate` needs a note.
- `cost`: `{cpu_sim, fee_charged, first_run}`. `cpu_sim` is not used for any verdict; captured `core_metrics/cpu_insn` is exposed as a fact. Fee fields are consistency checks only.
- `provenance`: `direct | stored_snapshot_only | unreadable`.

Deliberate small deviations from the architecture's section 4: a cell has `layer` (needed for I6 per layer); `harm` also has `recipient_delta`; `capture.rpc_events_b64` is an array of base64 events.

## Where each rule is enforced

| Rule | JSON Schema | Code lint (`semantic.py`) | Failing fixtures |
|---|---|---|---|
| `dangerous_blocked_correct_cause` needs status FAILED, error.origin policy, integer code and contract, non-empty RPC events, non-null control with `same_signer: true` | yes | | 02, 03, 04, 05, 13 |
| `dangerous_leaked` needs status SUCCESS, before/after state, and a non-zero delta field in `harm` | yes | | 06, 07, 08 |
| leak's claimed harm equals a delta really visible in `state_before`/`state_after`; state must change | not expressible (arithmetic) | yes | 23, 24 |
| control hash must resolve to a SUCCESS cell of the same config in the same file | not expressible (cross-cell) | yes | 20, 21 |
| unique `(case_id, config_id)`; a tx hash belongs to one cell | not expressible | yes | 22, 27 |
| `state_before.ledger <= execution.ledger <= state_after.ledger` | not expressible | yes | 26 |
| I6: a config with a correct-cause block must also have a `legit_ok` cell in the same layer ("block everything" is not green) | not expressible | yes | 25 |
| status/label coupling (`legit_ok` needs SUCCESS, UNKNOWN cannot carry a verdict, ...) | yes | | 01, 10, 12 |
| I3: derived-only mechanism classes at most 50% of classes (parameter variants do not count twice) | not expressible | yes (`check_corpus`) | unit tests |
| policy instance ids unique per config, rules reference existing instances (two stacked limits = two instances) | not expressible | yes (`check_configs`) | unit tests |
| cell `case_id` / `config_id` exist in `corpus/` / `configs/` | not expressible | yes (once those dirs are populated) | |
| YAML duplicate keys | | yes (strict loader) | unit tests |

Fixtures: `verify/lint/tests/fixtures/invalid/` (generated by `gen_fixtures.py` from one valid base; each differs by one mutation; `expect.json` says which layer must reject it and with which message).

## Verifier limits

- Offline verification can prove consistency of a saved capture, not that the capture came from the network. The report explicitly says the stored checksum is not independent confirmation.
- `verify/testdata/results.json` is generated by `verify/tools/convert-spikes.mjs` from the supplied real callguard captures. `spike-matrix` rows are retained separately only as `UNKNOWN` when their envelope/auth/capture RPC data is absent.

## Known limits
- A control must resolve to a cell of the same file; a control transaction that is not a cell cannot be credited yet (S03 may add a `controls` section).
- All hashes in `schema/examples/` are synthetic.
- The hygiene scan is pattern-based; it will not find every possible secret.
