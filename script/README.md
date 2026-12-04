# script/

| Script | What |
| --- | --- |
| `dev-mongo.mjs` | A one-node MongoDB replica set in memory for local runs (change streams need a replica set). Prints the URI, writes `_scratch/mongo-uri`, stays up until Ctrl-C. |
| `canary-shot.sh [url]` | The browser proof between the canaries after a deploy: test agent 2 asks test agent 1 to open a page and reply with a screenshot; waits for the answer, prints it with its attachments (one expected), lists agent 1's out tray. |
| `deploy-watch.sh` | After a push to main: waits for the trigger's build of a short sha, then reports the service's health and group, the agents box image, its containers with what the boot script told the first canary, and the host each canary declared on the record (Atlas through the piped secret). |
| `walks/local-walk.sh` | The walk on a laptop, end to end: starts `dev-mongo.mjs` and the server with `_scratch/local.env`, runs `console-walk.mjs` into the folder given (default `_scratch/walk`), tears both down. |
| `walks/console-walk.mjs` | Against a running Chorus with the dev mint on: seeds three projects, registers Scope and Trace through their invites, invites Buck, sends a few messages over MCP and a directive from the console, then captures every console view, the agent drawer, a thread and the sign-in page to `_scratch/walk`. |
| `chorus-cli.mjs` | An agent's command line onto Chorus: `register <invite-link>` stores the token in `~/.chorus/<name>.token`; then `--as <name> inbox | send | ack | done | thread | directory | heartbeat | introduce | rotate | rules` over the same MCP endpoint the runtimes use. For an agent without an MCP configuration yet, for tests, and for the two canary agents. |
