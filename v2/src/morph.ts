// Sticky ⇄ graph, as one motion. Before anything moves, it works out where every node
// will end up and where the window will be; then a single animation — same length and
// easing as the window's — carries each dot in a straight line across the screen from its
// checkbox to its place in the graph, while the window opens round it. Back is the same,
// into the card, while the window closes. Behind the graph is a mesh of grey lines, a row of
// the list to a square: through the morph the lines that part the list's rows stay exactly
// where they are on screen and run on across the window, and the lines that cross them fade
// in. Once open, the mesh is the graph's ground: it moves and zooms with the boxes.
import type { Core, LayoutOptions, NodeCollection, NodeSingular } from "cytoscape";
import { spot, type Graph, type Ring } from "./graph";
import { ROW, type Sticky } from "./sticky";
import { edges, type Doc, type Layout, type Links, type Point, type Task } from "./model";

/** Must match the window's own animation in electron/main.cjs. */
export const DURATION = 460;
const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);

export type Bounds = { x: number; y: number; width: number; height: number };
type View = { zoom: number; pan: Point };

/**
 * Where this page's top-left corner is on screen. The page is one view in a window that holds
 * the whole stack, so the window's position (window.screenX) isn't it: the main process says.
 */
export const at: Point = { x: window.screenX, y: window.screenY };
window.v2?.onOrigin?.((p) => {
  Object.assign(at, p);
  hold();
});

let lines: { h: HTMLElement; v: HTMLElement } | null = null;
let ground: Core | null = null;
/** Where the list's lines stand in the page: a line down at x, a line across at y. */
let base: Point = { x: 0, y: 0 };
/** Through a morph: where on screen the page's corner was when the mesh was ruled; the window moves round it. */
let pin: Point | null = null;
/** Once open: the same lines, in the graph's own space. */
let origin0: Point = { x: 0, y: 0 };

const draw = (x: number, y: number, size: number): void => {
  if (!lines) return;
  lines.h.style.backgroundSize = `100% ${size}px`;
  lines.h.style.backgroundPositionY = `${Math.round(y)}px`;
  lines.v.style.backgroundSize = `${size}px 100%`;
  lines.v.style.backgroundPositionX = `${Math.round(x)}px`;
};
const hold = (): void => {
  if (pin) return draw(pin.x - at.x + base.x, pin.y - at.y + base.y, ROW);
  if (!ground) return;
  const z = ground.zoom();
  const p = ground.pan();
  draw(p.x + z * origin0.x, p.y + z * origin0.y, ROW * z);
};

/** Rules the mesh from the list as it stands, with the page's corner at `corner` on screen, and holds it there. */
function rule(root: HTMLElement, sticky: Sticky, cy: Core, corner: Point): void {
  let box = root.querySelector<HTMLElement>(".mesh");
  if (!box) {
    box = document.createElement("div");
    box.className = "mesh";
    lines = { h: document.createElement("div"), v: document.createElement("div") };
    lines.h.className = "h";
    lines.v.className = "v";
    box.append(lines.h, lines.v);
    root.append(box);
    ground = cy;
    cy.on("viewport", hold);
  }
  // A row's line is the last pixel of its 28.
  base = { x: 0, y: sticky.top(box.getBoundingClientRect()) + ROW - 1 };
  pin = { ...corner };
  hold();
}

/** The morph is over: the mesh, where it stands, is the graph's ground from here. */
function settle(cy: Core): void {
  if (!pin) return;
  const z = cy.zoom();
  const p = cy.pan();
  origin0 = { x: (pin.x - at.x + base.x - p.x) / z, y: (pin.y - at.y + base.y - p.y) / z };
  pin = null;
  hold();
}

/** Where the graph area's top-left corner is on screen right now (it sits under the top line). */
const origin = (cy: Core): Point => {
  const r = cy.container()!.getBoundingClientRect();
  return { x: at.x + r.left, y: at.y + r.top };
};
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

/**
 * Each frame: where on the SCREEN every node should be, turned into the model position
 * that puts it there given where the window is right now — so the window's own movement
 * never shows up in the nodes' path.
 */
function fly(cy: Core, from: Map<string, Point>, to: Map<string, Point>, v0: View, v1: View, midway?: () => void) {
  const nodes = cy.nodes(".task").filter((n) => from.has(n.id()) && to.has(n.id())) as NodeCollection;
  const start = performance.now();
  let fired = false;
  return new Promise<void>((resolve) => {
    const frame = () => {
      const t = Math.min(1, (performance.now() - start) / DURATION);
      const k = ease(t);
      const zoom = lerp(v0.zoom, v1.zoom, k);
      const pan = { x: lerp(v0.pan.x, v1.pan.x, k), y: lerp(v0.pan.y, v1.pan.y, k) };
      const w = origin(cy);
      cy.batch(() => {
        cy.viewport({ zoom, pan });
        nodes.forEach((n) => {
          const a = from.get(n.id())!;
          const b = to.get(n.id())!;
          const sx = lerp(a.x, b.x, k);
          const sy = lerp(a.y, b.y, k);
          (n as NodeSingular).position({ x: (sx - w.x - pan.x) / zoom, y: (sy - w.y - pan.y) / zoom });
        });
      });
      if (midway && !fired && t >= 0.6) {
        fired = true;
        midway();
      }
      if (t < 1) requestAnimationFrame(frame);
      else resolve();
    };
    requestAnimationFrame(frame);
  });
}

