# policyci: every target runs inside Docker (pinned image). Nothing is installed on the host.
# Only `make build` needs network (pulls base image digest, installs pinned wheels). All other targets run with --network none.
IMAGE ?= policyci-tools:s01
RUN   := scripts/dockerrun.sh
LINT  := $(RUN) python -m policyci_lint

.PHONY: build test lint verify reset demo clean clean-clone-check help

help:
	@echo "targets: build test lint verify reset demo clean clean-clone-check  (see README.md)"

build:
	docker build -q -t $(IMAGE) docker

test:
	$(RUN) python -m unittest discover -s verify/lint/tests -v

# schema validity + examples + corpus/ + configs/ lint + scan of tree AND git history for
# personal machine paths, keys/secrets and non-neutral commit identity
lint:
	$(LINT) lint

# PLACEHOLDER (S01): only schema + self-test of the validator on valid/invalid fixtures.
# S02 replaces this with the real verifier: Horizon/RPC checks, exit != 0 on any mismatch, mutation tests.
verify:
	@echo "verify: PLACEHOLDER (S01). Checks schema + validator self-test only; NO on-ledger verification yet (S02/S03)."
	$(LINT) schema
	$(LINT) examples
	$(RUN) python -m unittest discover -s verify/lint/tests -q -k ResultsValid -k ResultsInvalid
	@echo "verify: placeholder passed. This is not evidence."

# PLACEHOLDER: removes local state only. Real reset (new friendbot accounts) arrives with the runner (S03).
reset:
	rm -f state.json
	rm -rf report/out
	@echo "reset: local state removed (placeholder; runner not built yet)."

demo:
	@echo "demo: NOT AVAILABLE YET. The runner arrives in S03; there is no evidence to show in S01." >&2
	@exit 2

clean:
	find . -name __pycache__ -type d -prune -exec rm -rf {} +

clean-clone-check:
	scripts/clean-clone-check.sh
