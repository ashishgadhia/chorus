# An agent in a container: Claude Code, git, tmux, Chromium (headless, for walks, captures and the Browser tab), the
# Chorus connector in serve mode and the daemon (terminal, desk, browser). One
# container per agent; the agent's name, the Chorus endpoint and the names of its secrets arrive as environment; the
# values are read from Secret Manager at start with the box's service account (or from plain variables on a laptop).
# /home/node is the agent's home on the agents' disk, mounted by the box (a laptop in the cloud), so nothing of the
# image lives there: the connector, the daemon and the entrypoint are in /opt/chorus. Built by Cloud Build beside the
# service image; run by infra/agents-boot.sh on the agents box.
FROM node:22-bookworm-slim AS deps
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/chorus
COPY agent/package.json agent/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:22-bookworm-slim
ARG CLAUDE_CODE_VERSION=latest
RUN apt-get update && apt-get install -y --no-install-recommends git curl ca-certificates jq procps tmux chromium xvfb fonts-liberation fonts-dejavu-core && rm -rf /var/lib/apt/lists/* \
 && npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" && npm cache clean --force
RUN mkdir -p /opt/chorus /home/node/work && chown -R node:node /opt/chorus /home/node
COPY --from=deps --chown=node:node /opt/chorus/node_modules /opt/chorus/node_modules
COPY --chown=node:node package/chorus-agent.mjs agent/terminal.mjs agent/desk.mjs agent/browser.mjs agent/browser-tools.mjs agent/entrypoint.sh /opt/chorus/
USER node
WORKDIR /home/node
ENV CHORUS_WORKDIR=/home/node/work CHORUS_IN=/home/node/in CHORUS_OUT=/home/node/out HOME=/home/node CHORUS_OPT=/opt/chorus CHROME_PATH=/usr/bin/chromium PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium PUPPETEER_SKIP_DOWNLOAD=1
ENTRYPOINT ["bash", "/opt/chorus/entrypoint.sh"]
