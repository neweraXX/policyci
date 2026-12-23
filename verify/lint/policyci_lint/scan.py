"""Repo hygiene: personal machine paths, keys/secrets, committer identity. Scans the work tree AND git history.

Never prints a matched secret value, only file:line and the rule name.
Patterns are assembled from fragments so this file does not trip its own scan.
"""
import pathlib
import re
import subprocess

NEUTRAL_NAME = "policyci"
NEUTRAL_EMAIL = "noreply@example.invalid"

_PERSONAL = ("/Us" + "ers/", "C:\\Us" + "ers\\", "/ho" + "me/[a-z]")
RULES = [
    ("personal-path", re.compile("|".join(re.escape(p) if "[" not in p else p for p in _PERSONAL))),
    ("private-key-block", re.compile("-----BEGIN (?:[A-Z]+ )?PRIV" + "ATE KEY-----")),
    ("stellar-secret-seed", re.compile(r"\bS[A-Z2-7]{55}\b")),
    ("aws-access-key", re.compile(r"\bAK" + r"IA[0-9A-Z]{16}\b")),
    ("github-token", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}\b")),
    ("api-key-sk", re.compile(r"\bsk-[A-Za-z0-9_-]{20,}\b")),
    ("slack-token", re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}\b")),
    ("assigned-secret", re.compile(r"""(?i)\b(?:api[_-]?key|secret|token|passw(?:or)?d)\b\s*[:=]\s*['"][^'"\s]{12,}['"]""")),
]
SUSPECT_FILES = re.compile(r"(^|/)(\.env(\..*)?|state\.json|[^/]*\.key|id_rsa|id_ed25519)$")
SKIP_DIRS = {".git", ".drun", "node_modules", "target", "__pycache__"}


def scan_text(label, text):
    out = []
    for n, line in enumerate(text.splitlines(), 1):
        for name, rx in RULES:
            if rx.search(line):
                out.append(f"{label}:{n}: {name}")
    return out


def _git(root, *args):
    r = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True)
    return r


def tracked_and_untracked(root):
    root = pathlib.Path(root)
    r = _git(root, "ls-files", "-co", "--exclude-standard", "-z")
    if r.returncode == 0:
        return [pathlib.Path(p) for p in r.stdout.split("\0") if p]
    return [p.relative_to(root) for p in root.rglob("*") if p.is_file() and not (set(p.parts) & SKIP_DIRS)]


def scan_tree(root):
    root = pathlib.Path(root)
    out = []
    for rel in tracked_and_untracked(root):
        s = rel.as_posix()
        if SUSPECT_FILES.search(s):
            out.append(f"{s}: forbidden-file (secret/state file must be git-ignored)")
            continue
        p = root / rel
        if not p.is_file():
            continue
        try:
            text = p.read_text()
        except (UnicodeDecodeError, OSError):
            continue
        out += scan_text(s, text)
    return out


def scan_history(root):
    """Scan every added line and commit message in all refs."""
    r = _git(root, "log", "--all", "-p", "--no-color", "--format=commit %H%n%an <%ae>%n%cn <%ce>%n%B")
    if r.returncode != 0:
        no_history = ("does not have any commits", "bad default revision", "not a git repository")
        return [] if any(text in r.stderr for text in no_history) else [
            f"git log failed: {r.stderr.strip()}"
        ]
    out, commit, n = [], "?", 0
    for line in r.stdout.splitlines():
        if line.startswith("commit ") and re.fullmatch(r"commit [0-9a-f]{40}", line):
            commit, n = line[7:19], 0
            continue
        if line.startswith("-") and not line.startswith("---"):
            continue  # removed lines were an earlier state; the + side of that commit is what matters
        n += 1
        for name, rx in RULES:
            if rx.search(line):
                out.append(f"history@{commit}: {name}")
    return sorted(set(out))


def check_identity(root):
    r = _git(root, "log", "--all", "--format=%an <%ae>|%cn <%ce>")
    if r.returncode != 0:
        return []
    want = f"{NEUTRAL_NAME} <{NEUTRAL_EMAIL}>"
    bad = {x for line in r.stdout.splitlines() for x in line.split("|") if x and x != want}
    return [f"identity: commit identity {b!r} is not {want!r}" for b in sorted(bad)]


def scan_all(root):
    return scan_tree(root) + scan_history(root) + check_identity(root)
