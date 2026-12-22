# policyci: every target runs inside Docker (pinned image). Nothing is installed on the host.
# Only `make build` and `make verify-online` need network. All other targets run with --network none.
IMAGE ?= policyci-tools:s01
RUN   := scripts/dockerrun.sh
NODE_RUN := scripts/noderun.sh
NODE  ?= node
PYTHON ?= python
LINT  := $(RUN) python -m policyci_lint

.PHONY: build test lint verify verify-online report reset demo clean clean-clone-check help

help:
	@echo "targets: build demo test lint verify verify-online report reset clean clean-clone-check  (see README.md)"

build:
	docker build -q -t $(IMAGE) docker
	NET=1 $(NODE_RUN) npm ci --ignore-scripts --no-audit --no-fund

test:
	$(NODE_RUN) node --test verify/test/*.test.mjs runner/test/*.test.mjs
	$(NODE_RUN) node --test report/test/*.test.mjs
	$(RUN) $(PYTHON) -m unittest discover -s verify/lint/tests -v

report:
	$(NODE_RUN) node report/build.mjs

# schema validity + examples + corpus/ + configs/ lint + scan of tree AND git history for
# personal machine paths, keys/secrets and non-neutral commit identity
lint:
	$(LINT) lint

PUBLISHED := evidence/published/token-matrix-results.json evidence/published/blend-matrix-results.json evidence/published/blend-extra-results.json

# offline: the published evidence, then the 41-cell verifier fixture
verify:
	@set -e; for f in $(PUBLISHED) verify/testdata/results.json; do echo "== $$f"; $(NODE_RUN) node verify/cli.mjs verify --input $$f; done

# network: re-reads every published transaction from Horizon and Soroban RPC
verify-online:
	@set -e; for f in $(PUBLISHED); do echo "== $$f"; NET=1 $(NODE_RUN) node verify/cli.mjs verify-online --input $$f; done

# removes local state only; every runner invocation creates new testnet accounts
reset:
	rm -f state.json
	rm -rf report/out
	@echo "reset: local state removed."

demo:
	$(NODE_RUN) node scripts/demo.mjs

clean:
	find . -name __pycache__ -type d -prune -exec rm -rf {} +

clean-clone-check:
	scripts/clean-clone-check.sh
