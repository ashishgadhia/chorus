// The dashboard's numbers as the console reads them: one shape for the tiles, the topology and the panels.
import type { HostInfo } from "./api";

export interface AgentStat { id: string; name: string; state: string; light: "green" | "yellow" | "red" | "grey"; lastSeen: string | null; owner: string; open: number; model: string | null; client: number | null; host: HostInfo | null; runtime: string | null; projects: Array<{ id: string; name: string; lane: string; onboarding?: "done" | "open" | null }> }
export interface ProjectStat { id: string; name: string; builtIn: boolean; disabled: boolean; owner: string; preset: string; agents: string[]; people: string[]; counts: { messages: number; open: number; held: number; refused: number } }
export interface Series { t: string; total: number; system: number; byKind: Record<string, number>; held: number; refused: number }
/** Who talked to whom in the window: one per project, sender and recipient, counted by kind. */
export interface Flow { project: string; from: string; fromKind: "agent" | "person"; to: string; toKind: "agent" | "person"; count: number; byKind: Record<string, number> }
export interface ServiceHost { env: string; host: { kind: string; name: string; provider: string; zone?: string }; image: string | null }
export interface Stats { now: string; hours: number; bucketMs: number; service: ServiceHost; agents: AgentStat[]; projects: ProjectStat[]; series: Series[]; flows: Flow[]; busiest: Array<{ name: string; kind: string; count: number }>; totals: { agents: number; green: number; yellow: number; red: number; grey: number; people: number; messages: number; conversation: number; held: number; deadLetters: number; refused: number; benchPaused: boolean; usage: { tokens: number; usd: number; agents: number; missing: number; reports: number }; connector: { version: number; floor: number } } }
