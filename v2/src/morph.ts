// Sticky ⇄ graph, as one motion. Before anything moves, it works out where every node
// will end up and where the window will be; then a single animation — same length and
// easing as the window's — carries each dot in a straight line across the screen from its
// checkbox to its place in the graph, while the window opens round it. Back is the same,
// into the card, while the window closes. The graph's window is a square as tall as the
// list is allowed to grow, opened sideways from the card with its top where the card's is —
// so through the way out the mesh of grey lines behind it, a row of the list to a square,
// never moves: its lines across are the lines that part the list's rows, and the ones down
// fade in. Once the graph is open the mesh is its ground, and moves and zooms with the
// boxes; on the way back it just fades.
import type { Core, LayoutOptions, NodeCollection, NodeSingular } from "cytoscape";
import { spot, type Graph, type Ring } from "./graph";
import { ROW, SIDE, type Sticky } from "./sticky";
import { edges, key, type Doc, type Layout, type Links, type Point, type Task } from "./model";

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
window.v2?.onOrigin?.((p) => Object.assign(at, p));

/** The mesh once the graph is open: its square and one of its crossings, in the graph's own space. */
let ground: { cy: Core; h: HTMLElement; v: HTMLElement; unit: number; o: Point } | null = null;
const lay = (): void => {
  if (!ground) return;
  const { cy, h, v, unit, o } = ground;
  const z = cy.zoom();
  const p = cy.pan();
  h.style.backgroundSize = `100% ${unit * z}px`;
  h.style.backgroundPosition = `0 ${p.y + z * o.y}px`;
  // A dot sits in the middle of its tile (a whole dot, never one cut by the tile's edge), so
  // with dots on the tiles start half a square earlier to keep the dots on the crossings.
  const t = unit * z;
  const shift = `${t / 2}px * var(--dots, 0)`;
  v.style.backgroundSize = `${t}px ${t}px`;
  // Dots are part of the graph: they grow and shrink with it, like the boxes.
  v.style.setProperty("--z", String(z));
  v.style.backgroundPosition = `calc(${p.x + z * o.x}px - ${shift}) calc(${p.y + z * o.y}px - ${shift})`;
};
let listening = false;
const lines = (root: HTMLElement) => ({ h: root.querySelector<HTMLElement>(".mesh .h")!, v: root.querySelector<HTMLElement>(".mesh .v")! });

/** The mesh back on the list's lines, fixed to the window (as the stylesheet draws it). */
function pinMesh(root: HTMLElement): void {
  ground = null;
  const { h, v } = lines(root);
  for (const e of [h, v]) e.style.backgroundSize = e.style.backgroundPosition = "";
  v.style.removeProperty("--z");
}

/** The mesh, exactly where it stands, handed to the graph: from here it pans and zooms with the boxes. */
function freeMesh(root: HTMLElement, cy: Core): void {
  const z = cy.zoom();
  const p = cy.pan();
  ground = { cy, ...lines(root), unit: ROW / z, o: { x: (ROW - 1 - p.x) / z, y: (ROW - 1 - p.y) / z } };
  if (!listening) cy.on("viewport", lay);
  listening = true;
  lay();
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

/**
 * The view the graph opens in: always 1:1, so a name reads the same however many tasks there
 * are, with the graph's middle in the middle of the area. A graph bigger than the window
 * runs off its edges, to be panned to.
 */
function framing(points: Point[], width: number, height: number): View {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const mid = (vs: number[]) => (vs.length ? (Math.min(...vs) + Math.max(...vs)) / 2 : 0);
  return { zoom: 1, pan: { x: Math.round(width / 2 - mid(xs)), y: Math.round(height / 2 - mid(ys)) } };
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
  // The window is always the same square, and the graph in it always 1:1.
  const pts = [...targets.values()];
  const top = cy.container()!.getBoundingClientRect().top;
  const view = await plan(SIDE, SIDE);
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
  pinMesh(root);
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
  freeMesh(root, cy);
}

/** The graph at once, open in a window of `view`'s size: out of the tile, before the window opens round it. */
export async function openGraph(
  root: HTMLElement,
  sticky: Sticky,
  graph: Graph,
  doc: Doc,
  layout: Layout,
  links: Links,
  ring: (t: Task) => Ring,
  view: Bounds,
) {
  const { cy } = graph;
  cy.resize();
  cy.viewport({ zoom: 1, pan: { x: 0, y: 0 } });
  // Everything straight to how it ends — no box growing, nothing fading — so the picture the
  // film opens is the window exactly as it will be.
  root.classList.add("still");
  graph.fold(true);
  graph.sync(doc, edges(doc.tasks, links), (t) => layout[key(t.text)], ring);
  const tasks = cy.nodes(".task") as NodeCollection;
  tasks.style("transition-duration", 0);
  graph.fold(false);
  const targets = spread(tasks, await destinations(cy, tasks, layout));
  const top = cy.container()!.getBoundingClientRect().top;
  const v1 = framing([...targets.values()], view.width, view.height - top);
  cy.batch(() => {
    cy.edges().style("opacity", 1);
    cy.viewport(v1);
    targets.forEach((p, id) => cy.getElementById(id).position({ ...p }));
  });
  pinMesh(root);
  root.classList.add("graph");
  sticky.card.classList.add("bare", "nodots", "gone");
  freeMesh(root, cy);
  return () => {
    tasks.removeStyle("transition-duration");
    cy.edges().removeStyle("opacity");
    root.classList.remove("still");
  };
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
  edgeLength: 115,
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
