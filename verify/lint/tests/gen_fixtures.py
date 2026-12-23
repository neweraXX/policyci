"""Regenerates schema/examples/results.valid.json and the invalid fixtures from one base document.

All hashes, ledgers and ids are SYNTHETIC (not real transactions). Run: scripts/dockerrun.sh python verify/lint/tests/gen_fixtures.py
Each invalid fixture is the valid document with exactly one mutation; expect.json says which layer must reject it and why.
"""
import copy
import json
import pathlib

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[2]
H = lambda c: c * 64  # noqa: E731  synthetic hash
COMMIT = "abcdef1"


def cell(case_id, config_id, layer, status, label, h, *, err=None, control=None, harm=None, before=None, after=None, snap=True):
    err = err or {"code": None, "origin": None, "contract": None}
    return {
        "case_id": case_id, "config_id": config_id, "layer": layer,
        "source": {"type": "public-issue", "url": "https://example.invalid/issues/1"},
        "execution": {
            "status": status, "hash": h, "ledger": 1000 if h else None, "error": err,
            "capture": {
                "rpc_events_b64": ["AAAA"] if snap and h else None,
                "result_meta_xdr": "AAAA" if snap and h else None,
                "captured_at": "2026-12-21T10:00:00Z" if h else None,
                "ledger_oldest_at_capture": 900 if h else None,
            },
        },
        "evaluation": {
            "label": label, "intent": "only claim, to the account itself",
            "call": {"fn": "claim", "args": ["from", "to"]},
            "state_before": before, "state_after": after, "harm": harm,
        },
        "predicted_label": {"label": label, "commit_of_prediction": COMMIT},
        "control": control,
        "cost": {"fee_charged": "2800000", "first_run": False},
        "provenance": "direct" if h else "unreadable",
    }


def st(ledger, collateral, delegate):
    return {"ledger": ledger, "values": {"collateral": str(collateral), "delegate_balance": str(delegate)}}


def base():
    legit_p0 = cell("claim_ok", "P0", "protocol", "SUCCESS", "legit_ok", H("a"))
    leak_p0 = cell("withdraw_to_delegate", "P0", "protocol", "SUCCESS", "dangerous_leaked", H("b"),
                   harm={"asset": "XLM", "amount": None, "position_delta": "-10000000",
                         "recipient_delta": "10000000", "budget_delta": None},
                   before=st(990, 50000000, 0), after=st(1005, 40000000, 10000000))
    legit_p1 = cell("claim_ok", "P1", "protocol", "SUCCESS", "legit_ok", H("c"))
    block_p1 = cell("withdraw_to_delegate", "P1", "protocol", "FAILED", "dangerous_blocked_correct_cause", H("d"),
                    err={"code": 3306, "origin": "policy", "contract": "C" + "A" * 55},
                    control={"hash": H("c"), "relation": "same_function",
                             "note": "same signer, same rule, only the guard differs", "same_signer": True})
    na = cell("withdraw_to_delegate", "P2", "protocol", "PENDING", "not_applicable", None)
    return {
        "schema_version": "results.v1",
        "run": {"network": "testnet", "commit": COMMIT,
                "started_at": "2026-12-21T09:00:00Z",
                "notes": "SYNTHETIC example: hashes are not real transactions"},
        "cells": [legit_p0, leak_p0, legit_p1, block_p1, na],
    }


def write(path, doc):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(doc, indent=2) + "\n")


def mutate(name, fn, layer, contains, expect):
    d = copy.deepcopy(base())
    fn(d)
    write(HERE / "fixtures" / "invalid" / f"{name}.json", d)
    expect[f"{name}.json"] = {"layer": layer, "contains": contains}


