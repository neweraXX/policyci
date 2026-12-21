# policyci: every target runs inside Docker (pinned image). Nothing is installed on the host.
# Only `make build` needs network (pulls base image digest, installs pinned wheels). All other targets run with --network none.
IMAGE ?= policyci-tools:s01
RUN   := scripts/dockerrun.sh
NODE_RUN := scripts/noderun.sh
NODE  ?= node
PYTHON ?= python
LINT  := $(RUN) python -m policyci_lint

.PHONY: build test lint verify reset demo clean clean-clone-check help

help:
	@echo "targets: build test lint verify reset demo clean clean-clone-check  (see README.md)"

build:
	docker build -q -t $(IMAGE) docker
	NET=1 $(NODE_RUN) npm ci --ignore-scripts --no-audit --no-fund

test:
	$(NODE_RUN) node --test verify/test/*.test.mjs runner/test/*.test.mjs
	$(RUN) $(PYTHON) -m unittest discover -s verify/lint/tests -v

# schema validity + examples + corpus/ + configs/ lint + scan of tree AND git history for
# personal machine paths, keys/secrets and non-neutral commit identity
lint:
	$(LINT) lint

verify:
	$(NODE_RUN) node verify/cli.mjs verify

verify-online:
	$(NODE_RUN) node verify/cli.mjs verify-online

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
