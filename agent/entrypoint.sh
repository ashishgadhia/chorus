#!/usr/bin/env bash
# The agent container's start: resolve the secrets by name, store the token, wire the connector into Claude Code,
# write the agent's settings once, start the terminal daemon, then serve. Nothing secret is written to a log.
#
# Environment: AGENT_NAME, CHORUS_URL; CHORUS_TOKEN or CHORUS_TOKEN_SECRET_NAME; the model key as ANTHROPIC_API_KEY or
# ANTHROPIC_API_KEY_SECRET_NAME; or CHORUS_AUTH=token with CLAUDE_CODE_OAUTH_TOKEN or CLAUDE_CODE_OAUTH_TOKEN_SECRET_NAME,
# the owner's one-year claude.ai sign-in token (claude setup-token), so every run draws on that seat with nothing to
# sign in to here; or CHORUS_AUTH=login for no credential at all (the owner signs in to claude.ai from the Terminal
# on the console; the server waits for the sign-in and says so);
# GCP_PROJECT (for the secret names); optional PROJECTS_JSON (a map of working directories to projects),
# CHORUS_RUNNER (claude), CHORUS_EVERY (20), CHORUS_ALLOWED_TOOLS, CHORUS_MAX_TURNS, CHORUS_MODEL.
# /home/node is the agent's home on the agents' disk: memory, transcripts, settings, repositories, scratch, sign-in, the desk
# (in: what the owner hands the agent; out: what the agent made for the owner; work: the workbench; shown on the console's
# Files tab) and the browser's profile.
set -euo pipefail
: "${AGENT_NAME:?AGENT_NAME is required}" "${CHORUS_URL:?CHORUS_URL is required}"
OPT="${CHORUS_OPT:-/opt/chorus}"

