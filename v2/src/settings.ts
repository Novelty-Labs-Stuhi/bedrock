// Settings: how every sticky is drawn. A change is kept and shown at once, in every window.
export type Look = "flat" | "smooth" | "classic";
export type Shape = "box" | "round" | "pill" | "dot";
export type Naming = "inside" | "below" | "hover";
export type Pattern = "mesh" | "dots" | "ruled" | "none";
/** What marks a task's agent on its node: nothing, an emoji of its own, an invader standing on it, or Bedrock's own block in the agent's colour. */
export type Icons = "off" | "emoji" | "invaders" | "block";
/** Whether a task with an agent is drawn in that agent's colour, not the nodes' own. */
export type Tint = "off" | "on";
export type Settings = { look: Look; bg: string; node: string; shape: Shape; name: Naming; pattern: Pattern; icons: Icons; tint: Tint };
/** Whole looks to start from: each sets every setting; any can still be changed after. */
export const PRESETS: { name: string; s: Omit<Settings, "icons" | "tint"> }[] = [
  { name: "Bone", s: { look: "flat", bg: "#101113", node: "#e9e5da", shape: "round", name: "inside", pattern: "dots" } },
  { name: "Bone grid", s: { look: "flat", bg: "#101113", node: "#e9e5da", shape: "box", name: "inside", pattern: "mesh" } },
  { name: "Amber", s: { look: "flat", bg: "#121110", node: "#f0b44c", shape: "box", name: "inside", pattern: "mesh" } },
  { name: "Mint", s: { look: "flat", bg: "#0e1211", node: "#63d6b3", shape: "round", name: "inside", pattern: "dots" } },
  { name: "Sky", s: { look: "flat", bg: "#0d1014", node: "#7ab8ff", shape: "round", name: "inside", pattern: "none" } },
  { name: "Coral", s: { look: "flat", bg: "#131010", node: "#ff8068", shape: "round", name: "inside", pattern: "dots" } },
  { name: "Lime", s: { look: "flat", bg: "#0e100b", node: "#c9f26a", shape: "box", name: "inside", pattern: "mesh" } },
  { name: "Ice", s: { look: "flat", bg: "#0a0e13", node: "#c4e4ff", shape: "round", name: "inside", pattern: "dots" } },
  { name: "Chalk", s: { look: "flat", bg: "#1b1c1f", node: "#f5f5f2", shape: "box", name: "inside", pattern: "dots" } },
  { name: "Ink", s: { look: "flat", bg: "#f2efe8", node: "#17181b", shape: "box", name: "inside", pattern: "dots" } },
  { name: "Blueprint", s: { look: "flat", bg: "#f4f7fb", node: "#1f4fd1", shape: "box", name: "inside", pattern: "mesh" } },
  { name: "Paper", s: { look: "smooth", bg: "#f7f6f2", node: "#8a877f", shape: "round", name: "inside", pattern: "dots" } },
  { name: "Classic", s: { look: "classic", bg: "#f5f5f4", node: "#9a9a9e", shape: "box", name: "inside", pattern: "mesh" } },
];
export const DEFAULTS: Settings = { ...PRESETS[0].s, icons: "block", tint: "off" };
const same = (a: Settings, b: Partial<Settings>): boolean => (Object.keys(b) as (keyof Settings)[]).every((k) => a[k] === b[k]);

/** Black or white, whichever reads on this colour. */
export function inkOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return r * 0.299 + g * 0.587 + b * 0.114 > 140 ? "#161618" : "#f2f2f0";
}

const PATTERNS: Pattern[] = ["mesh", "dots", "ruled", "none"];

