# Rust toolchains and Stellar CLI releases that public smart-account builds were made with.
# The CLI is part of the recipe: it optimizes the WASM and writes its version into it.
FROM rust:1.91.1-slim-trixie@sha256:f75071363e7f4771769d4cf81b1b7b290e607f4d4459e8731f6abdcee9982dc8
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates libdbus-1-3 libudev1 git \
  && rm -rf /var/lib/apt/lists/*
RUN for rust in 1.91.1 1.99.0 1.100.1; do \
    rustup toolchain install "$rust" --profile minimal --target wasm32v1-none; done
RUN set -eu; arch=$(uname -m); \
  sum() { case "$1-$arch" in \
    27.0.0-aarch64) echo a341adcc152e1865ea61d6c332e75b3d82b1f2f32108198fac97c50878b17034;; \
    27.0.0-x86_64) echo 357bf712f6353c28cd33c794402a3c87231757a5b305e6ef1604365af4fdd556;; \
    28.1.0-aarch64) echo b1e6ab53b0dd673400110fbd665a525cd0a969449943a2990a782f20cc7abe98;; \
    28.1.0-x86_64) echo c1680deee94301d33ada7a17f98411e642a4248c727afbd2e43050d345746462;; \
    30.0.1-aarch64) echo 145785bb4bfd9711a7af1b4cf13a38ae31034421401a5fed061be35baf01373a;; \
    30.0.1-x86_64) echo 48c70074020e09af0a3ebbd2bf62d53c9aec47935e49a112d3cd90fb4e37658f;; esac; }; \
  for cli in 27.0.0 28.1.0 30.0.1; do \
    file="stellar-cli-$cli-$arch-unknown-linux-gnu.tar.gz"; \
    curl -fsSLO "https://github.com/stellar/stellar-cli/releases/download/v$cli/$file"; \
    echo "$(sum "$cli")  $file" | sha256sum -c -; \
    mkdir -p "/opt/stellar-$cli"; tar -xzf "$file" -C "/opt/stellar-$cli"; rm "$file"; done
RUN chmod -R a+rwX /usr/local/rustup
WORKDIR /work
