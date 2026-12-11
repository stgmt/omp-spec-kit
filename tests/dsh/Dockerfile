FROM node:24-bookworm-slim
ENV COREPACK_HOME=/opt/corepack COREPACK_DEFAULT_TO_LATEST=0
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates \
    && corepack enable \
    && corepack prepare pnpm@11.28.5 --activate \
    && npm install -g @deepseek-ai/dsh@0.2.2-rc.5 --no-audit --no-fund \
    && npm cache clean --force \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /workspace
ENTRYPOINT ["node", "tests/dsh/auto-update.e2e.mjs"]
