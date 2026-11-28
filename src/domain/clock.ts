// One clock for every day on the platform: America/New_York, wherever an agent or a person sits. A usage day, the
// digest hour and the dashboard's day buckets all read it.
export const ZONE = "America/New_York";
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const parts = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false });

/** The New York calendar day (YYYY-MM-DD) and hour of an instant. */
export function nyParts(d: Date): { day: string; hour: number } {
  const p = Object.fromEntries(parts.formatToParts(d).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24 };
}
export const nyDay = (d: Date) => nyParts(d).day;

/** A day plus n days, as a day. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Every day from `from` to `to`, both inclusive, oldest first; at most 400. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}
