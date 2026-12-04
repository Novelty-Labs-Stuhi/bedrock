// The graph: the sticky's tasks as nodes, and lines between the linked ones. A click on a
// node opens its Claude session in a terminal; right-click opens a wheel of slices round it
// (New task, Fork, done, …) — the first two draw a line out of the node to wherever the next click puts the new task. ⇧-click a node to draw a line out of it: click empty space and a new task
// grows there, already linked; click another node and the two are joined; the same node or
// Esc lets go. A click on empty space with nothing in hand writes a new task right there. Every node is
// grey; hovering one shows how full its session's context is.
import cytoscape, { type Core, type NodeSingular, type Position } from "cytoscape";
import cola from "cytoscape-cola";
import { NO_SESSION, key, type Doc, type Point, type Task } from "./model";
import { GAP, ringFor, wheel, type Slice } from "./wheel";

cytoscape.use(cola);

/** A node at rest, as the cose-bilkent demo draws them: 30, 70 or 110 across. Here the size
    says how connected a task is rather than being drawn at random. */
export const SIZE = 30;
const SIZES = [30, 70, 110];
export const sizeFor = (degree: number): number => SIZES[degree >= 4 ? 2 : degree >= 2 ? 1 : 0];
const fontFor = (size: number): number => Math.max(NAME_FONT, Math.round(size / 3));
/** A node folded down to the sticky's checkbox, which is where the morph starts and ends. */
export const DOT = 16;
const FADE = 0.3;
/** Bedrock's names: 4px off the node's right rim, 10px at the smallest. */
const NAME_FONT = 10;
const NAME_MARGIN = 4;
const FONT = 'system-ui, -apple-system, "Helvetica Neue", sans-serif';

/** A task's colour (its session's), and a word for the hover name (the context, e.g. "392k"). */
export type Ring = { color: string; note?: string };
/** A task drawn out of another from the menu: on the same session, or a fork of it. */
export type How = "same" | "fork";

type Actions = {
  open(id: string): void;
  menu(id: string): void;
  create(text: string, at: Point): void;
  spawn(from: string, text: string, at: Point, how?: How): void;
  link(from: string, to: string): void;
  moved(): void;
};

const css = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function style(): cytoscape.StylesheetJson {
  const node = {
    width: SIZE,
    height: SIZE,
    // A ring: still to do. Done fills it in.
    "background-color": css("--bg"),
    "border-width": 3,
    "border-color": css("--node") || NO_SESSION,
    // No names on the graph: a node is its task, and the sticky holds the words.
    "overlay-opacity": 0,
  };
  return [
    // No grey disc where the canvas is pressed (cytoscape's own touch feedback).
    { selector: "core", style: { "active-bg-opacity": 0, "selection-box-opacity": 0 } },
    {
      selector: "node.task",
      style: {
        ...node,
        width: "data(size)",
        height: "data(size)",
        // The name is there only while the pointer is on the node, as Bedrock draws it.
        label: "data(name)",
        color: css("--on-bg") || css("--ink"),
        "font-family": FONT,
        "font-size": "data(font)",
        "text-valign": "center",
        "text-halign": "right",
        "text-margin-x": NAME_MARGIN,
        "text-wrap": "wrap",
        "text-justification": "left",
        "text-max-width": "data(wrap)",
        "text-opacity": 0,
        // Backed by the ground, so a line running under the words stops at them.
        "text-background-color": css("--bg"),
        "text-background-opacity": 0,
        "text-background-padding": "2px",
        "text-background-shape": "roundrectangle",
        "border-color": "data(color)",
        "transition-property": "width, height, opacity",
        "transition-duration": FADE,
      },
    },
    { selector: "node.task.hover", style: { "text-opacity": 1, "text-background-opacity": 0.85, "z-index": 10 } },
    {
      selector: "node.task.done",
      style: { "background-color": "data(color)" },
    },
    { selector: "node.task.folded", style: { width: DOT, height: DOT, "text-opacity": 0, "border-width": 2 } },
    { selector: "node.task.fresh", style: { opacity: 0.45, "text-opacity": 0 } },
    { selector: "node.draft", style: { ...node, label: "", opacity: 0.45 } },
    {
      selector: "edge",
      style: {
        width: 3,
        // A line carries its parent's colour: the session the follow-up came out of.
        "line-color": "data(color)",
        "curve-style": "straight",
        "overlay-opacity": 0,
      },
    },
    { selector: "edge.draft", style: { opacity: 0.6 } },
    // The line in hand: its loose end is an invisible point that follows the pointer.
    { selector: "node.aim", style: { width: 1, height: 1, opacity: 0, events: "no" } },
    { selector: "edge.aim", style: { opacity: 0.6, events: "no" } },
    { selector: "node.task.source", style: { "underlay-color": css("--on-bg") || css("--ink"), "underlay-opacity": 0.18, "underlay-padding": 9, "underlay-shape": "ellipse" } },
  ] as unknown as cytoscape.StylesheetJson;
}

