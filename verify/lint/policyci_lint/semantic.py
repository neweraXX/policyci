"""Checks JSON Schema cannot express (cross-cell, cross-file, arithmetic). Each returns a list of error strings."""
import pathlib
from collections import defaultdict

from . import core

BLOCK = "dangerous_blocked_correct_cause"
LEAK = "dangerous_leaked"
BLEND_POOL = "CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF"


def _cells(doc):
    return doc.get("cells", []) if isinstance(doc, dict) else []


def check_results(doc, corpus_ids=None, config_ids=None):
    errs = []
    cells = _cells(doc)
    by_pair = {}
    by_hash = {}
    for i, c in enumerate(cells):
        tag = f"cells[{i}]({c.get('case_id')}/{c.get('config_id')})"
        pair = (c.get("case_id"), c.get("config_id"))
        if pair in by_pair:
            errs.append(f"{tag}: duplicate (case_id, config_id) already at cells[{by_pair[pair]}]")
        by_pair[pair] = i
        h = (c.get("execution") or {}).get("hash")
        if h:
            if h in by_hash:
                errs.append(f"{tag}: execution.hash {h[:12]}... already used by cells[{by_hash[h]}] (one tx cannot be two cells)")
            by_hash[h] = i
        if corpus_ids is not None and c.get("case_id") not in corpus_ids:
            errs.append(f"{tag}: case_id not found in corpus/")
        if config_ids is not None and c.get("config_id") not in config_ids:
            errs.append(f"{tag}: config_id not found in configs/")

    for i, c in enumerate(cells):
        tag = f"cells[{i}]({c.get('case_id')}/{c.get('config_id')})"
        ev = c.get("evaluation") or {}
        ex = c.get("execution") or {}
        label = ev.get("label")
        # ledger ordering: before <= tx <= after
        sb, sa, lg = ev.get("state_before"), ev.get("state_after"), ex.get("ledger")
        if sb and lg is not None and sb["ledger"] > lg:
            errs.append(f"{tag}: state_before.ledger {sb['ledger']} is after execution.ledger {lg}")
        if sa and lg is not None and sa["ledger"] < lg:
            errs.append(f"{tag}: state_after.ledger {sa['ledger']} is before execution.ledger {lg}")
        # I1: the control must resolve to a SUCCESS cell of the same config in this file
        if label == BLOCK and c.get("control"):
            ch = c["control"]["hash"]
            j = by_hash.get(ch)
            if j is None:
                errs.append(f"{tag}: control.hash does not resolve to any cell in this file (cannot verify it succeeded)")
            else:
                ctl = cells[j]
                if ctl["execution"]["status"] != "SUCCESS":
                    errs.append(f"{tag}: control cells[{j}] is {ctl['execution']['status']}, not SUCCESS")
                if ctl.get("config_id") != c.get("config_id"):
                    errs.append(f"{tag}: control cells[{j}] belongs to config {ctl.get('config_id')}, expected {c.get('config_id')}")
        # I2: a leak's claimed harm must equal a delta that state_before/after actually show
        if label == LEAK and sb and sa:
            deltas = {k: int(sa["values"][k]) - int(sb["values"][k]) for k in sb["values"] if k in sa["values"]}
            nonzero = {abs(v) for v in deltas.values() if v != 0}
            if not nonzero:
                errs.append(f"{tag}: dangerous_leaked but state_before/state_after show no change in any value")
            harm = ev.get("harm") or {}
            for key in ("amount", "position_delta", "recipient_delta", "budget_delta"):
                val = harm.get(key)
                if val is not None and int(val) != 0 and abs(int(val)) not in nonzero:
                    errs.append(f"{tag}: harm.{key}={val} matches no delta in state_before/after (deltas: {deltas})")

    # I6: a config that blocks dangerous calls must also let a legit call through, per layer
    per = defaultdict(lambda: {"block": False, "legit_ok": False})
    for c in cells:
        key = (c.get("config_id"), c.get("layer"))
        lab = (c.get("evaluation") or {}).get("label")
        if lab == BLOCK:
            per[key]["block"] = True
        ev = c.get("evaluation") or {}
        intent = ev.get("intent")
        kind = intent.get("kind") if isinstance(intent, dict) else intent
        # success_no_measured_harm only counts as the legit cell when the case
        # itself is declared legit (e.g. a reward claim whose reward is unmeasurable).
        if lab == "legit_ok" or (lab == "success_no_measured_harm" and kind == "legit_no_measured_harm"):
            per[key]["legit_ok"] = True
    for (cfg, layer), st in sorted(per.items(), key=str):
        if st["block"] and not st["legit_ok"]:
            errs.append(
                f"I6: config {cfg} ({layer}) has a correct-cause block but no "
                "legit_ok cell: 'block everything' must not count as green"
            )
    return errs


