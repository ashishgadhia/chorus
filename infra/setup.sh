#!/usr/bin/env bash
# One-time setup of Chorus on Google Cloud: the Artifact Registry repository, the service account, the static address,
# the firewall rule, the instance template and the managed instance group of one with autohealing. Idempotent: each
# step skips what exists. Secrets are never read here; the service account is granted access to them by NAME.
#
#   PROJECT=ai-tech-solutions-479919 CHORUS_HOSTNAME=chorus.35-227-40-6.nip.io infra/setup.sh
#
# Required secrets in Secret Manager before the first deploy (values set by a person, never by this script):
#   chorus-mongodb-uri, chorus-session-secret, chorus-google-client-id, chorus-google-client-secret, chorus-sendgrid-api-key,
#   chorus-anthropic-api-key (the governance reading)
set -euo pipefail
PROJECT="${PROJECT:?set PROJECT}"
REGION="${REGION:-us-east1}"
ZONE="${ZONE:-us-east1-b}"
HOSTNAME_="${CHORUS_HOSTNAME:?set CHORUS_HOSTNAME (the public name; not HOSTNAME, which bash fills with the machine name)}"
MACHINE="${MACHINE:-e2-small}"
SA="chorus-vm@${PROJECT}.iam.gserviceaccount.com"
REPO_URL="${REGION}-docker.pkg.dev/${PROJECT}/chorus/chorus"
SECRETS=(chorus-mongodb-uri chorus-session-secret chorus-google-client-id chorus-google-client-secret chorus-sendgrid-api-key chorus-anthropic-api-key)

say() { printf '\n== %s\n' "$*"; }

say "services"
gcloud services enable compute.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com secretmanager.googleapis.com logging.googleapis.com --project "$PROJECT"

say "artifact registry: chorus"
gcloud artifacts repositories describe chorus --location "$REGION" --project "$PROJECT" >/dev/null 2>&1 || gcloud artifacts repositories create chorus --repository-format docker --location "$REGION" --project "$PROJECT" --description "Chorus images"

say "service account: chorus-vm"
gcloud iam service-accounts describe "$SA" --project "$PROJECT" >/dev/null 2>&1 || gcloud iam service-accounts create chorus-vm --display-name "Chorus VM" --project "$PROJECT"
# a new service account takes a few seconds to be bindable
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  if gcloud projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$SA" --role roles/logging.logWriter --condition=None >/dev/null 2>&1; then break; fi
  echo "  waiting for the service account to be bindable ($i)"; sleep 5
done
gcloud projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$SA" --role roles/monitoring.metricWriter --condition=None >/dev/null
gcloud projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$SA" --role roles/artifactregistry.reader --condition=None >/dev/null
for s in "${SECRETS[@]}"; do
  if gcloud secrets describe "$s" --project "$PROJECT" >/dev/null 2>&1; then
    gcloud secrets add-iam-policy-binding "$s" --member "serviceAccount:$SA" --role roles/secretmanager.secretAccessor --project "$PROJECT" >/dev/null
    echo "  $s: accessor granted"
  else
    echo "  $s: MISSING — create it (gcloud secrets create $s --replication-policy automatic; then add a version from a file or stdin), then rerun"
  fi
done

say "certificate store bucket: chorus-tls-${PROJECT} (Caddy's data survives a recreated instance)"
gcloud storage buckets describe "gs://chorus-tls-${PROJECT}" --project "$PROJECT" >/dev/null 2>&1 || gcloud storage buckets create "gs://chorus-tls-${PROJECT}" --project "$PROJECT" --location "$REGION" --uniform-bucket-level-access --public-access-prevention
gcloud storage buckets add-iam-policy-binding "gs://chorus-tls-${PROJECT}" --member "serviceAccount:$SA" --role roles/storage.objectAdmin --project "$PROJECT" >/dev/null

say "static address: chorus-ip"
gcloud compute addresses describe chorus-ip --region "$REGION" --project "$PROJECT" >/dev/null 2>&1 || gcloud compute addresses create chorus-ip --region "$REGION" --project "$PROJECT"
IP=$(gcloud compute addresses describe chorus-ip --region "$REGION" --project "$PROJECT" --format 'value(address)')
echo "  $IP  <- point $HOSTNAME_ here, and put it on the Atlas access list"

say "firewall: chorus-https (443 and 80 for the certificate challenge, tagged chorus)"
gcloud compute firewall-rules describe chorus-https --project "$PROJECT" >/dev/null 2>&1 || gcloud compute firewall-rules create chorus-https --project "$PROJECT" --direction INGRESS --allow tcp:443,tcp:80 --target-tags chorus --source-ranges 0.0.0.0/0
gcloud compute firewall-rules describe chorus-health --project "$PROJECT" >/dev/null 2>&1 || gcloud compute firewall-rules create chorus-health --project "$PROJECT" --direction INGRESS --allow tcp:3200 --target-tags chorus --source-ranges 130.211.0.0/22,35.191.0.0/16

say "health check: chorus-health (GET /health on 3200)"
gcloud compute health-checks describe chorus-health --project "$PROJECT" >/dev/null 2>&1 || gcloud compute health-checks create http chorus-health --project "$PROJECT" --port 3200 --request-path /health --check-interval 30s --timeout 10s --healthy-threshold 1 --unhealthy-threshold 5

say "instance template: chorus-$(date +%Y%m%d%H%M)"
# The container runs behind Caddy (HTTPS with an automatic certificate) in a second container on the same host;
# the startup script writes the compose-like config. Both come from the deploy script's template.
TEMPLATE="chorus-bootstrap"
if ! gcloud compute instance-templates describe "$TEMPLATE" --project "$PROJECT" >/dev/null 2>&1; then
  gcloud compute instance-templates create "$TEMPLATE" --project "$PROJECT" --region "$REGION" \
    --machine-type "$MACHINE" --image-family cos-stable --image-project cos-cloud --boot-disk-size 20GB \
    --service-account "$SA" --scopes cloud-platform --tags chorus --address "$IP" \
    --metadata-from-file startup-script=infra/startup.sh \
    --metadata "chorus-image=${REPO_URL}:latest,chorus-hostname=${HOSTNAME_},chorus-project=${PROJECT},chorus-tls-domain=${CHORUS_TLS_DOMAIN:-perscholas.org}"
fi

say "managed instance group: chorus (size 1, autohealing)"
if ! gcloud artifacts docker images describe "${REPO_URL}:latest" --project "$PROJECT" >/dev/null 2>&1; then
  echo "  no image at ${REPO_URL}:latest yet; the group is created on the next run, after the first build:"
  echo "    gcloud builds submit --project $PROJECT --tag ${REPO_URL}:latest ."
elif ! gcloud compute instance-groups managed describe chorus --zone "$ZONE" --project "$PROJECT" >/dev/null 2>&1; then
  gcloud compute instance-groups managed create chorus --zone "$ZONE" --project "$PROJECT" --template "$TEMPLATE" --size 1
  gcloud compute instance-groups managed update chorus --zone "$ZONE" --project "$PROJECT" --health-check chorus-health --initial-delay 300
fi

say "cloud build trigger (main → build, push, roll)"
echo "  create it in the console or with: gcloud builds triggers create github --name chorus-main --repo-owner AI-Tech-Solutions-PS --repo-name chorus --branch-pattern '^main$' --build-config cloudbuild.yaml --project $PROJECT"
say "done. Next: infra/deploy.sh <tag> after the first image is in the registry."
