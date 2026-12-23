# Official Stellar image: Rust 1.100.1 and stellar-cli 30.0.1, which strips unused
# contract metadata from the WASM. Pinned by tag; rustfmt and clippy are added.
FROM stellar/stellar-cli:30.0.1-rust1.100.1-slim-trixie
RUN rustup component add rustfmt clippy
ENTRYPOINT []
WORKDIR /work