/** The settings as the page's variables, and the look and the ground's pattern as classes on the page. */
export function paint(s: Settings): void {
  const root = document.documentElement;
  root.style.setProperty("--bg", s.bg);
  root.style.setProperty("--node", s.node);
  root.style.setProperty("--on-bg", inkOn(s.bg));
  root.classList.toggle("look-flat", s.look === "flat");
  root.classList.toggle("look-smooth", s.look === "smooth");
  root.classList.toggle("look-classic", s.look === "classic");
  for (const p of PATTERNS) root.classList.toggle(`ground-${p}`, s.pattern === p);
}

const PAPER = ["#101113", "#0d1014", "#1c1c1e", "#f7f6f2", "#ffffff"];
const NODES = ["#e9e5da", "#f0b44c", "#63d6b3", "#7ab8ff", "#ff8068"];

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

/** Bedrock's tools in Claude Code: a button that puts them there, or takes them out. */
async function tools(): Promise<HTMLElement> {
  const b = el("button", "press");
  let on = false;
  const read = async (): Promise<void> => {
    on = !!(await window.v2?.mcp?.());
    b.textContent = on ? "Disconnect" : "Connect";
  };
  b.addEventListener("click", async () => {
    b.disabled = true;
    const wrong = await window.v2?.mcpSet?.(!on);
    await read();
    if (wrong) b.textContent = wrong;
    b.disabled = false;
  });
  await read();
  return b;
}

/** The settings window: a live preview, then a few groups of rows. */
export async function settingsPage(root: HTMLElement): Promise<void> {
  document.title = "Settings";
  const now: Settings = { ...DEFAULTS, ...(await window.v2?.settings?.()) };
  const page = el("div", "settings");
  const preview = el("div", "preview");
  /** Every control re-reads `now` after a change (a look also moves the shape and pattern). */
  const refresh: (() => void)[] = [];
  const save = (): void => {
    refresh.forEach((f) => f());
    drawPreview(preview, now);
    window.v2?.setSettings?.({ ...now });
  };

  const group = (title: string): HTMLElement => {
    const s = el("section");
    const g = el("div", "group");
    s.append(el("h2", "", title), g);
    page.append(s);
    return g;
  };
  const row = (into: HTMLElement, name: string, control: HTMLElement): void => {
    const r = el("div", "row");
    r.append(el("span", "", name), control);
    into.append(r);
  };
  /** A segmented control; its thumb slides under the one chosen. */
  const choice = <K extends keyof Settings>(k: K, options: [Settings[K], string][], then?: (v: Settings[K]) => void): HTMLElement => {
    const seg = el("div", "seg");
    const thumb = el("span", "thumb");
    seg.append(thumb);
    const buttons = options.map(([value, label]) => {
      const b = el("button", "", label);
      b.addEventListener("click", () => {
        now[k] = value;
        then?.(value);
        save();
      });
      seg.append(b);
      return [value, b] as const;
    });
    const mark = (): void => {
      for (const [value, b] of buttons) {
        b.classList.toggle("on", now[k] === value);
        if (now[k] === value) {
          thumb.style.left = `${b.offsetLeft}px`;
          thumb.style.width = `${b.offsetWidth}px`;
        }
      }
    };
    refresh.push(mark);
    requestAnimationFrame(mark);
    return seg;
  };
  /** A few colours to pick from, and a last one that opens the colour picker. */
  const colours = (k: "bg" | "node", presets: string[]): HTMLElement => {
    const box = el("div", "swatches");
    const custom = el("label", "swatch any");
    const input = el("input");
    input.type = "color";
    input.value = now[k];
    input.addEventListener("input", () => {
      now[k] = input.value;
      save();
    });
    custom.append(input);
    for (const c of presets) {
      const s = el("button", "swatch");
      s.dataset.c = c;
      s.style.background = c;
      s.addEventListener("click", () => {
        now[k] = c;
        save();
      });
      box.append(s);
    }
    box.append(custom);
    const mark = (): void => {
      box.querySelectorAll<HTMLElement>("button.swatch").forEach((s) => s.classList.toggle("on", s.dataset.c === now[k]));
      custom.classList.toggle("on", !presets.includes(now[k]));
      custom.style.background = presets.includes(now[k]) ? "" : now[k];
    };
    refresh.push(mark);
    mark();
    return box;
  };

  page.append(preview);
  const styles = el("section");
  styles.append(el("h2", "", "Style"));
  const cards = el("div", "presets");
  for (const p of PRESETS) {
    const card = el("button", "preset");
    card.append(thumb({ ...p.s, icons: now.icons, tint: now.tint }), el("span", "", p.name));
    card.addEventListener("click", () => {
      Object.assign(now, p.s);
      save();
    });
    cards.append(card);
    refresh.push(() => card.classList.toggle("on", same(now, p.s)));
  }
  styles.append(cards);
  page.append(styles);
  refresh.forEach((f) => f());
  const nodes = group("Nodes");
  row(nodes, "Shape", choice("shape", [["box", "Box"], ["round", "Round"], ["pill", "Pill"], ["dot", "Dot"]]));
  row(nodes, "Name", choice("name", [["inside", "Inside"], ["below", "Below"], ["hover", "On hover"]]));
  row(nodes, "Colour", colours("node", NODES));
  row(nodes, "Agent icons", choice("icons", [["off", "Off"], ["emoji", "Emoji"], ["invaders", "Invaders"], ["block", "Bedrock"]]));
  row(nodes, "Agent colours", choice("tint", [["off", "Off"], ["on", "On"]]));
  const ground = group("Background");
  row(ground, "Pattern", choice("pattern", [["mesh", "Grid"], ["dots", "Dots"], ["ruled", "Lines"], ["none", "None"]]));
  row(ground, "Colour", colours("bg", PAPER));
  if (window.v2?.mcp) row(group("Claude Code"), "Tasks from any chat", await tools());
  root.replaceChildren(page);
  drawPreview(preview, now);
}

