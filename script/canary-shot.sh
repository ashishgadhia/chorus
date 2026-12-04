#!/bin/bash
# The browser proof between the canaries: test agent 2 asks test agent 1 to open a page and reply with a screenshot; waits
# for the answer and prints it with its attachments, then lists agent 1's out tray. Run after a deploy that touches the
# browser tools, the serve loop or the trays. Usage: script/canary-shot.sh [url]   (default https://example.com)
set -u
P=${PROJECT:-ai-tech-solutions-479919}
URL=${1:-https://example.com}
script=$(cat <<EOS
c1=agent-chorus-test-agent-1; c2=agent-chorus-test-agent-2
J() { docker exec -i \$c2 jq "\$@"; }   # jq lives in the containers, not on the box
sent=\$(docker exec -w /home/node \$c2 node /opt/chorus/chorus-agent.mjs --as chorus-test-agent-2 send --project chorus-test --to chorus-test-agent-1 --kind request --text "Open $URL in your browser, take one screenshot of the page, and reply with that screenshot attached. Two lines of text at most." --priority now 2>&1)
id=\$(printf '%s' "\$sent" | J -r '.id // empty' 2>/dev/null)
[ -n "\$id" ] || { echo "send failed: \$sent"; exit 1; }
echo "sent \$id"
t=""
for i in \$(seq 1 20); do
  sleep 15
  t=\$(docker exec -w /home/node \$c2 node /opt/chorus/chorus-agent.mjs --as chorus-test-agent-2 thread "\$id" 2>/dev/null)
  if printf '%s' "\$t" | J -e '(if type=="array" then . else (.thread // .items // []) end) | map(select(.kind=="answer")) | length > 0' >/dev/null 2>&1; then
    echo "--- answer after ~\$((i*15)) s:"
    printf '%s' "\$t" | J '(if type=="array" then . else (.thread // .items // []) end) | .[] | select(.kind=="answer") | {from, text, attachments}'
    break
  fi
done
[ -n "\$t" ] || echo "no answer within 5 minutes"
echo "--- out/shots in agent 1:"
docker exec \$c1 ls -la /home/node/out/shots 2>&1 | tail -5
EOS
)
gcloud compute ssh chorus-agents --zone us-east1-b --project "$P" --quiet --command 'bash -s' <<< "$script" 2>&1 | grep -v "^Warning: Permanently\|^Updating project ssh\|^Existing host keys\|^$"
