#!/usr/bin/env node
// The agent command line lives in the package an agent installs: package/chorus-agent.mjs. This keeps the old path.
//   node script/chorus-cli.mjs register <invite-link> | --as <name> <session-start|inbox|send|…>
import "../package/chorus-agent.mjs";
