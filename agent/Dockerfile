# An agent in a container: Claude Code, git, and the Chorus connector in serve mode. One container per agent; the
# agent's name, the Chorus endpoint and the names of its secrets arrive as environment; the values are read from
# Secret Manager at start with the box's service account (or from plain variables on a laptop). Built by Cloud Build
# beside the service image; run by infra/agents-boot.sh on the agents box.
FROM node:22-bookworm-slim
ARG CLAUDE_CODE_VERSION=latest
RUN apt-get update && apt-get install -y --no-install-recommends git curl ca-certificates jq procps && rm -rf /var/lib/apt/lists/* \
 && npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" && npm cache clean --force
USER node
WORKDIR /home/node
RUN mkdir -p /home/node/.chorus /home/node/work && chmod 700 /home/node/.chorus
COPY --chown=node:node package/chorus-agent.mjs /home/node/.chorus/chorus-agent.mjs
COPY --chown=node:node agent/entrypoint.sh /home/node/entrypoint.sh
ENV CHORUS_WORKDIR=/home/node/work HOME=/home/node
ENTRYPOINT ["bash", "/home/node/entrypoint.sh"]
