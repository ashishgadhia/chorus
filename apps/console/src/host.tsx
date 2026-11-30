// Where an agent runs, as its connector declared it at its last heartbeat: a glyph per kind, one line per host,
// and the whole of it for a tooltip or the drawer. The connector names a laptop itself; a box names a container.
import type { HostInfo } from "./api";

const HOST_ICON: Record<string, string> = { laptop: "laptop", container: "box", vm: "server", managed: "cloud" };
export const hostIcon = (h: HostInfo) => HOST_ICON[h.kind] ?? "cloud";
export const isCloud = (h: { provider?: string }) => !!h.provider && h.provider !== "local";
export const boxOf = (h: HostInfo) => h.box ?? h.name;
const where = (h: HostInfo) => [isCloud(h) && h.provider ? h.provider.toUpperCase() : null, h.zone].filter(Boolean).join(", ");
/** One line: "laptop · Ashish's MacBook" or "container on chorus-agents". */
export const hostLine = (h: HostInfo) => h.kind === "container" ? `container on ${boxOf(h)}` : `${h.kind} · ${h.name}${h.inferred ? " · inferred" : ""}`;
/** The lot: "container agent-scope on chorus-agents (GCP, us-east1-b) · image chorus-agent:abc1234". */
export function hostDetail(h: HostInfo): string {
  const w = where(h);
  const head = h.kind === "container" ? `container ${h.container ? `${h.container} ` : ""}on ${boxOf(h)}` : `${h.kind} · ${h.name}`;
  return [w ? `${head} (${w})` : head, h.image ? `image ${h.image}` : null, h.inferred ? "inferred from the connector's runtime line" : null].filter(Boolean).join(" · ");
}