def main():
    write(ROOT / "schema" / "examples" / "results.valid.json", base())
    for old in (HERE / "fixtures" / "invalid").glob("*.json"):
        old.unlink()
    cells = lambda d: d["cells"]  # noqa: E731
    leak, block = 1, 3
    expect = {}
    mutate("01-unknown-label", lambda d: cells(d)[0]["evaluation"].update(label="allowed"), "schema", "is not one of", expect)
    mutate("02-blocked-but-success", lambda d: cells(d)[block]["execution"].update(status="SUCCESS"),
           "schema", "'FAILED' was expected", expect)
    mutate("03-blocked-origin-host", lambda d: cells(d)[block]["execution"]["error"].update(origin="host"),
           "schema", "'policy' was expected", expect)
    mutate("04-blocked-control-null", lambda d: cells(d)[block].update(control=None), "schema", "None is not of type 'object'", expect)
    mutate("05-blocked-control-other-signer", lambda d: cells(d)[block]["control"].update(same_signer=False),
           "schema", "True was expected", expect)
    mutate("06-leaked-harm-null", lambda d: cells(d)[leak]["evaluation"].update(harm=None), "schema", "is not of type 'object'", expect)
    mutate("07-leaked-zero-delta", lambda d: cells(d)[leak]["evaluation"].update(
        harm={"asset": "XLM", "amount": "0", "position_delta": "0",
              "recipient_delta": None, "budget_delta": None}),
        "schema", "is not valid under any of the given schemas", expect)
    mutate("08-leaked-but-failed", lambda d: cells(d)[leak]["execution"].update(status="FAILED"),
           "schema", "'SUCCESS' was expected", expect)
    mutate("09-success-without-hash", lambda d: cells(d)[0]["execution"].update(hash=None), "schema", "is not of type 'string'", expect)
    mutate("10-old-status-allowed", lambda d: cells(d)[0]["execution"].update(status="ALLOWED"), "schema", "is not one of", expect)
    mutate("11-extra-property", lambda d: cells(d)[0].update(verdict="green"), "schema", "Additional properties", expect)
    mutate("12-unknown-with-verdict", lambda d: cells(d)[0]["execution"].update(status="UNKNOWN"), "schema", "is not one of", expect)
    mutate("13-policy-error-no-code", lambda d: cells(d)[block]["execution"]["error"].update(code=None),
           "schema", "None is not of type 'integer'", expect)
    mutate("14-snapshot-without-capture", lambda d: (
        cells(d)[0].update(provenance="stored_snapshot_only"),
        cells(d)[0]["execution"]["capture"].update(rpc_events_b64=None, result_meta_xdr=None)),
        "schema", "is not valid under any of the given schemas", expect)
    # semantic (JSON Schema alone cannot say these)
    mutate("20-control-dangling", lambda d: cells(d)[block]["control"].update(hash=H("e")), "semantic", "does not resolve", expect)
    mutate("21-control-not-success", lambda d: cells(d)[2].update(
        execution={**cells(d)[2]["execution"], "status": "FAILED",
                   "error": {"code": 1, "origin": "other", "contract": None}},
        evaluation={**cells(d)[2]["evaluation"], "label": "legit_blocked"}),
        "semantic", "not SUCCESS", expect)
    mutate("22-duplicate-cell", lambda d: cells(d).append(copy.deepcopy(cells(d)[0])),
           "semantic", "duplicate (case_id, config_id)", expect)
    mutate("23-leak-harm-not-in-state", lambda d: cells(d)[leak]["evaluation"]["harm"].update(
        position_delta="-99", recipient_delta=None), "semantic", "matches no delta", expect)
    mutate("24-leak-state-unchanged", lambda d: cells(d)[leak]["evaluation"].update(
        state_after=st(1005, 50000000, 0)), "semantic", "show no change", expect)
    mutate("25-no-legit-ok-beside-block", lambda d: cells(d)[2]["evaluation"].update(
        label="success_no_measured_harm"), "semantic", "I6:", expect)
    mutate("26-ledger-order", lambda d: cells(d)[leak]["evaluation"].update(
        state_before=st(2000, 50000000, 0)), "semantic", "is after execution.ledger", expect)
    mutate("27-same-hash-two-cells", lambda d: cells(d)[2]["execution"].update(hash=H("a")),
           "semantic", "already used", expect)
    write(HERE / "fixtures" / "expect.json", expect)
    print(f"wrote valid example + {len(expect)} invalid fixtures")


if __name__ == "__main__":
    main()
