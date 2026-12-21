# Tooling image for S01 (schema validation, lint, tests). No node/rust yet: added by later slices that need them.
FROM python:3.13-slim@sha256:8babce8949bb000dab731bfbba037feafc24364b72a509d4d7ef925dd4ac8fac
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_NO_CACHE_DIR=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends git \
 && rm -rf /var/lib/apt/lists/*
COPY requirements.txt /tmp/requirements.txt
RUN pip install -r /tmp/requirements.txt && rm /tmp/requirements.txt
RUN useradd --uid 10001 --create-home policyci
USER 10001
WORKDIR /work
ENV PYTHONPATH=/work/verify/lint
