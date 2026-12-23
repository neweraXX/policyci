"""Acceptance tests for S01. Run: scripts/dockerrun.sh python -m unittest discover -s verify/lint/tests -v"""
import copy
import json
import os
import pathlib
import subprocess
import tempfile
import unittest

from policyci_lint import core, scan, semantic

HERE = pathlib.Path(__file__).resolve().parent
ROOT = core.ROOT
FIX = HERE / "fixtures"
EXPECT = json.loads((FIX / "expect.json").read_text())
VALID = ROOT / "schema" / "examples" / "results.valid.json"


def full_check(doc):
    """Returns (schema_errors, semantic_errors); semantic only runs if the schema passes."""
    s = core.validate_doc("results", doc)
    return s, ([] if s else semantic.check_results(doc))


class Schemas(unittest.TestCase):
    def test_schemas_are_valid_draft_2020_12(self):
        self.assertEqual(core.check_schemas(), [])


class ResultsValid(unittest.TestCase):
    def test_valid_example_passes_both_layers(self):
        s, m = full_check(core.load_file(VALID))
        self.assertEqual((s, m), ([], []))

    def test_example_covers_the_key_labels(self):
        labels = {c["evaluation"]["label"] for c in core.load_file(VALID)["cells"]}
        self.assertTrue({"legit_ok", "dangerous_leaked", "dangerous_blocked_correct_cause", "not_applicable"} <= labels)


class ResultsInvalid(unittest.TestCase):
    def test_at_least_eight_invalid_fixtures(self):
        self.assertGreaterEqual(len(EXPECT), 8)
        self.assertEqual(sorted(EXPECT), sorted(p.name for p in (FIX / "invalid").glob("*.json")))

    def test_every_invalid_fixture_is_rejected_by_the_declared_layer(self):
        for name, exp in sorted(EXPECT.items()):
            with self.subTest(fixture=name):
                s, m = full_check(core.load_file(FIX / "invalid" / name))
                errs = s if exp["layer"] == "schema" else m
                self.assertTrue(errs, f"{name} was NOT rejected by the {exp['layer']} layer")
                if exp["layer"] == "semantic":
                    self.assertEqual(s, [], f"{name} must be schema-valid so the semantic lint is what catches it: {s}")
                self.assertTrue(any(exp["contains"] in e for e in errs), f"{name}: expected {exp['contains']!r} in {errs}")

    def test_the_two_mandatory_constraints_are_in_the_schema_itself(self):
        # requested explicitly: expressed in JSON Schema, not only in code
        for name in ("02-blocked-but-success.json", "03-blocked-origin-host.json", "04-blocked-control-null.json",
                     "06-leaked-harm-null.json", "07-leaked-zero-delta.json", "08-leaked-but-failed.json"):
            self.assertEqual(EXPECT[name]["layer"], "schema", name)
            self.assertTrue(core.validate_doc("results", core.load_file(FIX / "invalid" / name)), name)


def yaml_dir(files):
    d = tempfile.TemporaryDirectory()
    for n, t in files.items():
        (pathlib.Path(d.name) / n).write_text(t)
    return d


GOOD_CASE = (ROOT / "schema/examples/corpus/claim-ok.yaml").read_text()
GOOD_CFG = (ROOT / "schema/examples/configs/P1.yaml").read_text()


