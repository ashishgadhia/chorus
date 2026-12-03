// A permission ask in words and in Claude Code's allowance form. No imports: messages and holds both use it.

/** The hold that is not a tool: the agent needs its owner in its browser (a sign-in, a code); handing the browser back answers it. */
export const HANDOFF = "browser.handoff";

/** The ask, in a few words: the tool and its main argument. */
export function summarize(toolName: string, input: unknown): string {
  const i = input && typeof input === "object" ? input as Record<string, unknown> : {};
  if (toolName === HANDOFF) return `your browser${typeof i.reason === "string" && i.reason ? `: ${i.reason.length > 160 ? i.reason.slice(0, 157) + "…" : i.reason}` : ""}`;
  const pick = (k: string) => typeof i[k] === "string" ? i[k] as string : null;
  const arg = pick("command") ?? pick("file_path") ?? pick("url") ?? pick("pattern") ?? pick("path") ?? pick("query") ?? (Object.values(i).find((v) => typeof v === "string") as string | undefined) ?? "";
  return `${toolName}${arg ? ` ${arg.length > 160 ? arg.slice(0, 157) + "…" : arg}` : ""}`;
}

/** The allowance that covers exactly this ask on the next run, in Claude Code's allowedTools form. */
export function patternFor(toolName: string, input: unknown): string {
  const i = input && typeof input === "object" ? input as Record<string, unknown> : {};
  if (toolName === HANDOFF) return "Browser(handoff)";
  if (toolName === "Bash" && typeof i.command === "string") return `Bash(${i.command})`;
  if (["Edit", "Write", "MultiEdit", "NotebookEdit", "Read"].includes(toolName) && typeof i.file_path === "string") return `${toolName}(${i.file_path})`;
  if (toolName === "WebFetch" && typeof i.url === "string") { try { return `WebFetch(domain:${new URL(i.url).hostname})`; } catch { return "WebFetch"; } }
  return toolName;
}