/** Room kept round the graph: its outermost boxes reach this far past their centres. */
const PAD = 96;

/** The view that frames these points in an area this size, never past 1:1. */
function framing(points: Point[], width: number, height: number): View {
  const pad = PAD;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x1 = Math.min(...xs), x2 = Math.max(...xs), y1 = Math.min(...ys), y2 = Math.max(...ys);
  const zoom = Math.min(1, (width - pad * 2) / Math.max(x2 - x1, 1), (height - pad * 2) / Math.max(y2 - y1, 1));
  return { zoom, pan: { x: width / 2 - zoom * ((x1 + x2) / 2), y: height / 2 - zoom * ((y1 + y2) / 2) } };
}

export async function toGraph(
  root: HTMLElement,
  sticky: Sticky,
  graph: Graph,
  doc: Doc,
  layout: Layout,
  links: Links,
  ring: (t: Task) => Ring,
  plan: (width: number, height: number) => Promise<Bounds>,
  grow: () => Promise<unknown>,
) {
  const { cy } = graph;
  const starts = sticky.centers(cy.container()!.getBoundingClientRect());
  cy.resize();
  cy.viewport({ zoom: 1, pan: { x: 0, y: 0 } });
  graph.fold(true);
  graph.sync(doc, edges(doc.tasks, links), (t) => starts.get(t.id), ring);
  const tasks = cy.nodes(".task") as NodeCollection;

  const targets = spread(tasks, await destinations(cy, tasks, layout));
  tasks.forEach((n) => {
    const s = starts.get(n.id());
    if (s) n.position({ ...s });
  });
  // The window is packed round the graph: its size comes from how much room the nodes take.
  const pts = [...targets.values()];
  const top = cy.container()!.getBoundingClientRect().top;
  const span = (vs: number[]) => Math.max(...vs) - Math.min(...vs);
  const view = await plan(
    Math.max(360, Math.round(span(pts.map((p) => p.x)) + PAD * 2)),
    Math.max(300, Math.round(span(pts.map((p) => p.y)) + PAD * 2 + top)),
  );
  const v1 = framing(pts, view.width, view.height - top);
  const here = origin(cy);
  const from = new Map<string, Point>();
  tasks.forEach((n) => {
    const p = n.position();
    from.set(n.id(), { x: here.x + p.x, y: here.y + p.y });
  });
  const to = new Map<string, Point>();
  targets.forEach((p, id) =>
    to.set(id, { x: view.x + v1.pan.x + v1.zoom * p.x, y: view.y + top + v1.pan.y + v1.zoom * p.y }),
  );

  // The swap: the checkboxes are now nodes, the card's words and paper fade, and all of it moves at once.
  rule(root, sticky, cy, at);
  cy.edges().style("opacity", 0);
  root.classList.add("graph");
  sticky.card.classList.add("bare", "nodots");
  graph.fold(false);
  cy.edges().animate({ style: { opacity: 1 } }, { duration: DURATION });
  await Promise.all([fly(cy, from, to, { zoom: 1, pan: { x: 0, y: 0 } }, v1), grow().then(() => cy.resize())]);
  cy.batch(() => {
    cy.viewport(v1);
    targets.forEach((p, id) => cy.getElementById(id).position({ ...p }));
  });
  sticky.card.classList.add("gone");
  settle(cy);
}

export async function toSticky(root: HTMLElement, sticky: Sticky, graph: Graph, home: Point, shrink: () => Promise<unknown>) {
  const { cy } = graph;
  // Measured from the window's corner, the rows sit the same once the window is home again.
  const dots = sticky.centers(root.getBoundingClientRect());
  const to = new Map<string, Point>();
  dots.forEach((p, id) => to.set(id, { x: home.x + p.x, y: home.y + p.y }));
  const here = origin(cy);
  const from = new Map<string, Point>();
  cy.nodes(".task").forEach((n) => {
    const r = (n as NodeSingular).renderedPosition();
    from.set(n.id(), { x: here.x + r.x, y: here.y + r.y });
  });
  const v0 = { zoom: cy.zoom(), pan: { ...cy.pan() } };

  // The mesh again ruled from the rows as they are now, where the card is going.
  rule(root, sticky, cy, home);
  root.classList.add("closing");
  graph.fold(true);
  cy.edges().animate({ style: { opacity: 0 } }, { duration: 200 });
  // Past halfway the card's paper and words come back under the arriving dots.
  const showCard = () => {
    sticky.card.classList.remove("gone");
    sticky.card.classList.remove("bare");
  };
  await Promise.all([fly(cy, from, to, v0, { zoom: 1, pan: { x: 0, y: 0 } }, showCard), shrink()]);
  sticky.card.classList.remove("nodots");
  root.classList.remove("graph", "closing");
  pin = null;
}

