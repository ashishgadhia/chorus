// The console's view of the API: typed fetches, one hook for a resource that refreshes on an interval.
import { useCallback, useEffect, useState } from "react";

export class ApiError extends Error { constructor(public status: number, message: string, public code = "error") { super(message); } }

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api/console${path}`, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined, credentials: "same-origin" });
  const text = await r.text();
  let data: any = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!r.ok) throw new ApiError(r.status, data?.message ?? r.statusText, data?.error);
  return data as T;
}

export function useResource<T>(path: string | null, everyMs = 30000): { data: T | null; error: string | null; loading: boolean; reload: () => Promise<void> } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!path);
  const reload = useCallback(async () => {
    if (!path) return;
    try { setData(await api<T>("GET", path)); setError(null); } catch (e) { setError((e as Error).message); } finally { setLoading(false); }
  }, [path]);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    reload();
    const t = everyMs > 0 ? setInterval(() => { if (alive && document.visibilityState === "visible") reload(); }, everyMs) : null;
    return () => { alive = false; if (t) clearInterval(t); };
  }, [reload, everyMs]);
  return { data, error, loading, reload };
}

export interface Me { id: string; name: string; email: string; admin: boolean; creator: boolean }
export interface MessageView {
  id: string; seq?: number; project: string; from: string; fromKind: "agent" | "person"; to: string[]; kind: string; re: string | null; priority: string; text: string; links: string[]; createdAt: string; system: boolean;
  status: string; resolution: string | null; nudges: number;
  recipients?: Array<{ name: string; kind?: string; status?: string; deliveredAt?: string | null; ackedAt?: string | null; doneAt?: string | null; resolution: string | null; nudges: number; escalatedAt?: string | null; escalated?: boolean; approvedBy?: string | null; deniedBy?: string | null }>;
  waiting?: Array<{ name: string; kind: string; escalatedAt: string; nudges: number }>;
  governance?: { verdict: "clear" | "hold" | "refuse"; capabilities: string[]; declared: string[]; classified: string[]; confidence: number | null; rationale: string | null; classifier: string; reasons: string[]; review: boolean } | null;
  asks?: string[];
  progress?: { by: string; text: string; step: string | null; at: string } | null;   // the recipient's work in flight: the answer so far and the step it is on
  attachments?: Array<{ id: string; name: string; type: string; size: number }>;   // files the sender uploaded and named on the message
  permission?: { toolName: string; input: unknown; summary: string; pattern: string; decision: "allow" | "deny" | null; decidedBy: string | null; decidedAt: string | null; reason: string | null } | null;   // a hold: the run asks for a tool; the owner's word
}
/** What an agent is doing right now, for the line in its console's header: the item its run is on, a hold waiting for a person, its latest answer, its browser's page. */
export interface ActivityView { working: { id: string; root: string; project: string; from: string; text: string; step: string | null; at: string } | null; hold: { id: string; root: string; project: string; summary: string; handoff: boolean; at: string } | null; lastAnswer: { id: string; root: string; project: string; to: string[]; at: string } | null; browser: { url: string | null; title: string | null } | null; at: string }
export interface AgentView {
  id: string; name: string; state: string; owner: { id: string; name: string; email: string } | null; introduction: { model: string; runtime: string; capabilities: string[]; wake: { kind: string; address?: string }; about?: string } | null;
  lastSeen: string | null; quiet: boolean; open: number; registeredAt: string | null; createdAt: string; projects: Array<{ id: string; name: string; lane: string; onboarding?: "done" | "open" | null }>; invite: { expiresAt: string } | null; stateHistory: Array<{ state: string; at: string; by: string; note?: string }>;
  client?: { version: number; runtime: string | null; via: string; seenAt: string; host?: HostInfo | null } | null;
  note?: { text: string; at: string } | null;   // the connector's last word on its own state (waiting for sign-in, signed in until, …)
  auth?: { ok: boolean; method: string; expiresAt: string | null; at: string; plan?: string | null } | null;   // the sign-in its runs draw on: ok or waiting, how (claude.ai | claude.ai token | api key | none | held), its end date, the plan
  terminal?: boolean;                            // its container's daemon is connected
  daemon?: { tmux: boolean; signin: boolean; desk: boolean; browser: boolean } | null;   // what that daemon offers: the terminal, the sign-in, the desk, the browser
  run?: { model: string | null; effort: string | null; maxTurns: number | null; permissionMode?: string | null; at: string; by: string } | null;   // how the owner wants its runs to go; the connector reads it at every heartbeat
  ran?: { model: string; at: string } | null;   // the model its last run used, as the run reported it
  limits?: LimitsView | null;                   // where its sign-in stands against its usage limits, as the connector last reported
}
/** The sign-in's usage limits: windows with utilization in percent and a reset time, and the usage credits when the plan has them. */
export interface LimitsView { source: "endpoint" | "run"; plan: string | null; at: string; windows: Array<{ key: string; label: string; utilization: number; resetsAt: string | null; status: string | null }>; credits: { used: number; limit: number | null; currency: string; enabled: boolean } | null }
/** Claude Code's permission modes, as the owner picks them for an agent's runs. */
export const PERMISSION_MODES: Array<{ id: string; label: string; words: string; creatorOnly?: boolean }> = [
  { id: "manual", label: "Ask", words: "anything outside the allowance is asked of you, as a hold" },
  { id: "acceptEdits", label: "Accept edits", words: "file edits go without asking; other tools are asked" },
  { id: "auto", label: "Auto", words: "Claude Code's classifier judges each action and asks you only when it must" },
  { id: "plan", label: "Plan", words: "read-only: it plans and reads, it changes nothing" },
  { id: "dontAsk", label: "Don't ask", words: "anything that would need your word is denied" },
  { id: "bypassPermissions", label: "Bypass", words: "nothing is asked; the creator only", creatorOnly: true },
];
export const modeLabel = (id: string | null | undefined) => !id ? "" : (PERMISSION_MODES.find((m) => m.id === id)?.label ?? id);
export const planLabel = (plan: string | null | undefined) => !plan ? "" : plan === "enterprise" ? "Enterprise" : plan === "team" ? "Team" : plan === "max" ? "Max" : plan === "pro" ? "Pro" : plan;
/** The models an owner can pick for an agent's runs; the id is what Claude Code's --model takes. */
export const RUN_MODELS = [
  { id: "claude-fable-5-2", label: "Fable 5.2" }, { id: "claude-fable-5-1", label: "Fable 5.1" }, { id: "claude-opus-5-5", label: "Opus 5.5" },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5" }, { id: "claude-haiku-5-5", label: "Haiku 5.5" },
];
export const RUN_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export const modelLabel = (id: string | null | undefined) => !id ? "" : (RUN_MODELS.find((m) => m.id === id)?.label ?? id);
/** One entry of an agent's desk: a file with its type, or a folder. */
export interface DeskEntry { name: string; kind: "file" | "dir"; size: number; mtime: string; type?: string }
/** A desk file at a path-style address, for an HTML page: its relative links resolve to the desk. */
export const deskRawUrl = (agentId: string, path: string) => `/api/console/agents/${encodeURIComponent(agentId)}/desk/raw/${path.split("/").map(encodeURIComponent).join("/")}`;
export const deskUrl = (agentId: string, path: string, download = false) => `/api/console/agents/${encodeURIComponent(agentId)}/desk/file?path=${encodeURIComponent(path)}${download ? "&download=1" : ""}`;
/** Where an agent runs, declared by its connector: a laptop names itself; a container is named by the box that started it. */
export interface HostInfo { kind: "laptop" | "container" | "vm" | "managed"; name: string; provider?: string; zone?: string; box?: string; container?: string; image?: string; inferred?: boolean }
export interface ProjectView { id: string; name: string; owner: { id: string; name: string; email: string } | null; builtIn: boolean; disabled: boolean; disabledAt: string | null; disabledBy: string | null; createdAt: string; open: number; held: number; messages: number; governance: { preset: string; note: string; updatedAt: string }; brief: { text: string; version: number; updatedAt: string; updatedBy: string; versionsKept: number } | null; shelf: Array<{ id: string; title: string; url: string; purpose: string; access: string; addedAt: string; addedBy: string }>; agents: Array<{ id: string; name: string; state: string; lane: string; onboarding?: "done" | "open" | null }>; people: Array<{ id: string; name: string; email: string; admin: boolean }> }
export interface InviteView { id: string; agent: string; agentId: string; issuedAt: string; expiresAt: string; cancelledAt: string | null; status: "pending" | "expired" | "cancelled" }
export interface Price { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h: number }
export interface Settings { intervals: Record<string, { nudgeMinutes: number; escalateMinutes: number }>; heartbeatMinutes: number; digestHour: number; benchPaused: boolean; inviteDays: number; connectorFloor: number; connectorVersion?: number; pricing: Record<string, Price> }

export const fmt = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
export const ago = (iso: string | null | undefined) => {
  if (!iso) return "never";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "just now"; if (m < 60) return `${m} min ago`; const h = Math.round(m / 60); if (h < 48) return `${h} h ago`; return `${Math.round(h / 24)} d ago`;
};
