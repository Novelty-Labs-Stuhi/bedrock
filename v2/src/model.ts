// A sticky is one list of tasks, each plain text (emoji and all). On disk it is a checklist
// file; the graph's lines live beside the positions, keyed by task name, never in the text.

export type Task = { id: string; text: string; done: boolean };
export type Doc = { title: string; tasks: Task[] };
export type Point = { x: number; y: number };
/** Graph positions, keyed by a task's name (the file has no ids to key by). */
export type Layout = Record<string, Point>;
/** Graph lines, as pairs of task names: [from, to]. */
export type Links = [string, string][];
/**
 * The Claude session behind a task, keyed by its name: one it runs in, or — for a second
 * follow-up of the same task — the one it will be forked from the first time it opens.
 */
export type Session = { id: string; from?: string } | { forkOf: string };
export type Sessions = Record<string, Session>;
/** The session whose context a task shows: its own, or the one it forks from. */
export const sessionOf = (s?: Session): string | undefined => (s ? ("id" in s ? s.id : s.forkOf) : undefined);

/** A full context: the ring is red here. */
export const FULL = 1_000_000;

/** Coolwarm (Moreland), as in a seaborn heatmap: blue, through pale grey, to red. */
const COOLWARM = [
  [59, 76, 192], [98, 130, 234], [141, 176, 254], [184, 208, 249], [221, 221, 221],
  [245, 196, 173], [244, 154, 123], [222, 96, 77], [180, 4, 38],
];
/** A task with no session keeps a plain grey, darker than the scale's pale middle. */
export const NO_SESSION = "#9a9a9e";

/** A task's colour: its session's context on coolwarm, empty blue to red at a million tokens. */
export function sessionColor(tokens: number | null | undefined): string {
  if (tokens == null) return NO_SESSION;
  const x = Math.max(0, Math.min(1, tokens / FULL)) * (COOLWARM.length - 1);
  const i = Math.min(COOLWARM.length - 2, Math.floor(x));
  const k = x - i;
  const rgb = COOLWARM[i].map((v, j) => Math.round(v + (COOLWARM[i + 1][j] - v) * k));
  return `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

let seq = 0;
export const newId = (): string => `t${++seq}`;

const TASK = /^\s*[-*]\s+\[( |x|X)\]\s?(.*)$/;
const H1 = /^#\s+(.*)$/;
// Older stickies wrote links into the text; they are read out once and the text left plain.
const LINK = /\[\[([^\]]+)\]\]/g;
const TRAILING = /\s*→(\s*\[\[[^\]]+\]\])+\s*$/;

export const key = (text: string): string => text.trim().toLowerCase();

/** The doc, plus any links still written the old way inside task text. */
export function parse(md: string): { doc: Doc; legacy: Links } {
  const doc: Doc = { title: "", tasks: [] };
  const raw: string[] = [];
  for (const line of md.split("\n")) {
    const h = H1.exec(line);
    if (h) {
      if (!doc.title) doc.title = h[1].trim();
      continue;
    }
    const m = TASK.exec(line);
    if (!m || !m[2].trim()) continue;
    raw.push(m[2]);
    const head = m[2].replace(TRAILING, "");
    const text = (head.trim() ? head : m[2]).replace(LINK, "$1").trim();
    doc.tasks.push({ id: newId(), text, done: m[1] !== " " });
  }
  const legacy: Links = [];
  raw.forEach((r, i) => {
    for (const l of r.matchAll(LINK)) legacy.push([key(doc.tasks[i].text), key(l[1])]);
  });
  return { doc, legacy };
}

export function serialize(doc: Doc): string {
  const out: string[] = [];
  if (doc.title) out.push(`# ${doc.title}`, "");
  out.push(...doc.tasks.map((t) => `- [${t.done ? "x" : " "}] ${t.text}`));
  return out.join("\n").trimEnd() + "\n";
}

/** The saved lines, as node ids, for the tasks that exist now. */
export function edges(tasks: Task[], links: Links): [string, string][] {
  const byKey = new Map(tasks.map((t) => [key(t.text), t.id]));
  const out = new Map<string, [string, string]>();
  for (const [a, b] of links) {
    const s = byKey.get(a);
    const t = byKey.get(b);
    if (s && t && s !== t) out.set(`${s}>${t}`, [s, t]);
  }
  return [...out.values()];
}

export const SEED = serialize({
  title: "Release week",
  tasks: (
    [
      ["website", false],
      ["dmg build", false],
      ["release notes", false],
      ["announce the release", false],
      ["sign the build", false],
      ["icon", true],
      ["call Anna", false],
    ] as const
  ).map(([text, done]) => ({ id: "", text, done })),
});
export const SEED_LINKS: Links = [
  ["announce the release", "release notes"],
  ["announce the release", "website"],
  ["sign the build", "dmg build"],
];
