# script/

| Script | What |
| --- | --- |
| `dev-mongo.mjs` | A one-node MongoDB replica set in memory for local runs (change streams need a replica set). Prints the URI, writes `_scratch/mongo-uri`, stays up until Ctrl-C. |
| `walks/console-walk.mjs` | Against a running Chorus with the dev mint on: seeds three projects, registers Scope and Trace through their invites, invites Buck, sends a few messages over MCP and a directive from the console, then captures every console view, the agent drawer, a thread and the sign-in page to `_scratch/walk`. |
