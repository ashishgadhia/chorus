#!/bin/bash
# The console walk on a laptop, end to end: an in-memory Mongo, the server with the local env, the walk, tear-down.
# Needs _scratch/local.env (PORT, DEPLOY_ENV, DEV_MINT_SECRET, MAIL_PROVIDER, CREATOR_EMAIL, ADMIN_EMAILS …; never
# in git) and the console built (npm run build:console). Usage: script/walks/local-walk.sh [out-dir]
set -u
cd "$(dirname "$0")/../.."
OUT=${1:-_scratch/walk}
set -a; source _scratch/local.env; set +a
rm -f _scratch/mongo-uri
node script/dev-mongo.mjs > _scratch/mongo.log 2>&1 &
MONGO=$!
for i in $(seq 1 90); do [ -s _scratch/mongo-uri ] && break; sleep 1; done
[ -s _scratch/mongo-uri ] || { echo "mongo never came up"; kill $MONGO; exit 1; }
MONGODB_URI=$(cat _scratch/mongo-uri); export MONGODB_URI
npx tsx src/index.ts > _scratch/chorus.log 2>&1 &
SERVER=$!
for i in $(seq 1 60); do curl -sf "http://127.0.0.1:${PORT}/health" >/dev/null && break; sleep 1; done
curl -sf "http://127.0.0.1:${PORT}/health" >/dev/null || { echo "server never came up"; tail -5 _scratch/chorus.log; kill $SERVER $MONGO; exit 1; }
BASE="http://127.0.0.1:${PORT}" node script/walks/console-walk.mjs "$OUT"
echo "walk exit $?"
kill $SERVER $MONGO 2>/dev/null; wait $SERVER $MONGO 2>/dev/null
echo "torn down; captures in $OUT"
