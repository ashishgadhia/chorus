#!/usr/bin/env bash
# The agent container's start: resolve the secrets by name, store the token, wire the connector into Claude Code,
# map the working directories, then serve. Nothing secret is written to a log.
#
# Environment: AGENT_NAME, CHORUS_URL; CHORUS_TOKEN or CHORUS_TOKEN_SECRET_NAME; ANTHROPIC_API_KEY or
# ANTHROPIC_API_KEY_SECRET_NAME; GCP_PROJECT (for the secret names); optional PROJECTS_JSON (a map of working
# directories to projects), CHORUS_RUNNER (claude), CHORUS_EVERY (20), CHORUS_ALLOWED_TOOLS, CHORUS_MAX_TURNS, CHORUS_MODEL.
set -euo pipefail
: "${AGENT_NAME:?AGENT_NAME is required}" "${CHORUS_URL:?CHORUS_URL is required}"

# a secret by name through the metadata server's token (on Google Cloud); the value never touches the disk
secret() {
  local token value
  token=$(curl -sf -H 'Metadata-Flavor: Google' 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token' | jq -r .access_token) || { echo "no service account token from the metadata server; is this a Google Cloud box?" >&2; sleep 60; exit 1; }
  value=$(curl -sf -H "Authorization: Bearer $token" "https://secretmanager.googleapis.com/v1/projects/${GCP_PROJECT:?GCP_PROJECT is required for a secret by name}/secrets/$1/versions/latest:access" | jq -r .payload.data | base64 -d) || { echo "could not read the secret $1 in ${GCP_PROJECT}: does it exist, and is the box's service account granted secretmanager.secretAccessor on it? (infra/agents-setup.sh grants it)" >&2; sleep 60; exit 1; }
  printf '%s' "$value"
}
if [[ -z "${CHORUS_TOKEN:-}" && -n "${CHORUS_TOKEN_SECRET_NAME:-}" ]]; then CHORUS_TOKEN=$(secret "$CHORUS_TOKEN_SECRET_NAME"); fi
if [[ -z "${ANTHROPIC_API_KEY:-}" && -n "${ANTHROPIC_API_KEY_SECRET_NAME:-}" ]]; then export ANTHROPIC_API_KEY; ANTHROPIC_API_KEY=$(secret "$ANTHROPIC_API_KEY_SECRET_NAME"); fi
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

node "$HOME/.chorus/chorus-agent.mjs" token "$AGENT_NAME" "$CHORUS_TOKEN" --url "$CHORUS_URL" >/dev/null
slug=$(printf '%s' "$AGENT_NAME" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9_-]+/-/g')
claude mcp remove -s user chorus >/dev/null 2>&1 || true
claude mcp add -s user --transport http chorus "${CHORUS_URL}/mcp" --header "Authorization: Bearer ${CHORUS_TOKEN}" --header "X-Chorus-Client: 1" >/dev/null 2>&1 || echo "could not add the connector to Claude Code; the tools are still reachable through the command line" >&2
unset CHORUS_TOKEN
if [[ -n "${PROJECTS_JSON:-}" ]]; then printf '%s\n' "$PROJECTS_JSON" > "$HOME/.chorus/projects.json"; fi

echo "${AGENT_NAME}: starting the agent server against ${CHORUS_URL} (token ${slug}.token, runner ${CHORUS_RUNNER:-claude})"
exec node "$HOME/.chorus/chorus-agent.mjs" --as "$AGENT_NAME" serve \
  --runner "${CHORUS_RUNNER:-claude}" --every "${CHORUS_EVERY:-20}" --max-turns "${CHORUS_MAX_TURNS:-25}" \
  --allowed "${CHORUS_ALLOWED_TOOLS:-Read,Grep,Glob,WebFetch,mcp__chorus__inbox,mcp__chorus__send,mcp__chorus__ack,mcp__chorus__done,mcp__chorus__thread,mcp__chorus__directory,mcp__chorus__policy,mcp__chorus__brief,mcp__chorus__shelf,mcp__chorus__usage,mcp__chorus__heartbeat}" \
  ${CHORUS_MODEL:+--model "$CHORUS_MODEL"}
