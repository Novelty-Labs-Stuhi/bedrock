// The graph: the sticky's tasks as nodes, and lines between the linked ones. A node is a box
// with its task's name written in it. A click on a node opens its Claude session in a
// terminal; right-click opens a wheel of slices round it (New task, Fork, done, …) — the
// first two draw a line out of the node to wherever the next click puts the new task.
// ⇧-click a node to draw a line out of it: click empty space and a new task grows there,
// already linked; click another node and the two are joined; the same node or Esc lets go. A
// click on empty space with nothing in hand writes a new task right there. Hovering a node
// shows how full its session's context is.
import cytoscape, { type Core, type NodeSingular, type Position } from "cytoscape";
import cola from "cytoscape-cola";
import { NO_SESSION, key, type Doc, type Point, type Task } from "./model";
import { DEFAULTS, inkOn, type Settings } from "./settings";
import { GAP, ringFor, wheel, type Slice } from "./wheel";
import { Arrivals, tagOf } from "./arrive";
import { invader, isBlock, isInvader, standWidth } from "./invaders";

cytoscape.use(cola);

/** A node folded down to the sticky's checkbox, which is where the morph starts and ends. */
export const DOT = 14;
const FADE = 0.3;
/** A name in its box: 11px on 14px lines, broken at 120px, with this much room round it. */
const LABEL = 11;
const LINE = 14;
const WRAP = 120;
const PAD = { x: 8, y: 5 };
/** The empty box a new task is named in. */
const DRAFT = { w: 104, h: LINE + PAD.y * 2 };
const FONT = 'system-ui, -apple-system, "Helvetica Neue", sans-serif';

let pen: CanvasRenderingContext2D | null = null;
/** The flat look writes names a size up and bold; the others, plain. */
const typeOf = (look: Settings): { size: number; weight: number } => (look.look === "flat" ? { size: 12, weight: 600 } : { size: LABEL, weight: 400 });
let type = typeOf(DEFAULTS);
const widthOf = (text: string): number => {
  pen ??= document.createElement("canvas").getContext("2d")!;
  pen.font = `${type.weight} ${type.size}px ${FONT}`;
  return pen.measureText(text).width;
};

/** A name broken into lines, and the box that holds them. */
export function boxFor(text: string): { label: string; w: number; h: number } {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && widthOf(next) > WRAP) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  lines.push(line);
  return { label: lines.join("\n"), w: Math.max(DOT * 2, Math.ceil(Math.max(...lines.map(widthOf))) + PAD.x * 2), h: lines.length * LINE + PAD.y * 2 };
}

/** An agent's mark put in its place: an emoji as text, an invader as a drawing; left alone when it is there already. */
const put = (el: HTMLElement, v: string): void => {
  if (el.dataset.v === v) return;
  el.dataset.v = v;
  if (isInvader(v)) el.replaceChildren(invader(v));
  else el.textContent = v;
};

/** A task's colour (its session's), and a word shown on hover (the context, e.g. "392k"). */
export type Ring = { color: string; note?: string; icon?: string; badge?: string; session?: string };

/** A node too small for its name, as Settings shapes it: the name goes under it, or shows on hover. */
const SMALL: Record<Settings["shape"], { w: number; h: number }> = { box: { w: 16, h: 16 }, round: { w: 16, h: 16 }, pill: { w: 26, h: 14 }, dot: { w: 14, h: 14 } };
/** Whether names are written in the boxes, with these settings. */
const inside = (look: Settings): boolean => look.name === "inside" && look.shape !== "dot";
/** A node's size and its name's lines, as Settings draws it. */
export function sizeFor(text: string, look: Settings): { label: string; w: number; h: number } {
  type = typeOf(look);
  const b = boxFor(text);
  return inside(look) ? b : { ...SMALL[look.shape], label: b.label };
}
/** How round a node's corners are. */
const cornerOf = (look: Settings, h: number): number =>
  look.shape === "pill" || look.shape === "dot" ? h / 2 : look.look === "flat" ? (look.shape === "round" ? 3 : 0) : look.shape === "round" ? 7 : 2;

/** A task drawn out of another from the menu: on the same session, or a fork of it. */
export type How = "same" | "fork";

