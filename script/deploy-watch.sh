#!/bin/bash
# After a push to main: wait for the trigger's build of a commit, then report what the deploy left behind. The
# service's health and its group, the agents box image, the containers on the box with what the boot script told
# the first canary, and the host each canary declared on the record (Atlas, through the piped secret; nothing printed
# but names). Usage: script/deploy-watch.sh <short sha>
set -u
cd "$(dirname "$0")/.."
SHA=${1:?short sha}
P=${PROJECT:-ai-tech-solutions-479919}
URL=${CHORUS_URL:-https://chorus.35-227-40-6.nip.io}
echo "watching the trigger for $SHA"
line=""
for i in $(seq 1 120); do
  line=$(gcloud builds list --project "$P" --region us-central1 --filter="substitutions.SHORT_SHA=$SHA" --format="value(id,status)" 2>/dev/null | head -1)
  if [ -n "$line" ]; then st=$(echo "$line" | awk '{print $2}'); case "$st" in SUCCESS|FAILURE|CANCELLED|TIMEOUT|INTERNAL_ERROR|EXPIRED) break;; esac; fi
  sleep 10
done
echo "build: ${line:-not found}"
echo "https health: $(curl -s -m 10 -o /dev/null -w '%{http_code}' "$URL/health")"
echo "group health: $(gcloud compute instance-groups managed list-instances chorus --zone us-east1-b --project "$P" --format='value(instanceHealth[0].detailedHealthState)' 2>/dev/null)"
echo "agents box image: $(gcloud compute instances describe chorus-agents --zone us-east1-b --project "$P" --format='value(metadata.items.chorus-agents-image)' 2>/dev/null)"
sleep 120   # the box comes back from its reset and the containers heartbeat
echo "--- containers on the agents box:"
gcloud compute ssh chorus-agents --zone us-east1-b --project "$P" --quiet --command "docker ps --format '{{.Names}}\t{{.Status}}'; echo '--- agent-1 host env (what the boot script passed; the entrypoint adds kind, box, zone):'; docker exec agent-chorus-test-agent-1 env | grep -E '^CHORUS_HOST_' | sort; echo '--- agent-1 log tail:'; docker logs --tail 3 agent-chorus-test-agent-1 2>&1" 2>&1 | grep -v "^Warning\|^Updating\|^Existing\|^$"
echo "--- the canaries' host on the record:"
MONGODB_URI="$(gcloud secrets versions access latest --secret=chorus-mongodb-uri --project="$P")" node -e '
const { MongoClient } = require("mongodb");
(async () => { const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
  const rows = await c.db("chorus").collection("agents").find({ name: /^chorus-test-agent/ }, { projection: { name: 1, "client.host": 1, "client.seenAt": 1 } }).toArray();
  for (const r of rows) console.log(r.name, JSON.stringify(r.client?.host ?? null), "declared", r.client?.seenAt ? new Date(r.client.seenAt).toISOString() : "never");
  await c.close(); })().catch((e) => { console.log("db check failed:", e.message); process.exit(1); });
'
echo "watch done"
