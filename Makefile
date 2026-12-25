# policyci: every target runs inside Docker (pinned image). Nothing is installed on the host.
# Only `make build` and `make verify-online` need network. All other targets run with --network none.
IMAGE ?= policyci-tools:s01
RUN   := scripts/dockerrun.sh
NODE_RUN := scripts/noderun.sh
NODE  ?= node
PYTHON ?= python
LINT  := $(RUN) python -m policyci_lint

.PHONY: build test test-browser test-contract build-contract lint verify verify-online report reset demo clean clean-clone-check check preview help

help:
	@echo "targets: build demo check preview test test-browser test-contract build-contract lint verify verify-online report reset"
	@echo "        clean clean-clone-check help (see README.md)"

build:
	docker build -q -t $(IMAGE) docker
	NET=1 $(NODE_RUN) npm ci --ignore-scripts --no-audit --no-fund

test:
	$(NODE_RUN) node --test verify/test/*.test.mjs runner/test/*.test.mjs
	$(NODE_RUN) node --test report/test/*.test.mjs
	$(NODE_RUN) node --test live/test/*.test.mjs
	$(NODE_RUN) node --test agent/test/*.test.mjs
	$(RUN) $(PYTHON) -m unittest discover -s verify/lint/tests -v

# the built site in a real browser (first run downloads the Playwright image); LIVE=1 also runs the calls on testnet
test-browser: report
	scripts/browser.sh

# what each key may do on a testnet smart account; fails when it finds a problem
check:
	@test -n "$(ACCOUNT)" || { echo "usage: make check ACCOUNT=C... [KEY=...] [JSON=1]"; exit 2; }
	@NET=1 $(NODE_RUN) node live/cli.mjs check "$(ACCOUNT)" $(if $(KEY),--key "$(KEY)") $(if $(JSON),--json)

# the same answer for a permission change that is not signed yet; fails when it leaves a problem
preview:
	@test -n "$(TX)" || { echo "usage: make preview TX=<base64 XDR or file> [KEY=...] [JSON=1]"; exit 2; }
	@NET=1 $(NODE_RUN) node live/cli.mjs preview "$(TX)" $(if $(KEY),--key "$(KEY)") $(if $(JSON),--json)

# needs network on the first run, to download Rust and the crates
test-contract:
	scripts/contract.sh test

# rebuilds the WASM and compares source, published and rebuilt hashes with MANIFEST.json
build-contract:
	scripts/contract.sh build

report:
	$(NODE_RUN) node report/build.mjs

# schema validity + examples + corpus/ + configs/ lint + scan of tree AND git history for
# personal machine paths, keys/secrets and non-neutral commit identity
lint:
	$(LINT) lint

PUBLISHED := evidence/published/token-matrix-results.json \
	evidence/published/blend-matrix-results.json evidence/published/blend-extra-results.json \
	evidence/published/two-accounts-results.json

# offline: the published evidence
verify:
	@scripts/check-predictions.sh
	@set -e; for f in $(PUBLISHED); do echo "== $$f"; $(NODE_RUN) node verify/cli.mjs verify --input $$f; done

# network: re-reads every published transaction from Horizon and Soroban RPC
verify-online:
	@scripts/verify-online.sh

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