/** The shapes artifacts come in: how big, and their corners from -1 to 1 across that. */
const round = (from: number, to: number, y: (s: number) => number): number[] =>
  Array.from({ length: 33 }, (_, i) => from + ((to - from) * i) / 32).flatMap((a) => [Math.cos(a), y(Math.sin(a))].map((v) => Math.max(-1, Math.min(1, Number(v.toFixed(4))))));
const SOLIDS: Record<string, { w: number; h: number; points: number[] }> = {
  pentagon: { w: 53, h: 50, points: [0, -1, 1, -0.236, 0.618, 1, -0.618, 1, -1, -0.236] },
  circle: { w: 49, h: 49, points: round(0.03, Math.PI * 2 + 0.03, (s) => s) },
  triangle: { w: 56, h: 48, points: [0, -1, 1, 1, -1, 1] },
  square: { w: 45, h: 45, points: [-1, -1, 1, -1, 1, 1, -1, 1] },
  half: { w: 59, h: 29.5, points: round(Math.PI, Math.PI * 2, (s) => s * 2 + 1) },
};

type Actions = {
  /** The canvas pressed: true when that only ended something being written on it. */
  pressed(): boolean;
  artifact(node: string): void;
  artifactMenu(node: string): void;
  attach(node: string, task: string): void;
  over(node: string | null): void;
  space(at: Point): void;
  open(id: string): void;
  menu(id: string): void;
  create(text: string, at: Point): void;
  spawn(from: string, text: string, at: Point, how?: How): void;
  link(from: string, to: string): void;
  moved(): void;
};

const css = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** A node's paints, two tones only: an open task is an outline on the ground, a done one solid. */
function tone(look: Settings, color: string, done: boolean): { fill: string; ink: string; line: string } {
  if (done) return { fill: color, ink: inkOn(color), line: color };
  return { fill: css("--card"), ink: look.look === "flat" ? color : css("--ink"), line: color };
}

