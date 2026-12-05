#!/bin/bash
# Startup script for the agents box (Container-Optimized OS): mount the agents' disk, pull the agent image and run one
# container per agent named in the instance metadata, each with its home on the disk. A laptop in the cloud: the
# agent's memory, transcripts, repositories, scratch and sign-in persist across restarts, image rolls and a rebuilt
# box. Each container resolves its own secrets by name with the box's service account; nothing secret passes through
# this script or the docker command line. Re-run on every boot and reset.
set -euo pipefail
md() { curl -sf -H 'Metadata-Flavor: Google' "http://metadata.google.internal/computeMetadata/v1/instance/attributes/$1"; }
IMAGE=$(md chorus-agents-image)
AGENTS=$(md chorus-agents)
URL=$(md chorus-url)
PROJECT=$(md chorus-project)
PROJECTS_JSON=$(md chorus-agents-projects || true)
AUTH=$(md chorus-agents-auth || true); AUTH=${AUTH:-api-key}   # api-key: the model key by secret name · token: the owner's one-year claude.ai sign-in token by secret name (claude setup-token) · login: the owner signs in from the Terminal on the console

# the agents' disk (infra/agents-disk.sh attaches it as chorus-data): formatted on first use, mounted at /mnt/disks/chorus
DEV=/dev/disk/by-id/google-chorus-data
if [ -e "$DEV" ]; then
  if ! blkid -s TYPE -o value "$DEV" >/dev/null 2>&1; then mkfs.ext4 -m 0 -E lazy_itable_init=0,lazy_journal_init=0,discard "$DEV"; echo "formatted the agents' disk"; fi
  mkdir -p /mnt/disks/chorus
  mountpoint -q /mnt/disks/chorus || mount -o discard,defaults "$DEV" /mnt/disks/chorus
  DATA=/mnt/disks/chorus/agents
else
  echo "no agents' disk is attached (infra/agents-disk.sh); the homes live on the boot disk and do not survive a rebuilt box" >&2
  DATA=/var/chorus/agents
fi
mkdir -p "$DATA"

mkdir -p /var/chorus/docker
export DOCKER_CONFIG=/var/chorus/docker   # /root is read-only on COS
if ! docker-credential-gcr configure-docker --registries="${IMAGE%%/*}" >/dev/null 2>&1; then
  TOKEN=$(curl -sf -H 'Metadata-Flavor: Google' 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token' | sed -E 's/.*"access_token" *: *"([^"]+)".*/\1/')
  [ -n "$TOKEN" ] && echo "$TOKEN" | docker login -u oauth2accesstoken --password-stdin "https://${IMAGE%%/*}" >/dev/null
fi
# every deploy leaves an image behind (1.5 GB each, Chromium and Claude Code inside) and the docker disk is 26 GB: keep
# only what a container runs, or the pull fails with no space left and the box restarts the old containers (Dec 5)
docker image prune -af >/dev/null 2>&1 || true
docker pull "$IMAGE"

IFS=',' read -ra NAMES <<< "$AGENTS"
for name in "${NAMES[@]}"; do
  name=$(echo "$name" | sed -E 's/^ +| +$//g'); [ -n "$name" ] || continue
  slug=$(printf '%s' "$name" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9_-]+/-/g')
  HOME_DIR="$DATA/${slug}/home"
  if [ ! -d "$HOME_DIR" ]; then   # the first boot on this layout: carry over the split folders an earlier boot script kept on the boot disk
    mkdir -p "$HOME_DIR"
    if [ -d "/var/chorus/agents/${slug}/claude" ]; then cp -a "/var/chorus/agents/${slug}/claude" "$HOME_DIR/.claude"; fi
    if [ -d "/var/chorus/agents/${slug}/work" ]; then cp -a "/var/chorus/agents/${slug}/work" "$HOME_DIR/work"; fi
    mkdir -p "$HOME_DIR/.claude" "$HOME_DIR/work"
    chown -R 1000:1000 "$DATA/${slug}"
  fi
  docker rm -f "agent-${slug}" >/dev/null 2>&1 || true
  KEY=(-e ANTHROPIC_API_KEY_SECRET_NAME=chorus-agents-anthropic-api-key)
  [ "$AUTH" = "login" ] && KEY=(-e CHORUS_AUTH=login)
  [ "$AUTH" = "token" ] && KEY=(-e CHORUS_AUTH=token -e CLAUDE_CODE_OAUTH_TOKEN_SECRET_NAME=chorus-agents-oauth-token)
  docker run -d --name "agent-${slug}" --restart unless-stopped --init --log-driver json-file --log-opt max-size=20m --log-opt max-file=5 --shm-size=1g \
    -v "$HOME_DIR:/home/node" \
    -e AGENT_NAME="$name" -e CHORUS_URL="$URL" -e GCP_PROJECT="$PROJECT" \
    -e CHORUS_TOKEN_SECRET_NAME="chorus-agent-${slug}-token" "${KEY[@]}" \
    -e CHORUS_HOST_CONTAINER="agent-${slug}" -e CHORUS_HOST_IMAGE="${IMAGE##*/}" \
    ${PROJECTS_JSON:+-e PROJECTS_JSON="$PROJECTS_JSON"} \
    "$IMAGE"
  echo "started agent-${slug} (home ${HOME_DIR}, auth ${AUTH})"
done
