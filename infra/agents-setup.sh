#!/usr/bin/env bash
# One-time setup of the agents box: the service account the containers run as, the secrets they read by name, and
# the Container-Optimized OS instance that runs one container per agent named in its metadata. Idempotent.
#
#   PROJECT=ai-tech-solutions-479919 CHORUS_URL=https://chorus.35-227-40-6.nip.io AGENTS="chorus-test-agent-1,chorus-test-agent-2" infra/agents-setup.sh
#
# Secrets, by name, values set by a person (never by this script):
#   chorus-agents-anthropic-api-key                the model key the agents bill to (AUTH=api-key)
#   chorus-agents-oauth-token                      the owner's one-year claude.ai sign-in token, from claude setup-token (AUTH=token)
#   chorus-agent-<slug>-token                      one per agent; infra/agent-token-secret.sh writes it from ~/.chorus
# The IAM bindings may need to be run by a person with the right to grant them. The agent list holds commas, so the
# metadata uses gcloud's alternate delimiter (^;^).
set -euo pipefail
PROJECT="${PROJECT:?set PROJECT}"
REGION="${REGION:-us-east1}"
ZONE="${ZONE:-us-east1-b}"
CHORUS_URL="${CHORUS_URL:?set CHORUS_URL (the public Chorus endpoint)}"
AGENTS="${AGENTS:?set AGENTS (comma-separated agent names)}"
MACHINE="${MACHINE:-e2-medium}"   # a browser in each container wants the memory; e2-small ran the canaries without one
AUTH="${AUTH:-api-key}"   # api-key: the model key by secret name · token: the owner's one-year claude.ai sign-in token by secret name · login: the owner signs in from the Terminal on the console
SA="chorus-agents@${PROJECT}.iam.gserviceaccount.com"
IMAGE="${IMAGE:-${REGION}-docker.pkg.dev/${PROJECT}/chorus/chorus-agent:latest}"
slug() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9_-]+/-/g'; }
say() { printf '\n== %s\n' "$*"; }

say "service account: chorus-agents"
gcloud iam service-accounts describe "$SA" --project "$PROJECT" >/dev/null 2>&1 || gcloud iam service-accounts create chorus-agents --display-name "Chorus agents" --project "$PROJECT"
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  if gcloud projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$SA" --role roles/logging.logWriter --condition=None >/dev/null 2>&1; then break; fi
  echo "  waiting for the service account to be bindable ($i)"; sleep 5
done
gcloud projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$SA" --role roles/artifactregistry.reader --condition=None >/dev/null

say "secrets (access granted by name; values are a person's)"
SECRETS=(chorus-agents-anthropic-api-key chorus-agents-oauth-token)
IFS=',' read -ra NAMES <<< "$AGENTS"
for n in "${NAMES[@]}"; do SECRETS+=("chorus-agent-$(slug "$n")-token"); done
for s in "${SECRETS[@]}"; do
  if gcloud secrets describe "$s" --project "$PROJECT" >/dev/null 2>&1; then
    gcloud secrets add-iam-policy-binding "$s" --member "serviceAccount:$SA" --role roles/secretmanager.secretAccessor --project "$PROJECT" >/dev/null && echo "  $s: accessor granted"
  else
    echo "  $s: MISSING (gcloud secrets create $s --replication-policy automatic --project $PROJECT; then a version from a file or stdin)"
  fi
done

say "instance: chorus-agents (${MACHINE}, COS; no inbound ports; one container per agent)"
if gcloud compute instances describe chorus-agents --zone "$ZONE" --project "$PROJECT" >/dev/null 2>&1; then
  gcloud compute instances add-metadata chorus-agents --zone "$ZONE" --project "$PROJECT" --metadata "^;^chorus-agents=${AGENTS};chorus-url=${CHORUS_URL};chorus-project=${PROJECT};chorus-agents-image=${IMAGE};chorus-agents-auth=${AUTH}" --metadata-from-file startup-script=infra/agents-boot.sh
  echo "  metadata updated; reset the instance to apply: gcloud compute instances reset chorus-agents --zone $ZONE --project $PROJECT"
else
  gcloud compute instances create chorus-agents --zone "$ZONE" --project "$PROJECT" \
    --machine-type "$MACHINE" --image-family cos-stable --image-project cos-cloud --boot-disk-size 30GB \
    --service-account "$SA" --scopes cloud-platform --tags chorus-agents \
    --metadata "^;^chorus-agents=${AGENTS};chorus-url=${CHORUS_URL};chorus-project=${PROJECT};chorus-agents-image=${IMAGE};chorus-agents-auth=${AUTH}" \
    --metadata-from-file startup-script=infra/agents-boot.sh
fi
echo
echo "done. Logs: gcloud compute ssh chorus-agents --zone $ZONE --project $PROJECT -- sudo docker logs -f agent-$(slug "${NAMES[0]}")"
echo "the agents' disk, so the homes survive a rebuilt box: PROJECT=$PROJECT infra/agents-disk.sh"