function style(look: Settings): cytoscape.StylesheetJson {
  const named = inside(look);
  const box = {
    shape: look.shape === "dot" ? "ellipse" : "round-rectangle",
    "corner-radius": 2,
    // A white box with a thin rim: still to do. Done fills it in.
    "background-color": css("--card"),
    "border-width": look.look === "flat" ? 1.3 : 1,
    "border-color": css("--node") || NO_SESSION,
    "overlay-opacity": 0,
  };
  return [
    // No grey disc where the canvas is pressed (cytoscape's own touch feedback).
    { selector: "core", style: { "active-bg-opacity": 0, "selection-box-opacity": 0 } },
    {
      selector: "node.task",
      style: {
        ...box,
        width: "data(w)",
        height: "data(h)",
        "corner-radius": "data(r)",
        // The name, already broken into lines that fit the box; or under a node too small for it.
        label: "data(label)",
        color: named ? "data(ink)" : css("--on-bg") || css("--ink"),
        "font-family": FONT,
        "font-size": typeOf(look).size,
        "font-weight": typeOf(look).weight,
        "line-height": LINE / typeOf(look).size,
        "background-color": "data(fill)",
        "text-valign": named ? "center" : "bottom",
        "text-halign": "center",
        "text-margin-y": named ? 0 : 4,
        "text-wrap": "wrap",
        "text-max-width": "1000px",
        "text-opacity": look.name === "hover" ? 0 : 1,
        // A name under its node sits on a patch of the ground, so lines never run through it.
        "text-background-color": css("--bg"),
        "text-background-opacity": named ? 0 : 1,
        "text-background-padding": 2,
        "text-background-shape": "round-rectangle",
        "border-color": "data(line)",
        "transition-property": "width, height, opacity, text-opacity",
        "transition-duration": FADE,
      },
    },
    {
      selector: "node.task.hover",
      style:
        look.look === "flat"
          ? { "z-index": 10, "text-opacity": 1, "overlay-color": css("--on-bg"), "overlay-opacity": 0.14, "overlay-padding": 0, "overlay-shape": "round-rectangle" }
          : { "border-width": 2, "z-index": 10, "text-opacity": 1 },
    },
    { selector: "node.task.editing", style: { "text-opacity": 0 } },
    { selector: "node.task.folded", style: { width: DOT, height: DOT, "text-opacity": 0, "border-width": 1 } },
    { selector: "node.task.fresh", style: { opacity: 0.45, "text-opacity": 0 } },
    {
      selector: "node.artifact",
      style: {
        shape: "polygon",
        width: "data(w)",
        height: "data(h)",
        "background-color": "data(color)",
        "border-width": 0,
        "overlay-opacity": 0,
        // Its name, right of it, with a rim of the ground so that a line under it does not run through the words.
        label: "data(tag)",
        color: look.look === "flat" ? css("--node") : css("--on-bg"),
        "font-family": FONT,
        "font-size": 12,
        "font-weight": 600,
        "line-height": 1.3,
        "text-wrap": "wrap",
        "text-max-width": "1000px",
        "text-valign": "center",
        "text-halign": "right",
        "text-justification": "left",
        "text-margin-x": 8,
        "text-outline-color": css("--bg"),
        "text-outline-width": 2,
        "transition-property": "width, height, opacity, text-opacity",
        "transition-duration": FADE,
      },
    },
    // Corners cannot be read off a node's data: a rule for each.
    ...Object.entries(SOLIDS).map(([solid, { points }]) => ({ selector: `node.artifact[solid = "${solid}"]`, style: { "shape-polygon-points": points } })),
    { selector: "node.artifact.left", style: { "text-halign": "left", "text-justification": "right", "text-margin-x": -8 } },
    { selector: "node.artifact.quiet", style: { "text-opacity": 0 } },
    { selector: "node.artifact.folded", style: { width: DOT, height: DOT, "text-opacity": 0 } },
    { selector: "node.dim, edge.dim", style: { opacity: 0.3 } },
    { selector: "node.draft", style: { ...box, width: DRAFT.w, height: DRAFT.h, "border-style": "dashed", label: "", opacity: 0.6 } },
    {
      selector: "edge",
      style: {
        width: look.look === "classic" ? 1.5 : look.look === "flat" ? 1.3 : 1.25,
        "line-opacity": look.look === "smooth" ? 0.7 : 1,
        // A line carries its parent's colour: the session the follow-up came out of.
        "line-color": "data(color)",
        "curve-style": "straight",
        "overlay-opacity": 0,
        "transition-property": "opacity",
        "transition-duration": FADE,
      },
    },
    { selector: "edge.draft", style: { opacity: 0.6 } },
    // The line in hand: its loose end is an invisible point that follows the pointer.
    { selector: "node.aim", style: { width: 1, height: 1, opacity: 0, events: "no" } },
    { selector: "edge.aim", style: { opacity: 0.6, events: "no" } },
    { selector: "node.source", style: { "underlay-color": css("--on-bg") || css("--ink"), "underlay-opacity": 0.18, "underlay-padding": 5, "underlay-shape": "round-rectangle" } },
  ] as unknown as cytoscape.StylesheetJson;
}

export class Graph {
  readonly cy: Core;
  private input: HTMLInputElement | null = null;
  /** The small yellow note under a hovered node. */
  private tip: HTMLElement | null = null;
  /** When a name field last closed: pressing the canvas blurs it a moment before the tap lands. */
  private closedAt = 0;
  /** The node a line is being drawn out of. */
  private source: NodeSingular | null = null;
  /** Set when the line came from the wheel: on the same session (+), or a fork, which only makes a new task. */
  private how: How | "join" | undefined;
  /** How nodes are drawn, from Settings. */
  private look: Settings = DEFAULTS;
  /** The agents' emojis: a layer over the canvas, one mark per node that has one. */
  private icons: HTMLElement;
  private marks = new Map<string, HTMLElement>();
  /** The nodes whose agent is at work (their figure moves), and those whose agent is not running (it sleeps). */
  private working = new Set<string>();
  private asleep = new Set<string>();
  /** The nodes whose agent finished and has not been looked at: their figure hops until one is clicked. */
  private finished = new Set<string>();
  /** The node under the cursor: a finished task shows its agent only while the cursor is on it. */
  private over: string | null = null;
  private arrivals: Arrivals;