/** A node's fill, ink and rim in the previews: the same rules the graph paints by. */
function tone(s: Settings, done: boolean): { fill: string; ink: string; line: string } {
  if (done) return { fill: s.node, ink: inkOn(s.node), line: s.node };
  return { fill: s.look === "classic" ? "#ffffff" : s.bg, ink: s.look === "flat" ? s.node : s.look === "smooth" ? inkOn(s.bg) : "#161618", line: s.node };
}
const cornerOf = (s: Settings, h: number): number => (s.shape === "dot" || s.shape === "pill" ? h / 2 : s.look === "flat" ? (s.shape === "round" ? 3 : 0) : s.shape === "round" ? 7 : 2);

/** A few nodes on the ground, as the graph will draw them. */
function drawPreview(into: HTMLElement, s: Settings): void {
  const ns = "http://www.w3.org/2000/svg";
  const W = 344;
  const H = 112;
  const ink = inkOn(s.bg);
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const add = (tag: string, attrs: Record<string, string | number>, text?: string): void => {
    const e = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    if (text) e.textContent = text;
    svg.append(e);
  };
  const step = 16;
  const faint = s.look === "smooth" ? 0.08 : 0.13;
  if (s.pattern === "mesh" || s.pattern === "ruled")
    for (let y = step; y < H; y += step) add("line", { x1: 0, y1: y + 0.5, x2: W, y2: y + 0.5, stroke: ink, "stroke-opacity": faint });
  if (s.pattern === "mesh")
    for (let x = step; x < W; x += step) add("line", { x1: x + 0.5, y1: 0, x2: x + 0.5, y2: H, stroke: ink, "stroke-opacity": faint });
  if (s.pattern === "dots")
    for (let x = step; x < W; x += step) for (let y = step; y < H; y += step) add("circle", { cx: x, cy: y, r: 1, fill: ink, "fill-opacity": 0.22 });

  const items = [
    { x: 76, y: 38, text: "website", done: false },
    { x: 238, y: 32, text: "release notes", done: false },
    { x: 160, y: 80, text: "icon", done: true },
  ];
  const line = { stroke: s.node, "stroke-width": s.look === "classic" ? 1.5 : 1.3, "stroke-opacity": s.look === "smooth" ? 0.7 : 1 };
  add("line", { x1: items[0].x, y1: items[0].y, x2: items[1].x, y2: items[1].y, ...line });
  add("line", { x1: items[0].x, y1: items[0].y, x2: items[2].x, y2: items[2].y, ...line });
  const named = s.name === "inside" && s.shape !== "dot";
  const font = { "font-size": 11, "font-family": "-apple-system, BlinkMacSystemFont, sans-serif" };
  for (const n of items) {
    const w = named ? n.text.length * 6.1 + 18 : s.shape === "dot" ? 14 : s.shape === "pill" ? 26 : 16;
    const h = named ? 24 : s.shape === "pill" ? 14 : w;
    const t = tone(s, n.done);
    add("rect", { x: n.x - w / 2, y: n.y - h / 2, width: w, height: h, rx: cornerOf(s, h), fill: t.fill, stroke: t.line, "stroke-width": s.look === "flat" ? 1.3 : 1 });
    if (named) add("text", { x: n.x, y: n.y + 4, "text-anchor": "middle", fill: t.ink, ...font, ...(s.look === "flat" ? { "font-size": 12, "font-weight": 600 } : {}) }, n.text);
    else if (s.name === "below") add("text", { x: n.x, y: n.y + h / 2 + 14, "text-anchor": "middle", fill: ink, ...font }, n.text);
  }
  into.style.background = s.bg;
  into.replaceChildren(svg);
}

