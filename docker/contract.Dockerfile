# Official Stellar image: Rust 1.100.1 and stellar-cli 30.0.1, which strips unused
# contract metadata from the WASM. Pinned by digest; rustfmt and clippy are added.
FROM stellar/stellar-cli:30.0.1-rust1.100.1-slim-trixie@sha256:64719baf40d73d2eaada518b3e8e71612324716fb199966a4d82ee602af05fe3
RUN rustup component add rustfmt clippy
ENTRYPOINT []
WORKDIR /work
