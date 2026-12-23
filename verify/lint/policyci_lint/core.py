"""Schema loading and validation (JSON Schema draft 2020-12, offline: all $refs resolve to local files)."""
import json
import pathlib

import yaml
from jsonschema import Draft202012Validator
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

ROOT = pathlib.Path(__file__).resolve().parents[3]
SCHEMA_DIR = ROOT / "schema"
SCHEMA_FILES = {
    "common": "common.v1.json",
    "results": "results.v1.json",
    "corpus": "corpus.v1.json",
    "config": "config.v1.json",
    "experiments": "experiments.v1.json",
}


def load_schemas(schema_dir=SCHEMA_DIR):
    docs = {k: json.loads((pathlib.Path(schema_dir) / v).read_text()) for k, v in SCHEMA_FILES.items()}
    registry = Registry()
    for doc in docs.values():
        registry = registry.with_resource(doc["$id"], Resource.from_contents(doc, default_specification=DRAFT202012))
    return docs, registry


def check_schemas(schema_dir=SCHEMA_DIR):
    """Meta-validate every schema file. Returns list of error strings."""
    docs, _ = load_schemas(schema_dir)
    errs = []
    for name, doc in docs.items():
        try:
            Draft202012Validator.check_schema(doc)
        except Exception as e:  # noqa: BLE001
            errs.append(f"schema {name}: {e}")
    return errs


def validator_for(kind, schema_dir=SCHEMA_DIR):
    docs, registry = load_schemas(schema_dir)
    return Draft202012Validator(docs[kind], registry=registry)


def _fmt_path(err):
    return "/" + "/".join(str(p) for p in err.absolute_path)


def validate_doc(kind, doc, schema_dir=SCHEMA_DIR):
    """Return list of 'path: message' strings (best match per error leaf)."""
    v = validator_for(kind, schema_dir)
    out = []
    for err in sorted(v.iter_errors(doc), key=lambda e: list(map(str, e.absolute_path))):
        out.append(f"{_fmt_path(err)}: {err.message}")
        # surface the real leaf causes inside if/then/anyOf contexts
        for sub in err.context or []:
            out.append(f"{_fmt_path(sub)}: {sub.message}")
    return out


def load_file(path):
    p = pathlib.Path(path)
    text = p.read_text()
    if p.suffix in (".yaml", ".yml"):
        return yaml.load(text, Loader=_StrictLoader)
    return json.loads(text)


class _StrictLoader(yaml.SafeLoader):
    """SafeLoader that rejects duplicate mapping keys (silent override is a lint-worthy bug)."""


def _no_dupes(loader, node, deep=False):
    seen = set()
    for key_node, _ in node.value:
        key = loader.construct_object(key_node, deep=deep)
        if key in seen:
            raise yaml.constructor.ConstructorError(None, None, f"duplicate key {key!r}", key_node.start_mark)
        seen.add(key)
    return yaml.SafeLoader.construct_mapping(loader, node, deep)


_StrictLoader.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, _no_dupes)