/** A preset in small: its ground, a line, an open node and a done one. */
function thumb(s: Settings): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const W = 72;
  const H = 46;
  const ink = inkOn(s.bg);
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const add = (tag: string, attrs: Record<string, string | number>): void => {
    const e = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    svg.append(e);
  };
  add("rect", { width: W, height: H, fill: s.bg });
  const step = 8;
  const faint = s.look === "smooth" ? 0.1 : 0.16;
  if (s.pattern === "mesh" || s.pattern === "ruled")
    for (let y = step; y < H; y += step) add("line", { x1: 0, y1: y + 0.5, x2: W, y2: y + 0.5, stroke: ink, "stroke-opacity": faint, "stroke-width": 0.5 });
  if (s.pattern === "mesh")
    for (let x = step; x < W; x += step) add("line", { x1: x + 0.5, y1: 0, x2: x + 0.5, y2: H, stroke: ink, "stroke-opacity": faint, "stroke-width": 0.5 });
  if (s.pattern === "dots")
    for (let x = step; x < W; x += step) for (let y = step; y < H; y += step) add("circle", { cx: x, cy: y, r: 0.6, fill: ink, "fill-opacity": 0.3 });
  const a = { x: 22, y: 17 };
  const b = { x: 50, y: 30 };
  add("line", { x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: s.node, "stroke-width": 1, "stroke-opacity": 0.8 });
  const small = s.shape === "dot" || s.name !== "inside";
  for (const [p, done] of [[a, false], [b, true]] as const) {
    const w = small ? (s.shape === "pill" ? 12 : 8) : 24;
    const h = small ? 8 : 11;
    const t = tone(s, done);
    add("rect", { x: p.x - w / 2, y: p.y - h / 2, width: w, height: h, rx: cornerOf(s, h) / 2, fill: t.fill, stroke: t.line, "stroke-width": 0.9 });
    const bar = { fill: t.ink, "fill-opacity": 0.8 };
    if (!small) add("rect", { x: p.x - 7, y: p.y - 1, width: 14, height: 2, rx: 1, ...bar });
    else if (s.name === "below") add("rect", { x: p.x - 6, y: p.y + h / 2 + 3, width: 12, height: 2, rx: 1, fill: ink, "fill-opacity": 0.45 });
  }
  return svg;
}
