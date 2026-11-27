#!/bin/bash
# Startup script for the Container-Optimized OS instance. Runs two containers with Docker (present on COS):
# Caddy for HTTPS with an automatic certificate at the hostname, and Chorus itself. Secrets reach Chorus as
# *_SECRET_NAME variables; the process reads the values from Secret Manager at boot with the instance's service
# account. Nothing secret is written to disk.
set -euo pipefail
md() { curl -sf -H 'Metadata-Flavor: Google' "http://metadata.google.internal/computeMetadata/v1/instance/attributes/$1"; }
IMAGE=$(md chorus-image)
HOSTNAME_=$(md chorus-hostname)
PROJECT=$(md chorus-project)
REGION=$(echo "$IMAGE" | cut -d- -f1-2)

# COS's host firewall admits only SSH by default: open HTTPS, the certificate challenge port and the health-check port
for port in 80 443 3200; do iptables -w -C INPUT -p tcp --dport "$port" -j ACCEPT 2>/dev/null || iptables -w -A INPUT -p tcp --dport "$port" -j ACCEPT; done

mkdir -p /var/chorus/caddy /var/chorus/docker
export DOCKER_CONFIG=/var/chorus/docker   # /root is read-only on COS; the login must land on the stateful partition
TLS_CONTACT="chorus-tls@$(md chorus-tls-domain || echo example.org)"   # the ACME contact; with one, Caddy falls back to ZeroSSL when Let's Encrypt rate-limits
TLS_BUCKET="chorus-tls-${PROJECT}"                                       # the certificate store survives a recreated instance (a fresh disk per roll)
cat > /var/chorus/Caddyfile <<EOF
{
  email ${TLS_CONTACT}
}
${HOSTNAME_} {
  reverse_proxy 127.0.0.1:3200
  encode gzip
}
EOF

# the certificate store: restore it from the bucket when a copy exists, and keep that copy fresh every ten minutes
gcs_token() { curl -sf -H 'Metadata-Flavor: Google' 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token' | sed -E 's/.*"access_token" *: *"([^"]+)".*/\1/'; }
if curl -sf -H "Authorization: Bearer $(gcs_token)" "https://storage.googleapis.com/storage/v1/b/${TLS_BUCKET}/o/caddy-data.tgz?alt=media" -o /var/chorus/caddy-data.tgz; then
  tar -xzf /var/chorus/caddy-data.tgz -C /var/chorus/caddy && echo "certificate store restored from gs://${TLS_BUCKET}"
fi
( while true; do sleep 600; tar -czf /var/chorus/caddy-data.new -C /var/chorus/caddy . 2>/dev/null || continue; if ! cmp -s /var/chorus/caddy-data.new /var/chorus/caddy-data.tgz 2>/dev/null; then curl -sf -X POST -H "Authorization: Bearer $(gcs_token)" -H "Content-Type: application/gzip" --data-binary @/var/chorus/caddy-data.new "https://storage.googleapis.com/upload/storage/v1/b/${TLS_BUCKET}/o?uploadType=media&name=caddy-data.tgz" -o /dev/null && mv /var/chorus/caddy-data.new /var/chorus/caddy-data.tgz; fi; done ) >/dev/null 2>&1 &

# docker auth for Artifact Registry with the instance's service account: the credential helper COS ships with,
# with a plain token login as the fallback (no python on COS, so the token is cut out of the JSON with sed)
if ! docker-credential-gcr configure-docker --registries="${IMAGE%%/*}" >/dev/null 2>&1; then
  TOKEN=$(curl -sf -H 'Metadata-Flavor: Google' 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token' | sed -E 's/.*"access_token" *: *"([^"]+)".*/\1/')
  [ -n "$TOKEN" ] && echo "$TOKEN" | docker login -u oauth2accesstoken --password-stdin "https://${IMAGE%%/*}" >/dev/null
fi

docker network inspect chorus >/dev/null 2>&1 || docker network create chorus
docker rm -f chorus caddy >/dev/null 2>&1 || true
docker pull "$IMAGE"

docker run -d --name chorus --restart unless-stopped --network host --log-driver json-file --log-opt max-size=20m --log-opt max-file=5 \
  -e DEPLOY_ENV=production -e PORT=3200 -e PUBLIC_URL="https://${HOSTNAME_}" -e GCP_PROJECT="$PROJECT" \
  -e MONGODB_URI_SECRET_NAME=chorus-mongodb-uri -e SESSION_SECRET_SECRET_NAME=chorus-session-secret \
  -e GOOGLE_CLIENT_ID_SECRET_NAME=chorus-google-client-id -e GOOGLE_CLIENT_SECRET_SECRET_NAME=chorus-google-client-secret \
  -e ANTHROPIC_API_KEY_SECRET_NAME=chorus-anthropic-api-key -e CLASSIFIER=model -e CLASSIFIER_MODEL=claude-opus-5-5 \
  -e SENDGRID_API_KEY_SECRET_NAME=chorus-sendgrid-api-key -e MAIL_PROVIDER=sendgrid -e MAIL_FROM="Chorus <noreply-NextGen@perscholas.org>" \
  -e ADMIN_EMAILS="agadhia@perscholas.org,ehernandez@perscholas.org" -e CREATOR_EMAIL=agadhia@perscholas.org \
  "$IMAGE"

docker run -d --name caddy --restart unless-stopped --network host -v /var/chorus/Caddyfile:/etc/caddy/Caddyfile:ro -v /var/chorus/caddy:/data caddy:2
