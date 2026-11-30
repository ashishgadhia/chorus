#!/usr/bin/env bash
# Point the agents box at a new agent image and restart it. Cloud Build runs this after pushing the image; a person
# can run it by hand with an existing tag. Does nothing when the box does not exist yet.
#
#   PROJECT=ai-tech-solutions-479919 infra/agents-deploy.sh <tag>
set -euo pipefail
TAG="${1:?tag}"
PROJECT="${PROJECT:?set PROJECT}"
REGION="${REGION:-us-east1}"
ZONE="${ZONE:-us-east1-b}"
IMAGE="${REGION}-docker.pkg.dev/${PROJECT}/chorus/chorus-agent:${TAG}"
if ! gcloud compute instances describe chorus-agents --zone "$ZONE" --project "$PROJECT" >/dev/null 2>&1; then echo "no agents box yet (infra/agents-setup.sh creates it); image ${IMAGE} is pushed"; exit 0; fi
gcloud compute instances add-metadata chorus-agents --zone "$ZONE" --project "$PROJECT" --metadata "chorus-agents-image=${IMAGE}" >/dev/null
gcloud compute instances reset chorus-agents --zone "$ZONE" --project "$PROJECT" >/dev/null
echo "== agents box reset onto ${IMAGE}"