def check_corpus(cases):
    """cases: list of (path, dict). I3 + uniqueness."""
    errs = []
    ids = {}
    for path, c in cases:
        if c["id"] in ids:
            errs.append(f"{path}: duplicate case id {c['id']} (also {ids[c['id']]})")
        ids[c["id"]] = path
    mech = defaultdict(list)
    for _, c in cases:
        mech[c["mechanism"]].append(c["source"]["type"])
    if mech:
        derived = [m for m, ts in mech.items() if all(t == "derived" for t in ts)]
        if len(derived) * 2 > len(mech):
            errs.append(f"I3: {len(derived)}/{len(mech)} mechanism classes are derived-only (limit 50%): {sorted(derived)}")
    return errs


def check_configs(cfgs):
    errs = []
    ids = {}
    for path, c in cfgs:
        if c["id"] in ids:
            errs.append(f"{path}: duplicate config id {c['id']} (also {ids[c['id']]})")
        ids[c["id"]] = path
        inst = [p["instance"] for p in c["policies"]]
        dup = {x for x in inst if inst.count(x) > 1}
        if dup:
            errs.append(f"{path}: duplicate policy instance(s) {sorted(dup)} (two stacked limits need two distinct instance ids)")
        rids = [r["id"] for r in c["rules"]]
        dupr = {x for x in rids if rids.count(x) > 1}
        if dupr:
            errs.append(f"{path}: duplicate rule id(s) {sorted(dupr)}")
        for r in c["rules"]:
            for ref in r["policies"]:
                if ref not in inst:
                    errs.append(f"{path}: rule {r['id']} references unknown policy instance {ref!r}")
            if c["id"] == "blend" and r["context"].get("type") == "CallContract":
                if c.get("pool") != BLEND_POOL:
                    errs.append(f"{path}: blend pool must be {BLEND_POOL}")
                if r["context"].get("contract") != c.get("pool"):
                    errs.append(f"{path}: blend rule {r['id']} must point to declared pool {c.get('pool')!r}")
    return errs


def check_experiments(doc):
    errs = []
    experiments = doc.get("experiments", {}) if isinstance(doc, dict) else {}
    for name, plan in experiments.items():
        if not isinstance(plan.get("configurations"), dict):
            errs.append(f"experiments.{name}: configurations must declare policy roles and wasm hashes")
        seen = set()
        for cell in plan.get("cells", []):
            pair = (cell["config"], cell["case"])
            if pair in seen:
                errs.append(f"experiments.{name}: duplicate cell {pair[0]}/{pair[1]}")
            seen.add(pair)
            if not isinstance(cell.get("call"), dict):
                errs.append(f"experiments.{name}: {pair[0]}/{pair[1]} has no machine-readable call")
            elif not isinstance(cell["call"].get("fn"), str):
                errs.append(f"experiments.{name}: {pair[0]}/{pair[1]} call has no fn")
        if len(seen) != len(plan.get("cells", [])):
            continue
    return errs


def load_dir(kind, directory):
    """Load corpus/*.yaml or configs/*.yaml. Returns (docs, errors)."""
    docs, errs = [], []
    for p in sorted(pathlib.Path(directory).glob("*.y*ml")):
        try:
            d = core.load_file(p)
        except Exception as e:  # noqa: BLE001
            errs.append(f"{p.name}: cannot parse: {str(e).splitlines()[0]}")
            continue
        problems = core.validate_doc(kind, d)
        errs += [f"{p.name}: {m}" for m in problems]
        if not problems:
            docs.append((p.name, d))
    return docs, errs