export class Graph {
  readonly cy: Core;
  private input: HTMLInputElement | null = null;
  /** When a name field last closed: pressing the canvas blurs it a moment before the tap lands. */
  private closedAt = 0;
  /** The node a line is being drawn out of. */
  private source: NodeSingular | null = null;
  /** Set when the line came from the wheel: on the same session (+), or a fork, which only makes a new task. */
  private how: How | undefined;

  constructor(
    private container: HTMLElement,
    private on: Actions,
  ) {
    this.cy = cytoscape({
      container,
      style: style(),
      minZoom: 0.2,
      maxZoom: 3,
      boxSelectionEnabled: false,
      autounselectify: true,
    });
    this.cy.on("tap", "node.task", (e) => {
      const n = e.target as NodeSingular;
      if (this.input) return this.input.blur();
      if (performance.now() - this.closedAt < 400) return;
      const from = this.source;
      if (!from) return (e.originalEvent as MouseEvent | undefined)?.shiftKey ? this.hold(n) : this.on.open(n.id());
      const how = this.how;
      this.drop();
      // Dropped on another node, the line joins the two — ⇧-click's, or the wheel's + (a fork only makes a new task).
      if (how !== "fork" && from.id() !== n.id()) this.on.link(from.id(), n.id());
    });
    this.cy.on("tap", (e) => {
      if (e.target !== this.cy) return;
      if (this.input) return this.input.blur();
      // The click that closed a name field is only that.
      if (performance.now() - this.closedAt < 400) return;
      const from = this.source;
      const how = this.how;
      this.drop();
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
      if (e.target === this.cy) this.drop();
    });
    this.cy.on("dragfree", "node", () => this.on.moved());
    this.cy.on("mouseover", "node.task", (e) => e.target.addClass("hover"));
    this.cy.on("mouseout", "node.task", (e) => e.target.removeClass("hover"));
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.drop();
    });
    container.addEventListener("contextmenu", (e) => e.preventDefault());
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
        n.data({ name: r.note ? `${t.text} · ${r.note}` : t.text, key: key(t.text), color: r.color });
        n.toggleClass("done", t.done);
      }
      this.cy.nodes(".task").filter((n) => !ids.has(n.id())).remove();
      this.cy.edges(":not(.draft)").remove();
      for (const [source, target] of edges) {
        const parent = doc.tasks.find((t) => t.id === source);
        this.cy.add({ group: "edges", data: { id: `${source}>${target}`, source, target, color: parent ? ring(parent).color : css("--node") || NO_SESSION } });
      }
      this.cy.nodes(".task").forEach((n) => {
        const size = sizeFor(n.connectedEdges(":not(.draft)").length);
        // The name grows with its circle: a third of its width, never under Bedrock's 10px.
        const font = fontFor(size);
        n.data({ size, font, wrap: `${font * 8}px` });
      });
    });
    // Made on the graph: it starts as faint as the draft it replaces, then fades up.
    if (fresh.length) requestAnimationFrame(() => fresh.forEach((n) => n.removeClass("fresh")));
  }

  /** The colours changed in Settings: the stylesheet is read off the page again. */
  restyle(): void {
    (this.cy.style() as unknown as { fromJson(json: unknown): { update(): void } }).fromJson(style()).update();
  }

  /** Points taken by every task node but these. */
  occupied(skip: Set<string>): Point[] {
    return this.cy
      .nodes(".task")
      .filter((n) => !skip.has(n.id()))
      .map((n) => ({ ...(n as NodeSingular).position() }));
  }

  /** If a node landed on another (labels included), it glides to the nearest free spot. */
  async nudge(id: string): Promise<void> {
    const n = this.cy.getElementById(id);
    if (n.empty()) return;
    const at = n.position();
    const to = spot(at, this.occupied(new Set([id])));
    if (Math.hypot(to.x - at.x, to.y - at.y) < 1) return;
    await play(n as NodeSingular, { position: to, duration: 380, easing: "ease-out-cubic" });
  }

  /** Folded: every node shrunk to a checkbox. */
  fold(on: boolean): void {
    this.drop();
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

  /** From the menu: a line out of this task, and the next click on empty space makes the new one there. */
  aim(id: string, how: How): void {
    const n = this.cy.getElementById(id);
    if (n.nonempty()) this.hold(n as NodeSingular, how);
  }

  /** A line out of this node, its loose end on the pointer, until the next click. */
  private hold(from: NodeSingular, how?: How): void {
    this.drop();
    this.source = from;
    this.how = how;
    from.addClass("source");
    this.cy.add({ group: "nodes", data: { id: "aim" }, position: { ...from.position() }, classes: "aim" });
    this.cy.add({ group: "edges", data: { id: "aim-edge", source: from.id(), target: "aim", color: from.data("color") }, classes: "aim" });
  }

  /** From the menu: the task's name in a box beside its node; Enter keeps it, Escape drops it. */
  rename(id: string, was: string, done: (text: string) => void): void {
    const n = this.cy.getElementById(id);
    if (n.empty()) return;
    this.input?.blur();
    const input = document.createElement("input");
    input.className = "prompt";
    input.value = was;
    const r = n.renderedPosition();
    const z = this.cy.zoom();
    input.style.left = `${this.container.offsetLeft + r.x + (n.width() / 2 + NAME_MARGIN) * z}px`;
    input.style.top = `${this.container.offsetTop + r.y}px`;
    input.style.fontSize = `${NAME_FONT * z}px`;
    this.container.parentElement!.append(input);
    this.input = input;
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
    const radius = ((n.data("size") as number) ?? SIZE) / 2 * this.cy.zoom();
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

  /** Lets go of the line in hand, if any. */
  private drop(): void {
    if (!this.source) return;
    this.source.removeClass("source");
    this.source = null;
    this.how = undefined;
    this.cy.remove("#aim, #aim-edge");
  }

  /**
   * A faint node where the new task will be, a line to its parent if it has one, and a
   * caret under it for the name. Enter makes it real; Escape or an empty name drops it.
   */
  private prompt(at: Position, from?: NodeSingular, how?: How): void {
    this.input?.blur();
    const draft = this.cy.add({
      group: "nodes",
      data: { id: "draft" },
      position: { ...at },
      classes: "draft",
    });
    if (from) this.cy.add({ group: "edges", data: { id: "draft-edge", source: from.id(), target: "draft", color: from.data("color") }, classes: "draft" });

    const input = document.createElement("input");
    input.className = "prompt";
    input.placeholder = "new task";
    // Exactly where the name will be drawn: off the node's right rim, on its centre line, at
    // the name's own size. The canvas sits under the top line, so its offset is added.
    const r = draft.renderedPosition();
    const z = this.cy.zoom();
    input.style.left = `${this.container.offsetLeft + r.x + ((from ? sizeFor(1) : SIZE) / 2 + NAME_MARGIN) * z}px`;
    input.style.top = `${this.container.offsetTop + r.y}px`;
    input.style.fontSize = `${NAME_FONT * z}px`;
    this.container.parentElement!.append(input);
    this.input = input;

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
    requestAnimationFrame(() => input.focus());
  }
}

/** Room a node needs around it. */
const ROOM = { x: 64, y: 64 };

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
  const size = (n.data("size") as number) ?? SIZE;
  play(n, { style: { width: size * 1.2, height: size * 1.2 }, duration: 110, easing: "ease-out" })
    .then(() => play(n, { style: { width: size, height: size }, duration: 180, easing: "ease-in-out" }))
    .then(() => n.removeStyle("width height"));
}
