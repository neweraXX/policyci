# AGENTS.md: rules for any agent working in this repo

1. Docker only. Never install or run anything on the host (no npm/pnpm/yarn, pip, cargo, npx, curl-pipe-sh, no code from cloned repos). Use scripts/dockerrun.sh (non-root, only this repo mounted, --network none unless NET=1 is truly needed). Never mount a home directory, .ssh or secrets folders. Pin versions and digests.
2. Testnet only. No secrets: no real keys, tokens or .env files in repo, logs or prompts. Generated testnet keys live in RAM or git-ignored state.json only.
3. No personal machine paths in the repo. `make lint` scans tree and git history and must stay green.
4. Neutral commit identity policyci <noreply@example.invalid>. Agents do not push; the maintainer does.
5. One slice per session, in the architecture's slice order. Do not start the next slice's work.
6. Close a slice only when its acceptance passes; quote real command output. Two-round cap does not lower the bar.
7. Never claim more than evidence shows: no dangerous_blocked_correct_cause without FAILED + policy origin + same-signer SUCCESS control; no dangerous_leaked without a measured state delta; unmeasured = "not measured".
8. Constraints live in JSON Schema where expressible, in verify/lint/policyci_lint/semantic.py where not. Every new constraint needs a failing invalid fixture and a test.
9. Be honest in docs: say what is placeholder, not run, unaudited.