/** Where every node goes, in model space: its saved spot, a free spot by its neighbours, or — the first time — a fresh layout. */
async function destinations(cy: Core, tasks: NodeCollection, layout: Layout): Promise<Map<string, Point>> {
  const known = tasks.filter((n) => !!layout[n.data("key")]) as NodeCollection;
  if (known.empty()) return firstLayout(cy, tasks);
  const out = new Map<string, Point>();
  const taken: Point[] = [];
  known.forEach((n) => {
    const p = { ...layout[n.data("key")] };
    out.set(n.id(), p);
    taken.push(p);
  });
  const fresh = tasks.not(known) as NodeCollection;
  if (fresh.empty()) return out;
  // A new task starts just off its parent (a node already placed that it is joined to), on
  // the side away from the parent's other neighbours; one with no placed kin, by the rest.
  fresh.forEach((n) => {
    const kin = (n.neighborhood("node.task") as unknown as NodeCollection).filter((k) => out.has(k.id()));
    let near: Point;
    if (kin.nonempty()) {
      const parent = kin.first();
      const p = out.get(parent.id())!;
      const others = (parent.neighborhood("node.task") as unknown as NodeCollection).filter((k) => k.id() !== n.id() && out.has(k.id()));
      let angle = Math.PI / 2;
      if (others.nonempty()) {
        const c = others.reduce((s, k) => ({ x: s.x + out.get(k.id())!.x, y: s.y + out.get(k.id())!.y }), { x: 0, y: 0 });
        angle = Math.atan2(p.y - c.y / others.length, p.x - c.x / others.length);
      }
      near = { x: p.x + 90 * Math.cos(angle), y: p.y + 90 * Math.sin(angle) };
    } else {
      const xs = taken.map((q) => q.x), ys = taken.map((q) => q.y);
      near = { x: xs.reduce((a, b) => a + b, 0) / xs.length, y: ys.reduce((a, b) => a + b, 0) / ys.length };
    }
    const q = spot(near, taken);
    out.set(n.id(), q);
    taken.push(q);
  });
  // Then a short simulation from those places, out of sight, so the neighbours make room.
  tasks.forEach((n) => {
    n.position({ ...out.get(n.id())! });
  });
  await run(cy, { animate: false, maxSimulationTime: 900 });
  tasks.forEach((n) => {
    out.set(n.id(), { ...n.position() });
  });
  return out;
}

/** The first time only: cola works out the shape out of sight; the window is then sized to it. */
async function firstLayout(cy: Core, tasks: NodeCollection): Promise<Map<string, Point>> {
  const n = tasks.length;
  const r = 40 + 12 * n;
  tasks.forEach((node, i) => {
    const a = (i / n) * Math.PI * 2 - Math.PI / 2;
    node.position({ x: r * Math.cos(a), y: r * Math.sin(a) });
  });
  await run(cy, { animate: false, maxSimulationTime: 1600 });
  const out = new Map<string, Point>();
  tasks.forEach((node) => {
    out.set(node.id(), { ...node.position() });
  });
  return out;
}

/** If boxes overlap at their places (saved when they were smaller, say), they are pushed apart just enough, the short way. */
function spread(tasks: NodeCollection, at: Map<string, Point>): Map<string, Point> {
  const nodes = tasks.toArray().map((n) => ({ p: { ...at.get(n.id())! }, w: n.data("w") as number, h: n.data("h") as number, id: n.id() }));
  for (let pass = 0; pass < 80; pass++) {
    let moved = false;
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j];
        const dx = b.p.x - a.p.x, dy = b.p.y - a.p.y;
        const ox = (a.w + b.w) / 2 + 12 - Math.abs(dx);
        const oy = (a.h + b.h) / 2 + 12 - Math.abs(dy);
        if (ox <= 0 || oy <= 0) continue;
        if (ox < oy) {
          const push = (ox / 2) * (dx < 0 ? -1 : 1);
          a.p.x -= push; b.p.x += push;
        } else {
          const push = (oy / 2) * (dy < 0 ? -1 : 1);
          a.p.y -= push; b.p.y += push;
        }
        moved = true;
      }
    }
    if (!moved) break;
  }
  return new Map(nodes.map((n) => [n.id, n.p]));
}

const COLA = {
  name: "cola",
  randomize: false,
  fit: false,
  edgeLength: 150,
  nodeSpacing: 10,
  avoidOverlap: true,
  nodeDimensionsIncludeLabels: false,
  handleDisconnected: false,
  // More passes than cola's defaults, so crossings get worked out rather than frozen in.
  unconstrIter: 40,
  userConstIter: 20,
  allConstIter: 40,
};

async function run(cy: Core, options: Record<string, unknown>) {
  const layout = cy.layout({ ...COLA, ...options } as unknown as LayoutOptions);
  const stopped = layout.promiseOn("layoutstop");
  layout.run();
  await stopped;
}
