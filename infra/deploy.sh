#!/usr/bin/env bash
# Roll a new image onto the instance group: a fresh instance template that pins the tag, then a rolling replace of the
# one instance. Cloud Build runs this after the push; a person can run it by hand with an existing tag.
#
#   PROJECT=ai-tech-solutions-479919 [CHORUS_HOSTNAME=<new public name>] infra/deploy.sh <tag>
set -euo pipefail
TAG="${1:?tag}"
PROJECT="${PROJECT:?set PROJECT}"
REGION="${REGION:-us-east1}"
ZONE="${ZONE:-us-east1-b}"
REPO_URL="${REGION}-docker.pkg.dev/${PROJECT}/chorus/chorus"
NEW="chorus-$(date +%Y%m%d%H%M%S)-${TAG:0:7}"
CURRENT=$(gcloud compute instance-groups managed describe chorus --zone "$ZONE" --project "$PROJECT" --format 'value(instanceTemplate)')
CURRENT_NAME="${CURRENT##*/}"
# the hostname carries over from the current template unless CHORUS_HOSTNAME overrides it
# (never plain HOSTNAME: bash sets that to the machine's own name, and it once became the site name on the box)
HOSTNAME_="${CHORUS_HOSTNAME:-}"
[ -n "$HOSTNAME_" ] || HOSTNAME_=$(gcloud compute instance-templates describe "$CURRENT_NAME" --project "$PROJECT" --format 'value(properties.metadata.items.chorus-hostname)' 2>/dev/null || gcloud compute instance-templates describe "$CURRENT_NAME" --project "$PROJECT" --format json | python3 -c 'import json,sys;print(next(i["value"] for i in json.load(sys.stdin)["properties"]["metadata"]["items"] if i["key"]=="chorus-hostname"))')
IP=$(gcloud compute addresses describe chorus-ip --region "$REGION" --project "$PROJECT" --format 'value(address)')

MACHINE=$(gcloud compute instance-templates describe "$CURRENT_NAME" --project "$PROJECT" --format 'value(properties.machineType)')
SA=$(gcloud compute instance-templates describe "$CURRENT_NAME" --project "$PROJECT" --format 'value(properties.serviceAccounts[0].email)')
echo "== template $NEW (after $CURRENT_NAME), image ${REPO_URL}:${TAG}"
gcloud compute instance-templates create "$NEW" --project "$PROJECT" --region "$REGION" \
  --machine-type "${MACHINE:-e2-small}" --image-family cos-stable --image-project cos-cloud --boot-disk-size 20GB \
  --service-account "$SA" --scopes cloud-platform --tags chorus --address "$IP" \
  --metadata-from-file startup-script=infra/startup.sh \
  --metadata "chorus-image=${REPO_URL}:${TAG},chorus-hostname=${HOSTNAME_},chorus-project=${PROJECT},chorus-tls-domain=${CHORUS_TLS_DOMAIN:-perscholas.org}"

echo "== rolling the group"
gcloud compute instance-groups managed rolling-action start-update chorus --zone "$ZONE" --project "$PROJECT" --version "template=$NEW" --max-unavailable 1 --max-surge 0 --replacement-method recreate
gcloud compute instance-groups managed wait-until chorus --zone "$ZONE" --project "$PROJECT" --version-target-reached --timeout 900
echo "== rolled: $NEW"