# a secret by name through the metadata server's token (on Google Cloud); the value never touches the disk
secret() {
  local token value
  token=$(curl -sf -H 'Metadata-Flavor: Google' 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token' | jq -r .access_token) || { echo "no service account token from the metadata server; is this a Google Cloud box?" >&2; sleep 60; exit 1; }
  value=$(curl -sf -H "Authorization: Bearer $token" "https://secretmanager.googleapis.com/v1/projects/${GCP_PROJECT:?GCP_PROJECT is required for a secret by name}/secrets/$1/versions/latest:access" | jq -r .payload.data | base64 -d) || { echo "could not read the secret $1 in ${GCP_PROJECT}: does it exist, and is the box's service account granted secretmanager.secretAccessor on it? (infra/agents-setup.sh grants it)" >&2; sleep 60; exit 1; }
  printf '%s' "$value"
}
if [[ -z "${CHORUS_TOKEN:-}" && -n "${CHORUS_TOKEN_SECRET_NAME:-}" ]]; then CHORUS_TOKEN=$(secret "$CHORUS_TOKEN_SECRET_NAME"); fi
if [[ "${CHORUS_AUTH:-}" == "login" || "${CHORUS_AUTH:-}" == "token" ]]; then unset ANTHROPIC_API_KEY ANTHROPIC_API_KEY_SECRET_NAME; fi   # a key would outrank the sign-in
if [[ -z "${ANTHROPIC_API_KEY:-}" && -n "${ANTHROPIC_API_KEY_SECRET_NAME:-}" ]]; then export ANTHROPIC_API_KEY; ANTHROPIC_API_KEY=$(secret "$ANTHROPIC_API_KEY_SECRET_NAME"); fi
if [[ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" && -n "${CLAUDE_CODE_OAUTH_TOKEN_SECRET_NAME:-}" ]]; then export CLAUDE_CODE_OAUTH_TOKEN; CLAUDE_CODE_OAUTH_TOKEN=$(secret "$CLAUDE_CODE_OAUTH_TOKEN_SECRET_NAME"); fi   # the owner's one-year claude.ai sign-in, by name
: "${CHORUS_TOKEN:?CHORUS_TOKEN or CHORUS_TOKEN_SECRET_NAME is required}"

# where this container runs, for the roster and the topology: the box and zone from the metadata server when there is one
if [[ -z "${CHORUS_HOST_KIND:-}" ]]; then
  export CHORUS_HOST_KIND=container
  box=$(curl -sf -m 2 -H 'Metadata-Flavor: Google' 'http://metadata.google.internal/computeMetadata/v1/instance/name' 2>/dev/null || true)
  zone=$(curl -sf -m 2 -H 'Metadata-Flavor: Google' 'http://metadata.google.internal/computeMetadata/v1/instance/zone' 2>/dev/null | sed 's#.*/##' || true)
  if [[ -n "$box" ]]; then export CHORUS_HOST_PROVIDER=gcp CHORUS_HOST_BOX="$box" CHORUS_HOST_NAME="$box"; [[ -n "$zone" ]] && export CHORUS_HOST_ZONE="$zone"; else export CHORUS_HOST_NAME="${HOSTNAME:-container}"; fi
fi

git config --global user.name "$AGENT_NAME"
git config --global user.email "${AGENT_EMAIL:-${AGENT_NAME// /-}@agents.chorus.invalid}"
git config --global init.defaultBranch main

# the agent's settings, written once: after that the files on the disk are the truth (edit them from the Terminal)
mkdir -p "$HOME/.claude" "$HOME/work" "${CHORUS_IN:-$HOME/in}" "${CHORUS_OUT:-$HOME/out}"
if [[ -d "$HOME/desk" && ! -L "$HOME/desk" ]]; then   # a home from before the trays: what was on the desk is in the out tray now
  cp -an "$HOME/desk/." "${CHORUS_OUT:-$HOME/out}/" 2>/dev/null && rm -rf "$HOME/desk"
fi
if [[ ! -f "$HOME/.claude/settings.json" ]]; then cat > "$HOME/.claude/settings.json" <<'JSON'
{
  "cleanupPeriodDays": 3650,
  "permissions": {
    "allow": ["Read", "Glob", "Grep", "Edit", "Write", "WebFetch", "Bash(git *)", "Bash(npm *)", "Bash(node *)", "Bash(ls *)", "Bash(cat *)", "Bash(pwd)", "mcp__chorus__*", "mcp__browser"]
  }
}
JSON
fi
if [[ -f "$HOME/.claude/settings.json" ]] && ! grep -q '"mcp__browser"' "$HOME/.claude/settings.json"; then   # a home from before the browser tools: allow them once, as a fresh home would
  tmp=$(mktemp) && jq '.permissions.allow = ((.permissions.allow // []) + ["mcp__browser"] | unique)' "$HOME/.claude/settings.json" > "$tmp" && mv "$tmp" "$HOME/.claude/settings.json" || rm -f "$tmp"
fi
if [[ ! -f "$HOME/.tmux.conf" ]]; then printf '%s\n' 'set -g status off' 'set -g window-size latest' 'set -g history-limit 20000' 'set -g default-terminal "xterm-256color"' 'set -sg escape-time 10' > "$HOME/.tmux.conf"; fi

node "$OPT/chorus-agent.mjs" token "$AGENT_NAME" "$CHORUS_TOKEN" --url "$CHORUS_URL" >/dev/null
slug=$(printf '%s' "$AGENT_NAME" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9_-]+/-/g')
claude mcp remove -s user chorus >/dev/null 2>&1 || true
claude mcp add -s user --transport http chorus "${CHORUS_URL}/mcp" --header "Authorization: Bearer ${CHORUS_TOKEN}" --header "X-Chorus-Client: 1" >/dev/null 2>&1 || echo "could not add the connector to Claude Code; the tools are still reachable through the command line" >&2
# the browser tools: an MCP server of this container's own that drives the Chromium beside the daemon (the one the owner watches on the Browser tab)
claude mcp remove -s user browser >/dev/null 2>&1 || true
claude mcp add -s user browser -- node "$OPT/browser-tools.mjs" >/dev/null 2>&1 || echo "could not add the browser tools to Claude Code" >&2
unset CHORUS_TOKEN
if [[ -n "${PROJECTS_JSON:-}" ]]; then printf '%s\n' "$PROJECTS_JSON" > "$HOME/.chorus/projects.json"; fi

# the terminal daemon: connects outward to Chorus as this agent and, when the owner opens the Terminal on the console,
# attaches the tmux session where an interactive Claude Code runs here; restarted if it ever stops
( while true; do node "$OPT/terminal.mjs"; sleep 5; done ) &

echo "${AGENT_NAME}: starting the agent server against ${CHORUS_URL} (token ${slug}.token, runner ${CHORUS_RUNNER:-claude}, auth ${CHORUS_AUTH:-api-key})"
exec node "$OPT/chorus-agent.mjs" --as "$AGENT_NAME" serve \
  --runner "${CHORUS_RUNNER:-claude}" --every "${CHORUS_EVERY:-20}" --max-turns "${CHORUS_MAX_TURNS:-25}" \
  --allowed "${CHORUS_ALLOWED_TOOLS:-Read,Grep,Glob,WebFetch,mcp__chorus__inbox,mcp__chorus__send,mcp__chorus__ack,mcp__chorus__done,mcp__chorus__thread,mcp__chorus__directory,mcp__chorus__policy,mcp__chorus__brief,mcp__chorus__onboarding,mcp__chorus__shelf,mcp__chorus__publish,mcp__chorus__artifacts,mcp__chorus__usage,mcp__chorus__heartbeat,mcp__chorus__handoff,mcp__browser,mcp__claude_ai_Claude_Docs}" \
  ${CHORUS_MODEL:+--model "$CHORUS_MODEL"}
