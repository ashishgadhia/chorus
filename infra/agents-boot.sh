#!/bin/bash
# Startup script for the agents box (Container-Optimized OS): pull the agent image and run one container per agent
# named in the instance metadata. Each container resolves its own secrets by name with the box's service account;
# nothing secret passes through this script or the docker command line. Re-run on every boot and reset.
set -euo pipefail
md() { curl -sf -H 'Metadata-Flavor: Google' "http://metadata.google.internal/computeMetadata/v1/instance/attributes/$1"; }
IMAGE=$(md chorus-agents-image)
AGENTS=$(md chorus-agents)
URL=$(md chorus-url)
PROJECT=$(md chorus-project)
PROJECTS_JSON=$(md chorus-agents-projects || true)

mkdir -p /var/chorus/docker
export DOCKER_CONFIG=/var/chorus/docker   # /root is read-only on COS
if ! docker-credential-gcr configure-docker --registries="${IMAGE%%/*}" >/dev/null 2>&1; then
  TOKEN=$(curl -sf -H 'Metadata-Flavor: Google' 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token' | sed -E 's/.*"access_token" *: *"([^"]+)".*/\1/')
  [ -n "$TOKEN" ] && echo "$TOKEN" | docker login -u oauth2accesstoken --password-stdin "https://${IMAGE%%/*}" >/dev/null
fi
docker pull "$IMAGE"

IFS=',' read -ra NAMES <<< "$AGENTS"
for name in "${NAMES[@]}"; do
  name=$(echo "$name" | sed -E 's/^ +| +$//g'); [ -n "$name" ] || continue
  slug=$(printf '%s' "$name" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9_-]+/-/g')
  mkdir -p "/var/chorus/agents/${slug}/claude" "/var/chorus/agents/${slug}/work"; chown -R 1000:1000 "/var/chorus/agents/${slug}"
  docker rm -f "agent-${slug}" >/dev/null 2>&1 || true
  docker run -d --name "agent-${slug}" --restart unless-stopped --log-driver json-file --log-opt max-size=20m --log-opt max-file=5 \
    -v "/var/chorus/agents/${slug}/claude:/home/node/.claude" -v "/var/chorus/agents/${slug}/work:/home/node/work" \
    -e AGENT_NAME="$name" -e CHORUS_URL="$URL" -e GCP_PROJECT="$PROJECT" \
    -e CHORUS_TOKEN_SECRET_NAME="chorus-agent-${slug}-token" -e ANTHROPIC_API_KEY_SECRET_NAME=chorus-agents-anthropic-api-key \
    -e CHORUS_HOST_CONTAINER="agent-${slug}" -e CHORUS_HOST_IMAGE="${IMAGE##*/}" \
    ${PROJECTS_JSON:+-e PROJECTS_JSON="$PROJECTS_JSON"} \
    "$IMAGE"
  echo "started agent-${slug}"
done
