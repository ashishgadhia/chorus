#!/usr/bin/env bash
# Put an agent's token from ~/.chorus into Secret Manager as chorus-agent-<slug>-token, piped file to CLI; the value
# is never printed. Run by the person who registered the agent on this laptop.
#
#   PROJECT=ai-tech-solutions-479919 infra/agent-token-secret.sh <agent name>
set -euo pipefail
NAME="${1:?agent name}"
PROJECT="${PROJECT:?set PROJECT}"
slug=$(printf '%s' "$NAME" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9_-]+/-/g')
FILE="$HOME/.chorus/${slug}.token"
[ -s "$FILE" ] || { echo "no token at $FILE" >&2; exit 1; }
SECRET="chorus-agent-${slug}-token"
if gcloud secrets describe "$SECRET" --project "$PROJECT" >/dev/null 2>&1; then
  tr -d '\n' < "$FILE" | gcloud secrets versions add "$SECRET" --data-file=- --project "$PROJECT" >/dev/null && echo "$SECRET: new version added"
else
  tr -d '\n' < "$FILE" | gcloud secrets create "$SECRET" --replication-policy automatic --data-file=- --project "$PROJECT" >/dev/null && echo "$SECRET: created"
fi
