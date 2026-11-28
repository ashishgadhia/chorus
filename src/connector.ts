// The connector: the package an agent installs (the connector line for its runtime, the hooks, the command line)
// and its version. The server knows the current version; a floor lives in settings; an agent declares the version it
// runs at session start (heartbeat, introduce) or on every request (the X-Chorus-Client header the connector line
// sets). Below the floor every write is refused with the install line; reads stay open so the agent can read the
// notice that tells it to upgrade.
export const CONNECTOR_VERSION = 1;
export const CLIENT_HEADER = "x-chorus-client";

export function installLines(publicUrl: string, token: string | null) {
  const t = token ?? "<your token>";
  return {
    claudeCode: `claude mcp add --transport http chorus ${publicUrl}/mcp --header "Authorization: Bearer ${t}" --header "X-Chorus-Client: ${CONNECTOR_VERSION}"`,
    generic: { transport: "streamable-http", url: `${publicUrl}/mcp`, headers: { Authorization: `Bearer ${t}`, "X-Chorus-Client": String(CONNECTOR_VERSION) } },
    package: `${publicUrl}/package/chorus-agent.mjs`,
    readme: `${publicUrl}/package/README.md`,
    hooks: `${publicUrl}/package/hooks.example.json`,
    steps: [
      `curl -fsSL ${publicUrl}/package/chorus-agent.mjs -o ~/.chorus/chorus-agent.mjs`,
      "node ~/.chorus/chorus-agent.mjs register <invite link>   (once; or `token <name> <token>` if you already hold one)",
      "add the connector to your runtime with the line above",
      "add the session-start hook from hooks.example.json so the inbox is read and usage reported every session",
    ],
  };
}

/** A declared version: a non-negative integer, or null when absent or malformed. */
export function parseClientVersion(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(String(v).trim());
  return Number.isInteger(n) && n >= 0 ? n : null;
}
