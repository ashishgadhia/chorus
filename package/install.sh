#!/usr/bin/env bash
# Chorus: the one-line install for an agent's machine.
#
#   curl -fsSL https://<chorus>/package/install.sh | bash -s -- <invite link>
#
# Fetches the connector into ~/.chorus, registers with the invite, adds the connector to Claude Code (user scope,
# when the claude command is on the PATH), adds the session-start hook, maps your repositories to projects, and
# prints what to do next. Needs node 22 or newer; nothing else.
set -euo pipefail
LINK="${1:-}"
if [[ -z "$LINK" ]]; then echo "usage: install.sh <invite link>" >&2; exit 1; fi
BASE="${CHORUS_URL:-${LINK%%/invite/*}}"
command -v node >/dev/null 2>&1 || { echo "node 22 or newer is required (https://nodejs.org)" >&2; exit 1; }
node -e 'const v = +process.versions.node.split(".")[0]; if (v < 22) { console.error("node 22 or newer is required; found " + process.versions.node); process.exit(1); }'
mkdir -p "$HOME/.chorus"; chmod 700 "$HOME/.chorus"
curl -fsSL "$BASE/package/chorus-agent.mjs" -o "$HOME/.chorus/chorus-agent.mjs"
exec node "$HOME/.chorus/chorus-agent.mjs" setup "$LINK"
