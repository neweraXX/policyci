"""CLI: python -m policyci_lint <command>. Exit code 1 on any problem; messages on stderr/stdout, no secrets."""
import argparse
import pathlib
import sys

from . import core, scan, semantic

ROOT = core.ROOT


def _report(title, errs):
    if errs:
        print(f"FAIL {title}")
        for e in errs:
            print(f"  - {e}")
    else:
        print(f"ok   {title}")
    return len(errs)


def lint_schemas():
    return _report("schemas are valid draft 2020-12", core.check_schemas())


def lint_examples():
    n = 0
    ex = ROOT / "schema" / "examples"
    for p in sorted(ex.glob("results*.json")):
        d = core.load_file(p)
        n += _report(f"example {p.name} (schema)", core.validate_doc("results", d))
        n += _report(f"example {p.name} (semantic)", semantic.check_results(d))
    return n


def lint_corpus_config():
    n = 0
    cases, e1 = semantic.load_dir("corpus", ROOT / "corpus")
    n += _report(f"corpus/ ({len(cases)} valid case files)", e1 + semantic.check_corpus(cases))
    cfgs, e2 = semantic.load_dir("config", ROOT / "configs")
    n += _report(f"configs/ ({len(cfgs)} valid config files)", e2 + semantic.check_configs(cfgs))
    ex = ROOT / "schema" / "examples"
    for sub, kind, chk in (("corpus", "corpus", semantic.check_corpus), ("configs", "config", semantic.check_configs)):
        d = ex / sub
        if d.is_dir():
            docs, errs = semantic.load_dir(kind, d)
            n += _report(f"examples/{sub} ({len(docs)} files)", errs + chk(docs))
    return n


def lint_experiments():
    path = ROOT / "configs" / "experiments.json"
    try:
        doc = core.load_file(path)
    except Exception as exc:  # noqa: BLE001
        return _report(f"experiments {path}", [f"cannot parse: {exc}"])
    return _report(f"experiments {path}", core.validate_doc("experiments", doc) + semantic.check_experiments(doc))


def lint_results(path):
    d = core.load_file(path)
    errs = core.validate_doc("results", d)
    if not errs:
        cases, _ = semantic.load_dir("corpus", ROOT / "corpus")
        cfgs, _ = semantic.load_dir("config", ROOT / "configs")
        errs = semantic.check_results(
            d,
            corpus_ids={c["id"] for _, c in cases} or None,
            config_ids={c["id"] for _, c in cfgs} or None,
        )
    return _report(f"results {path}", errs)


def lint_scan(root):
    return _report("scan: personal paths / keys / identity (tree + git history)", scan.scan_all(root))


def main(argv=None):
    ap = argparse.ArgumentParser(prog="policyci_lint")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("schema")
    sub.add_parser("examples")
    sub.add_parser("corpus-config")
    r = sub.add_parser("results")
    r.add_argument("file")
    s = sub.add_parser("scan")
    s.add_argument("--root", default=str(ROOT))
    sub.add_parser("lint", help="schema + examples + corpus/config + scan")
    a = ap.parse_args(argv)
    if a.cmd == "schema":
        n = lint_schemas()
    elif a.cmd == "examples":
        n = lint_examples()
    elif a.cmd == "corpus-config":
        n = lint_corpus_config()
    elif a.cmd == "results":
        n = lint_results(a.file)
    elif a.cmd == "scan":
        n = lint_scan(a.root)
    else:
        n = lint_schemas() + lint_examples() + lint_corpus_config() + lint_experiments() + lint_scan(str(ROOT))
    return 1 if n else 0


if __name__ == "__main__":
    sys.exit(main())
