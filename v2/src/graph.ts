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
import { inkOn } from "./settings";
import { GAP, ringFor, wheel, type Slice } from "./wheel";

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
const widthOf = (text: string): number => {
  pen ??= document.createElement("canvas").getContext("2d")!;
  pen.font = `${LABEL}px ${FONT}`;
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

/** A task's colour (its session's), and a word shown on hover (the context, e.g. "392k"). */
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
  const box = {
    shape: "round-rectangle",
    "corner-radius": 2,
    // A white box with a thin rim: still to do. Done fills it in.
    "background-color": css("--card"),
    "border-width": 1,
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
        // The name, already broken into lines that fit the box.
        label: "data(label)",
        color: "data(ink)",
        "font-family": FONT,
        "font-size": LABEL,
        "line-height": LINE / LABEL,
        "text-valign": "center",
        "text-halign": "center",
        "text-wrap": "wrap",
        "text-max-width": "1000px",
        "border-color": "data(color)",
        "transition-property": "width, height, opacity, text-opacity",
        "transition-duration": FADE,
      },
    },
    { selector: "node.task.hover", style: { "border-width": 2, "z-index": 10 } },
    { selector: "node.task.done", style: { "background-color": "data(color)" } },
    { selector: "node.task.editing", style: { "text-opacity": 0 } },
    { selector: "node.task.folded", style: { width: DOT, height: DOT, "text-opacity": 0, "border-width": 1 } },
    { selector: "node.task.fresh", style: { opacity: 0.45, "text-opacity": 0 } },
    { selector: "node.draft", style: { ...box, width: DRAFT.w, height: DRAFT.h, "border-style": "dashed", label: "", opacity: 0.6 } },
    {
      selector: "edge",
      style: {
        width: 1.5,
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
    { selector: "node.task.source", style: { "underlay-color": css("--on-bg") || css("--ink"), "underlay-opacity": 0.18, "underlay-padding": 5, "underlay-shape": "round-rectangle" } },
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
    this.cy.on("mouseover", "node.task", (e) => {
      e.target.addClass("hover");
      this.note(e.target as NodeSingular);
    });
    this.cy.on("mouseout", "node.task", (e) => {
      e.target.removeClass("hover");
      this.note(null);
    });
    this.cy.on("viewport tapstart", () => this.note(null));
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
        const ink = t.done ? inkOn(r.color) : css("--ink");
        n.data({ ...boxFor(t.text), note: r.note ?? "", key: key(t.text), color: r.color, ink });
        n.toggleClass("done", t.done);
      }
      this.cy.nodes(".task").filter((n) => !ids.has(n.id())).remove();
      this.cy.edges(":not(.draft)").remove();
      for (const [source, target] of edges) {
        const parent = doc.tasks.find((t) => t.id === source);
        this.cy.add({ group: "edges", data: { id: `${source}>${target}`, source, target, color: parent ? ring(parent).color : css("--node") || NO_SESSION } });
      }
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

  /** If a node landed on another, it glides to the nearest free spot. */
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
    input.style.fontSize = `${LABEL * z}px`;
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
    if (from) this.cy.add({ group: "edges", data: { id: "draft-edge", source: from.id(), target: "draft", color: from.data("color") }, classes: "draft" });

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
