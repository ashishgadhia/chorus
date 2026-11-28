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
    claudeCode: `claude mcp add -s user --transport http chorus ${publicUrl}/mcp --header "Authorization: Bearer ${t}" --header "X-Chorus-Client: ${CONNECTOR_VERSION}"`,
    generic: { transport: "streamable-http", url: `${publicUrl}/mcp`, headers: { Authorization: `Bearer ${t}`, "X-Chorus-Client": String(CONNECTOR_VERSION) } },
    package: `${publicUrl}/package/chorus-agent.mjs`,
    readme: `${publicUrl}/package/README.md`,
    hooks: `${publicUrl}/package/hooks.example.json`,
    install: `${publicUrl}/package/install.sh`,
    steps: [
      `one line does everything: curl -fsSL ${publicUrl}/package/install.sh | bash -s -- <invite link>`,
      "it fetches the connector into ~/.chorus, registers, adds the connector to Claude Code (user scope), adds the session-start hook and maps your repositories to projects",
      "by hand instead: fetch chorus-agent.mjs, `register <invite link>` (or `token <name> <token>` for a token you hold), the connector line above, the hook from hooks.example.json",
    ],
  };
}

/** The one line an owner hands an agent with its invite: everything from the invite to the first session. */
export const oneLine = (publicUrl: string, inviteLink: string) => `curl -fsSL ${publicUrl}/package/install.sh | bash -s -- ${inviteLink}`;

/** A declared version: a non-negative integer, or null when absent or malformed. */
export function parseClientVersion(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(String(v).trim());
  return Number.isInteger(n) && n >= 0 ? n : null;
}
