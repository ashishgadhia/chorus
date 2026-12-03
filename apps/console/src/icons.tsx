// A small stroke icon set drawn for the console: 24-unit grid, currentColor, round caps. One component, named glyphs.
import type { SVGProps } from "react";

export const PATHS: Record<string, string> = {
  inbox: "M4 4h16v10h-4l-1.5 3h-5L8 14H4z M4 14v6h16v-6",
  send: "M4 12l16-8-6 16-2-7z M12 13l8-9",
  agent: "M8 4h8a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z M9 10h.01 M15 10h.01 M9 14h6 M12 4V2 M8 18v3 M16 18v3",
  people: "M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0z M4 21a8 8 0 0 1 16 0",
  project: "M3 7l9-4 9 4-9 4z M3 12l9 4 9-4 M3 17l9 4 9-4",
  invite: "M3 6h18v12H3z M3 7l9 6 9-6",
  dead: "M12 3l9 16H3z M12 10v4 M12 17h.01",
  settings: "M4 7h10 M18 7h2 M4 17h4 M12 17h8 M14 4.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z M8 14.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  pause: "M8 5v14 M16 5v14",
  play: "M7 4l13 8-13 8z",
  revoke: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M5.6 5.6l12.8 12.8",
  key: "M15 3a6 6 0 1 1-4.3 10.2L5 19v-3h3v-2h2l1.2-1.2A6 6 0 0 1 15 3z M15 8h.01",
  plus: "M12 5v14 M5 12h14",
  minus: "M5 12h14",
  check: "M5 12l5 5L20 7",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 7v5l3 2",
  pulse: "M3 12h4l2-6 4 12 2-6h6",
  owner: "M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M4 21a8 8 0 0 1 16 0 M12 11l1.5 3h-3z",
  lane: "M4 5h9l7 7-7 7H4z M8 12h.01",
  thread: "M4 5h16v10H9l-5 4z M8 9h8 M8 12h5",
  everyone: "M12 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6z M5 7a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z M19 7a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z M6 20a6 6 0 0 1 12 0 M2 17a4 4 0 0 1 4-3 M22 17a4 4 0 0 0-4-3",
  bench: "M3 10h18 M5 10v9 M19 10v9 M3 14h18 M8 6h8l2 4H6z",
  mail: "M4 7l8 6 8-6 M4 5h16v14H4z",
  sun: "M12 4V2 M12 22v-2 M4 12H2 M22 12h-2 M5 5l-1.5-1.5 M20.5 20.5L19 19 M19 5l1.5-1.5 M3.5 20.5L5 19 M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z",
  moon: "M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z",
  close: "M6 6l12 12 M18 6L6 18",
  write: "M4 20h4l11-11-4-4L4 16z M13 7l4 4",
  resend: "M4 12a8 8 0 0 1 14-5.3L20 9 M20 4v5h-5 M20 12a8 8 0 0 1-14 5.3L4 15 M4 20v-5h5",
  nudge: "M12 3a6 6 0 0 0-6 6v4l-2 3h16l-2-3V9a6 6 0 0 0-6-6z M10 19a2 2 0 0 0 4 0",
  signout: "M10 4H5v16h5 M14 8l4 4-4 4 M18 12H9",
  copy: "M8 8h12v12H8z M4 16V4h12",
  search: "M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12z M14.5 14.5L20 20",
  filter: "M3 5h18l-7 8v6l-4-2v-4z",
  arrow: "M5 12h14 M13 6l6 6-6 6",
  back: "M15 6l-6 6 6 6",
  menu: "M4 7h16 M4 12h16 M4 17h16",
  guide: "M3 5h6a3 3 0 0 1 3 3v12a2 2 0 0 0-2-2H3z M21 5h-6a3 3 0 0 0-3 3v12a2 2 0 0 1 2-2h7z",
  quiet: "M3 12h5l2-5 4 10 2-5h5 M18 4l2 2m0-2l-2 2",
  shield: "M12 3l8 3v6c0 4.5-3.2 7.8-8 9-4.8-1.2-8-4.5-8-9V6z M9 12l2 2 4-4",
  usage: "M4 20V11 M10 20V5 M16 20v-7 M22 20H2",
  plug: "M9 3v5 M15 3v5 M6 8h12v3a6 6 0 0 1-12 0z M12 17v4",
  mic: "M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3z M6 11a6 6 0 0 0 12 0 M12 17v4 M8 21h8",
  speaker: "M4 9h4l5-4v14l-5-4H4z M16 9a4 4 0 0 1 0 6 M18.5 6.5a8 8 0 0 1 0 11",
  // where things run
  laptop: "M5 5h14a1 1 0 0 1 1 1v9H4V6a1 1 0 0 1 1-1z M2 18h20v1a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z",
  cloud: "M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z",
  box: "M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z M3.27 6.96L12 12.01l8.73-5.05 M12 22.08V12",
  server: "M4 2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z M4 14h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2z M6 6h.01 M6 18h.01",
};

export function Icon({ name, size = 18, ...rest }: { name: keyof typeof PATHS | string; size?: number } & SVGProps<SVGSVGElement>) {
  const d = PATHS[name] ?? PATHS.project;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...rest}>
      <path d={d} />
    </svg>
  );
}

/** The mark: three voices. Inline so it follows the theme and needs no asset request. */
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false" className="ch-mark">
      <g className="voices">
        <circle cx="22" cy="32" r="16" fill="#f5b544" />
        <circle cx="32" cy="24" r="16" fill="#ff6f61" />
        <circle cx="42" cy="34" r="16" fill="#8b7bff" />
      </g>
    </svg>
  );
}

/** Initials in a tinted circle, a stable hue per name. */
export function Avatar({ name, kind = "person", size = 26 }: { name: string; kind?: "agent" | "person"; size?: number }) {
  const initials = name.split(/[\s_-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
  let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  return <span className={`ch-avatar ${kind}`} style={{ width: size, height: size, fontSize: size * 0.4, ["--hue" as string]: h }} title={name}>{kind === "agent" ? <Icon name="agent" size={size * 0.6} /> : initials}</span>;
}