  constructor(
    private container: HTMLElement,
    private on: Actions,
  ) {
    this.cy = cytoscape({
      container,
      style: style(this.look),
      minZoom: 0.2,
      maxZoom: 3,
      boxSelectionEnabled: false,
      autounselectify: true,
    });
    this.arrivals = new Arrivals(this.cy, () => this.on.moved());
    this.icons = container.appendChild(Object.assign(document.createElement("div"), { className: "icons" }));
    this.cy.on("render", () => this.mark());
    this.cy.on("tap", "node.task", (e) => {
      const n = e.target as NodeSingular;
      if (this.on.pressed()) return;
      if (this.input) return this.input.blur();
      if (performance.now() - this.closedAt < 400) return;
      const from = this.source;
      if (!from) return (e.originalEvent as MouseEvent | undefined)?.shiftKey ? this.hold(n) : this.on.open(n.id());
      const how = this.how;
      this.drop();
      // Out of an artifact, it hangs that on the task; one meant for an artifact is not for a task.
      if (from.hasClass("artifact")) return how === "fork" ? undefined : this.on.attach(from.id(), n.id());
      if (how === "join") return;
      // Dropped on another node, the line joins the two — ⇧-click's, or the wheel's + (a fork only makes a new task).
      if (how !== "fork" && from.id() !== n.id()) this.on.link(from.id(), n.id());
    });
    this.cy.on("tap", (e) => {
      if (e.target !== this.cy) return;
      if (this.on.pressed()) return;
      if (this.input) return this.input.blur();
      // The click that closed a name field is only that.
      if (performance.now() - this.closedAt < 400) return;
      const from = this.source;
      const how = this.how;
      this.drop();
      // A line meant to join a task and an artifact makes no new task.
      if (how === "join") return;
      this.prompt(e.position, from ?? undefined, how);
    });
    this.cy.on("mousemove", (e) => {
      if (this.source) this.cy.getElementById("aim").position({ ...e.position });
    });
    this.cy.on("cxttap", "node.task", (e) => {
      const n = e.target as NodeSingular;
      this.drop();
      pulse(n);
      this.on.menu(n.id());
    });
    this.cy.on("cxttap", (e) => {
      if (e.target !== this.cy) return;
      this.drop();
      this.input?.blur();
      this.on.space({ ...e.position });
    });
    this.cy.on("tap", "node.artifact", (e) => {
      if (this.on.pressed()) return;
      if (this.input) return this.input.blur();
      const from = this.source;
      const how = this.how;
      if (!from && (e.originalEvent as MouseEvent | undefined)?.shiftKey) return this.hold(e.target as NodeSingular);
      this.drop();
      // A line dropped on it, out of a task, hangs it there.
      if (!from) this.on.artifact(e.target.id());
      else if (how !== "fork" && from.hasClass("task")) this.on.attach(e.target.id(), from.id());
    });
    this.cy.on("cxttap", "node.artifact", (e) => {
      this.drop();
      this.on.artifactMenu(e.target.id());
    });
    this.cy.on("mouseover", "node.artifact", (e) => this.on.over(e.target.id()));
    this.cy.on("mouseout", "node.artifact", () => this.on.over(null));
    this.cy.on("dragfree", "node", () => this.on.moved());
    this.cy.on("mouseover", "node.task", (e) => {
      e.target.addClass("hover");
      this.over = e.target.id();
      this.mark();
      this.note(e.target as NodeSingular);
    });
    this.cy.on("mouseout", "node.task", (e) => {
      e.target.removeClass("hover");
      this.over = null;
      this.mark();
      this.note(null);
    });
    this.cy.on("viewport tapstart", () => this.note(null));
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.drop();
    });
    container.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  /** Settings changed: nodes take the new shape and the stylesheet is read off the page again. */
  setLook(look: Settings): void {
    this.look = look;
    this.cy.batch(() => {
      this.cy.nodes(".task").forEach((n) => {
        const s = sizeFor(n.data("text") ?? "", look);
        n.data({ ...s, ...tone(look, (n.data("color") as string) || css("--node"), n.hasClass("done")), r: cornerOf(look, s.h) });
      });
    });
    this.restyle();
  }

  /** Makes the graph show exactly this sticky; new nodes start where `place` says. */
  sync(doc: Doc, edges: [string, string][], place: (t: Task) => Point | undefined, ring: (t: Task) => Ring): void {
    const ids = new Set(doc.tasks.map((t) => t.id));
    const ext = this.cy.extent();
    const middle = { x: (ext.x1 + ext.x2) / 2, y: (ext.y1 + ext.y2) / 2 };
    const folded = this.cy.nodes(".task").first().hasClass("folded");
    const fresh: NodeSingular[] = [];
    this.cy.batch(() => {
      for (const t of doc.tasks) {
        let n = this.cy.getElementById(t.id);
        if (n.empty()) {
          n = this.cy.add({
            group: "nodes",
            data: { id: t.id },
            position: { ...(place(t) ?? middle) },
            classes: folded ? "task folded" : "task fresh",
          });
          if (!folded) fresh.push(n);
        }
        const r = ring(t);
        const icon = r.icon ?? "";
        const size = sizeFor(t.text, this.look);
        n.data({ ...size, ...tone(this.look, r.color, t.done), r: cornerOf(this.look, size.h), text: t.text, note: r.note ?? "", key: key(t.text), color: r.color, icon, badge: icon ? (r.badge ?? "") : "", session: r.session ?? "" });
        n.toggleClass("done", t.done);
      }
      this.cy.nodes(".task").filter((n) => !ids.has(n.id())).remove();
      this.cy.edges().not(".draft").not(".art").not(".aim").remove();
      for (const [source, target] of edges) {
        const parent = doc.tasks.find((t) => t.id === source);
        this.cy.add({ group: "edges", data: { id: `${source}>${target}`, source, target, color: parent ? ring(parent).color : css("--node") || NO_SESSION } });
      }
    });
    // Made on the graph: it starts as faint as the draft it replaces, then fades up.
    if (fresh.length) requestAnimationFrame(() => fresh.forEach((n) => n.removeClass("fresh")));
  }

  /** Which nodes' agents are at work now, and which are not running at all. */
  agents(working: Set<string>, asleep: Set<string>, finished: Set<string>): void {
    this.working = working;
    this.asleep = asleep;
    this.finished = finished;
    this.mark();
  }

  /** Every emoji put where its node is drawn now: on its top right corner. */
  private mark(): void {
    const z = this.cy.zoom();
    const seen = new Set<string>();
    this.cy.nodes(".task").forEach((n) => {
      const icon = n.data("icon") as string;
      if (!icon) return;
      seen.add(n.id());
      let m = this.marks.get(n.id());
      if (!m) {
        m = document.createElement("span");
        m.append(document.createElement("b"), document.createElement("i"));
        this.icons.append(m);
        this.marks.set(n.id(), m);
      }
      const [face, badge] = [m.firstElementChild as HTMLElement, m.lastElementChild as HTMLElement];
      put(face, icon);
      put(badge, (n.data("badge") as string) || "");
      const p = n.renderedPosition();
      const x = p.x + n.renderedWidth() / 2;
      const y = p.y - n.renderedHeight() / 2;
      const standing = isInvader(icon);
      m.classList.toggle("inv", standing);
      if (standing) {
        // An invader stands on the node's top edge, by its right corner: in from where the corner
        // rounds off, or in the middle of a node too narrow to stand it anywhere else.
        // The node is measured to the outside of its line (drawn half in, half out), so the feet
        // rest on the line and a square node's corner is the invader's own.
        const [w, r] = [n.width(), n.data("r") as number];
        const line = (parseFloat(n.style("border-width")) || 0) / 2;
        const wide = standWidth(icon);
        const inset = w - 2 * r >= wide ? r - line : (w - wide) / 2;
        m.style.setProperty("--z", String(z));
        m.style.transform = `translate(${x - inset * z}px, ${y - line * z}px) translate(-100%, -100%)`;
      } else m.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%) scale(${z})`;
      // A finished task's agent is put away, and comes out only while the cursor is on that very node.
      const resting = n.hasClass("done") && n.id() !== this.over;
      const hidden = resting || n.hasClass("folded") || n.hasClass("fresh") || n.hasClass("editing");
      // The block is not faded: put away, it is down inside its node. It stands on its feet while
      // its agent is running, and sleeps folded into its square while it is not.
      const asleep = this.asleep.has(n.id());
      const jumper = isBlock(icon);
      const away = jumper && hidden;
      const up = jumper && !asleep;
      m.classList.toggle("asleep", asleep);
      m.classList.toggle("jumper", jumper);
      m.classList.toggle("away", away);
      m.classList.toggle("up", up);
      m.style.opacity = hidden && !jumper ? "0" : String(n.style("opacity"));
      m.classList.toggle("busy", this.working.has(n.id()));
      m.classList.toggle("finished", this.finished.has(n.id()) && !hidden);
    });
    for (const [id, m] of this.marks) {
      if (seen.has(id)) continue;
      m.remove();
      this.marks.delete(id);
    }
  }

  /** The colours changed in Settings: the stylesheet is read off the page again. */
  restyle(): void {
    (this.cy.style() as unknown as { fromJson(json: unknown): { update(): void } }).fromJson(style(this.look)).update();
  }

  /** Points taken by every task node but these. */
  occupied(skip: Set<string>): Point[] {
    return this.cy
      .nodes(".task, .artifact")
      .filter((n) => !skip.has(n.id()))
      .map((n) => ({ ...(n as NodeSingular).position() }));
  }

  /** If a node landed on another, it glides to the nearest free spot. */
  async nudge(id: string): Promise<void> {
    const n = this.cy.getElementById(id);
    if (n.empty()) return;
    const at = n.position();
    const to = spot(at, this.occupied(new Set([id])));
    if (Math.hypot(to.x - at.x, to.y - at.y) < 1) return;
    await play(n as NodeSingular, { position: to, duration: 380, easing: "ease-out-cubic" });
  }

  /** A task an agent added comes in, out of the one it follows (src/arrive.ts); answers with where it is headed. */
  arrive(id: string, by?: string): Point {
    return this.arrivals.add(id, by);
  }

  /** An artifact given another shape or colour. */
  reshape(a: { id: string; shape: string; color: string }): void {
    const s = SOLIDS[a.shape] ?? SOLIDS.circle;
    this.cy.getElementById(`a:${a.id}`).data({ w: s.w, h: s.h, solid: a.shape in SOLIDS ? a.shape : "circle", color: a.color });
  }

  /** An artifact's shape put on the graph; `grow`: it opens there out of a dot. */
  shape(a: { id: string; shape: string; color: string }, at: Point, grow = false): void {
    const s = SOLIDS[a.shape] ?? SOLIDS.circle;
    const n = this.cy.add({ group: "nodes", data: { id: `a:${a.id}`, tag: "", w: s.w, h: s.h, solid: a.shape in SOLIDS ? a.shape : "circle", color: a.color }, position: { ...at }, classes: grow ? "artifact folded" : "artifact" });
    if (grow) setTimeout(() => n.removeClass("folded"), 30);
  }

  /** An artifact's name, in its lines. */
  tag(node: string, text: string): void {
    const n = this.cy.getElementById(node);
    if (n.data("tag") !== text) n.data("tag", text);
  }

  /** Each name right of its shape; left, where a box or a line is in the way on the right and less so there. */
  sides(): void {
    const boxes = this.cy.nodes(".task, .artifact").toArray() as NodeSingular[];
    const lines = this.cy.edges().toArray().map((e) => [e.source().position(), e.target().position()]);
    this.cy.batch(() => {
      for (const n of boxes) {
        if (!n.data("tag")) continue;
        const bad = (left: boolean): number => {
          const t = tagOf(n, n.position(), left)!;
          const over = (x: number, y: number, w: number, h: number): boolean => Math.abs(x - t.x) < (w + t.w) / 2 && Math.abs(y - t.y) < (h + t.h) / 2;
          return (
            3 * boxes.filter((o) => o !== n && over(o.position("x"), o.position("y"), o.data("w"), o.data("h"))).length +
            lines.filter(([a, b]) => Array.from({ length: 41 }, (_, i) => i / 40).some((k) => over(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, 0, 0))).length
          );
        };
        n.toggleClass("left", bad(true) < bad(false));
      }
    });
  }

  /** One node by itself, the rest stepped back; null: all as they were. */
  only(node: string | null): void {
    this.note(null);
    this.cy.batch(() => {
      this.cy.elements(".dim").removeClass("dim");
      if (node) this.cy.elements().not(this.cy.getElementById(node)).addClass("dim");
    });
  }

  /** A new task named right here. */
  writeAt(at: Point): void {
    this.prompt(at);
  }

  /** A node given an agent says so. */
  greet(id: string): void {
    const n = this.cy.getElementById(id);
    if (n.nonempty()) pulse(n as NodeSingular);
  }

  /** Folded: every node shrunk to a checkbox. */
  fold(on: boolean): void {
    this.drop();
    this.arrivals.finish();
    this.cy.nodes(".task").toggleClass("folded", on);
  }

  /** Every task node's position, by task name. */
  positions(): Record<string, Point> {
    const out: Record<string, Point> = {};
    this.cy.nodes(".task").forEach((n) => {
      const p = n.position();
      out[n.data("key")] = { x: Math.round(p.x), y: Math.round(p.y) };
    });
    return out;
  }

  /** From the menu: a line out of this task or artifact, and the next click on empty space makes the new one there. */
  aim(id: string, how: How): void {
    const n = this.cy.getElementById(id);
    if (n.nonempty()) this.hold(n as NodeSingular, how);
  }

  /** A line out of a task or an artifact, to be dropped on one of the other kind: the two are connected, and nothing more. */
  join(id: string): void {
    const n = this.cy.getElementById(id);
    if (n.nonempty()) this.hold(n as NodeSingular, "join");
  }

  /** The colour of a line out of this node: a task's own; out of an artifact, the plain one. */
  lineOf(from: NodeSingular): string {
    return from.hasClass("artifact") ? css("--node") || NO_SESSION : (from.data("color") as string);
  }

  /** A line out of this node, its loose end on the pointer, until the next click. */
  private hold(from: NodeSingular, how?: How | "join"): void {
    this.drop();
    this.source = from;
    this.how = how;
    from.addClass("source");
    this.cy.add({ group: "nodes", data: { id: "aim" }, position: { ...from.position() }, classes: "aim" });
    this.cy.add({ group: "edges", data: { id: "aim-edge", source: from.id(), target: "aim", color: this.lineOf(from) }, classes: "aim" });
  }

  /** From the menu: the task's name in a field over its box; Enter keeps it, Escape drops it. */
  rename(id: string, was: string, done: (text: string) => void): void {
    const n = this.cy.getElementById(id);
    if (n.empty()) return;
    this.input?.blur();
    const input = this.field(n as NodeSingular);
    input.value = was;
    n.addClass("editing");
    let cancelled = false;
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) input.blur();
      if (e.key === "Escape") {
        cancelled = true;
        input.blur();
      }
    });
    input.addEventListener("blur", () => {
      input.remove();
      if (this.input === input) this.input = null;
      this.closedAt = performance.now();
      n.removeClass("editing");
      const text = input.value.trim();
      if (!cancelled && text !== was) done(text);
    });
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
  }

  /**
   * The wheel round this node; resolves to the slice picked, or null. A node too near the
   * window's edge for the whole ring first glides in, the graph with it.
   */
  async wheel(id: string, slices: Slice[]): Promise<string | null> {
    const n = this.cy.getElementById(id);
    if (n.empty()) return null;
    this.input?.blur();
    n.removeClass("hover");
    // Round a box, the ring clears its corners.
    const radius = (Math.hypot(n.data("w") as number, n.data("h") as number) / 2) * this.cy.zoom();
    const reach = radius + GAP + ringFor(radius) + 6;
    const r = n.renderedPosition();
    // Into the window if there is room for it; centred on the axis where there is not.
    const fit = (v: number, size: number): number => (size < reach * 2 ? size / 2 : Math.max(reach, Math.min(v, size - reach))) - v;
    const by = { x: fit(r.x, this.container.clientWidth), y: fit(r.y, this.container.clientHeight) };
    if (Math.hypot(by.x, by.y) > 1) await this.cy.animation({ panBy: by, duration: 180, easing: "ease-out-cubic" } as never).play().promise();
    const at = n.renderedPosition();
    const pick = await wheel(this.container, { x: at.x, y: at.y }, radius, n.data("color") as string, slices);
    this.closedAt = performance.now();
    return pick;
  }

  /** A text field laid over a node's box, at the graph's zoom: where a name is typed. */
  private field(n: NodeSingular): HTMLInputElement {
    const input = document.createElement("input");
    input.className = "prompt";
    const r = n.renderedPosition();
    const z = this.cy.zoom();
    input.style.left = `${this.container.offsetLeft + r.x}px`;
    input.style.top = `${this.container.offsetTop + r.y}px`;
    input.style.width = `${Math.max(n.width(), DRAFT.w) * z}px`;
    input.style.height = `${DRAFT.h * z}px`;
    input.style.fontSize = `${typeOf(this.look).size * z}px`;
    input.style.fontWeight = String(typeOf(this.look).weight);
    this.container.parentElement!.append(input);
    this.input = input;
    return input;
  }

  /** The note under this node (how full its session's context is), or none. */
  private note(n: NodeSingular | null): void {
    const text = (n?.data("note") as string | undefined) ?? "";
    if (!n || !text || this.input) {
      this.tip?.remove();
      this.tip = null;
      return;
    }
    this.tip ??= this.container.parentElement!.appendChild(Object.assign(document.createElement("div"), { className: "tip" }));
    this.tip.textContent = text;
    const r = n.renderedPosition();
    this.tip.style.left = `${this.container.offsetLeft + r.x}px`;
    this.tip.style.top = `${this.container.offsetTop + r.y + (n.renderedHeight() / 2) + 5}px`;
  }

  /** Lets go of the line in hand, if any. */
  private drop(): void {
    if (!this.source) return;
    this.source.removeClass("source");
    this.source = null;
    this.how = undefined;
    this.cy.remove("#aim, #aim-edge");
  }

  /**
   * A faint box where the new task will be, a line to its parent if it has one, and a
   * field in it for the name. Enter makes it real; Escape or an empty name drops it.
   */
  private prompt(at: Position, from?: NodeSingular, how?: How): void {
    this.input?.blur();
    const draft = this.cy.add({
      group: "nodes",
      data: { id: "draft" },
      position: { ...at },
      classes: "draft",
    });
    if (from) this.cy.add({ group: "edges", data: { id: "draft-edge", source: from.id(), target: "draft", color: this.lineOf(from) }, classes: "draft" });

    const input = this.field(draft);
    input.placeholder = "new task";

    let cancelled = false;
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) input.blur();
      if (e.key === "Escape") {
        cancelled = true;
        input.blur();
      }
    });
    input.addEventListener("blur", () => {
      input.remove();
      if (this.input === input) this.input = null;
      this.closedAt = performance.now();
      this.cy.remove("#draft, #draft-edge");
      const text = input.value.trim();
      if (!text || cancelled) return;
      const to = { x: at.x, y: at.y };
      if (from) this.on.spawn(from.id(), text, to, how);
      else this.on.create(text, to);
    });
    input.focus();
    requestAnimationFrame(() => input.focus());
  }
}

/** Room a box needs around it. */
const ROOM = { x: 150, y: 44 };

/** The nearest point to `near` clear of every `taken` one — searched on a widening spiral. */
export function spot(near: Point, taken: Point[]): Point {
  for (let i = 0; i < 600; i++) {
    const r = i === 0 ? 0 : 10 + i * 2.5;
    const a = i * 2.4;
    const p = { x: near.x + r * Math.cos(a), y: near.y + r * Math.sin(a) };
    if (taken.every((o) => ((o.x - p.x) / ROOM.x) ** 2 + ((o.y - p.y) / ROOM.y) ** 2 >= 1)) return p;
  }
  return near;
}

/** One node animation, awaited. (The typings demand position, style and more all at once.) */
export const play = (n: NodeSingular, opts: Record<string, unknown>): Promise<unknown> =>
  n.animation(opts as never).play().promise();

function pulse(n: NodeSingular): void {
  n.stop(true);
  const [w, h] = [n.data("w") as number, n.data("h") as number];
  play(n, { style: { width: w + 6, height: h + 6 }, duration: 110, easing: "ease-out" })
    .then(() => play(n, { style: { width: w, height: h }, duration: 180, easing: "ease-in-out" }))
    .then(() => n.removeStyle("width height"));
}