class CorpusConfigLint(unittest.TestCase):
    def errs(self, kind, files, check):
        with yaml_dir(files) as d:
            docs, e = semantic.load_dir(kind, d)
            return e + check(docs)

    def test_examples_pass(self):
        for sub, kind, chk in (("corpus", "corpus", semantic.check_corpus), ("configs", "config", semantic.check_configs)):
            docs, e = semantic.load_dir(kind, ROOT / "schema/examples" / sub)
            self.assertEqual(e + chk(docs), [], sub)

    def test_invalid_corpus_cases(self):
        bad = {
            "no-url": (GOOD_CASE.replace("  url: https://example.invalid/issues/1\n", ""), "'url' is a required property"),
            "derived-no-reason": (
                GOOD_CASE.replace("type: public-issue\n  url: https://example.invalid/issues/1", "type: derived"),
                "'reason' is a required property",
            ),
            "http-url": (GOOD_CASE.replace("https://", "http://"), "does not match"),
            "bad-class": (GOOD_CASE.replace("class: legit", "class: maybe"), "is not one of"),
            "extra-field": (GOOD_CASE + "verdict: green\n", "Additional properties"),
            "dangerous-without-predicate": (
                GOOD_CASE.replace("class: legit", "class: dangerous").replace("position_delta", "none"),
                "should not be valid",
            ),
            "duplicate-yaml-key": (GOOD_CASE + "title: again\n", "duplicate key"),
        }
        for name, (text, want) in bad.items():
            with self.subTest(case=name):
                e = self.errs("corpus", {"x.yaml": text}, semantic.check_corpus)
                self.assertTrue(any(want in x for x in e),
                                f"{name}: wanted {want!r} in {e}")

    def test_corpus_duplicate_id_and_I3(self):
        e = self.errs("corpus", {"a.yaml": GOOD_CASE, "b.yaml": GOOD_CASE}, semantic.check_corpus)
        self.assertTrue(any("duplicate case id" in x for x in e))
        d1 = GOOD_CASE.replace("type: public-issue\n  url: https://example.invalid/issues/1", "type: derived\n  reason: combo")
        d2 = d1.replace("id: claim_ok", "id: other").replace("mechanism: claim-to-self", "mechanism: other-mech")
        e = self.errs("corpus", {"a.yaml": d1, "b.yaml": d2}, semantic.check_corpus)
        self.assertTrue(any("I3" in x for x in e), e)
        # same mechanism class repeated with different parameters must not inflate the count
        many = {f"c{i}.yaml": GOOD_CASE.replace("id: claim_ok", f"id: v{i}") for i in range(5)}
        many["d.yaml"] = d2
        self.assertEqual(self.errs("corpus", many, semantic.check_corpus), [])

    def test_invalid_configs(self):
        bad = {
            "bad-version": (GOOD_CFG.replace("c7e9cc8", "main"), "does not match"),
            "callcontract-no-contract": (
                GOOD_CFG.replace("context: { type: CallContract, contract: CPOOLEXAMPLE }", "context: { type: CallContract }"),
                "'contract' is a required property",
            ),
            "no-rules": (GOOD_CFG.split("rules:")[0] + "signer:\n  type: ed25519\n  role: delegate\nrules: []\n", "should be non-empty"),
            "bad-signer": (GOOD_CFG.replace("type: ed25519", "type: rsa"), "is not one of"),
            "unknown-policy-ref": (GOOD_CFG.replace("policies: [freq, guard]", "policies: [freq, ghost]"), "unknown policy instance"),
            "duplicate-instance": (GOOD_CFG.replace("instance: guard", "instance: freq"), "duplicate policy instance"),
        }
        for name, (text, want) in bad.items():
            with self.subTest(config=name):
                e = self.errs("config", {"x.yaml": text}, semantic.check_configs)
                self.assertTrue(any(want in x for x in e), f"{name}: wanted {want!r} in {e}")

    def test_two_stacked_limits_are_expressible_with_two_instances(self):
        stacked = GOOD_CFG.replace("type: frequency", "type: spending_limit")
        stacked = stacked.replace("instance: freq", "instance: limit_a").replace(
            "instance: guard\n    type: call_guard", "instance: limit_b\n    type: spending_limit")
        stacked = stacked.replace("[freq, guard]", "[limit_a, limit_b]")
        self.assertEqual(self.errs("config", {"x.yaml": stacked}, semantic.check_configs), [])

    def test_blend_rules_must_use_the_declared_pool(self):
        fixture = HERE / "fixtures" / "config-invalid" / "blend-wrong-pool.yaml"
        docs, e = semantic.load_dir("config", fixture.parent)
        self.assertEqual(e, [])
        self.assertTrue(any("must point to declared pool" in error for error in semantic.check_configs(docs)))


def sh(cwd, *a):
    return subprocess.run(["git", "-C", str(cwd), *a], capture_output=True, text=True, check=True)


def repo(td):
    sh(td, "init", "-q", "-b", "main")
    sh(td, "config", "user.name", scan.NEUTRAL_NAME)
    sh(td, "config", "user.email", scan.NEUTRAL_EMAIL)
    return pathlib.Path(td)


class Scan(unittest.TestCase):
    PERSONAL = "/Us" + "ers/someone/project"
    SEED = "S" + "A" * 55
    AWS = "AK" + "IA" + "A" * 16

    def test_catches_personal_path_in_tree(self):
        with tempfile.TemporaryDirectory() as td:
            r = repo(td)
            (r / "a.md").write_text(f"see {self.PERSONAL}\n")
            self.assertTrue(any("personal-path" in x for x in scan.scan_tree(r)))

    def test_catches_secrets_without_echoing_them(self):
        with tempfile.TemporaryDirectory() as td:
            r = repo(td)
            (r / "a.txt").write_text(f"{self.SEED}\n{self.AWS}\n")
            (r / ".env").write_text("X=1\n")
            out = " | ".join(scan.scan_tree(r))
            for rule in ("stellar-secret-seed", "aws-access-key", "forbidden-file"):
                self.assertIn(rule, out)
            self.assertNotIn(self.SEED, out)

    def test_catches_secret_only_in_history(self):
        with tempfile.TemporaryDirectory() as td:
            r = repo(td)
            (r / "a.txt").write_text(f"{self.PERSONAL}\n")
            sh(r, "add", "a.txt"); sh(r, "commit", "-qm", "oops")
            (r / "a.txt").write_text("clean\n")
            sh(r, "commit", "-qam", "fix")
            self.assertEqual(scan.scan_tree(r), [])
            self.assertTrue(any("history@" in x and "personal-path" in x for x in scan.scan_history(r)))

    def test_clean_repo_and_identity(self):
        with tempfile.TemporaryDirectory() as td:
            r = repo(td)
            (r / "a.txt").write_text("hello\n")
            sh(r, "add", "a.txt"); sh(r, "commit", "-qm", "ok")
            self.assertEqual(scan.scan_all(r), [])
            sh(r, "config", "user.name", "Someone Else")
            (r / "a.txt").write_text("hello2\n")
            sh(r, "commit", "-qam", "other id")
            self.assertTrue(any("identity" in x for x in scan.scan_all(r)))

    def test_scanner_source_is_clean_of_its_own_patterns(self):
        self.assertEqual(scan.scan_text("scan.py", (ROOT / "verify/lint/policyci_lint/scan.py").read_text()), [])


if __name__ == "__main__":
    unittest.main()
