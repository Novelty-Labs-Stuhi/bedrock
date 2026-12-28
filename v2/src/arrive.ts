// How a task an agent adds comes onto the graph: out of the task it follows, as a dot, towards
// open space, growing into its box on the way. It is a small live simulation: every node is on
// a spring to its own place and boxes push each other apart, so the neighbours give way just
// enough and what was arranged by hand stays arranged. Several may arrive at once.
import type { Core, NodeSingular } from "cytoscape";
import type { Point } from "./model";

type Body = { n: NodeSingular; home: Point; v: Point; w: number; h: number };

/** The spring to a node's place, and how much of the swing is damped (1: none left). */
const PULL = 55;
const DAMP = 2 * 0.72 * Math.sqrt(PULL);
/** Boxes nearer than ROOM push apart, this hard. */
const PUSH = 620;
const ROOM = 22;
const STEP = 1 / 120;
/** How long a newcomer is a dot, and how far the view keeps it from the window's edge. */
const DOT_MS = 170;
const EDGE = 44;

/** Above a box its agent stands, so one over another keeps this much more. */
const HEAD = 12;

const gapOf = (a: Body, p: Point, b: Body, q: Point) => ({ x: Math.abs(p.x - q.x) - (a.w + b.w) / 2, y: Math.abs(p.y - q.y) - (a.h + b.h) / 2 - HEAD });

/** How far a point is from the line between two others. */
const offLine = (p: Point, a: Point, b: Point): number => {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const k = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - a.x - dx * k, p.y - a.y - dy * k);
};

/** Where the name beside a node is, and about how big; none: it has no name there. */
export function tagOf(n: NodeSingular, p: Point, left = n.hasClass("left")): (Point & { w: number; h: number }) | null {
  const lines = ((n.data("tag") as string | undefined) || "").split("\n");
  if (!lines[0]) return null;
  const w = Math.max(...lines.map((l) => l.length)) * 6.8;
  return { x: p.x + (left ? -1 : 1) * ((n.data("w") as number) / 2 + 8 + w / 2), y: p.y, w, h: lines.length * 15.6 };
}

const around = (all: Body[]) =>
  all.reduce(
    (o, b) => ({ x1: Math.min(o.x1, b.home.x - b.w / 2), x2: Math.max(o.x2, b.home.x + b.w / 2), y1: Math.min(o.y1, b.home.y - b.h / 2), y2: Math.max(o.y2, b.home.y + b.h / 2) }),
    { x1: Infinity, x2: -Infinity, y1: Infinity, y2: -Infinity },
  );

export class Arrivals {
  private bodies = new Map<string, Body>();
  /** The gap two nodes that were both there already keep: never more than they had. */
  private kept = new Map<string, number>();
  private newcomers = new Set<string>();
  private following = true;
  /** The zoom the first newcomer found. */
  private scale = 0;
  private frame = 0;
  private last = 0;
  private owed = 0;

  constructor(
    private cy: Core,
    private rested: () => void,
  ) {
    // Taken hold of, the view is the user's: it stops following.
    cy.on("tapstart scrollzoom pinchzoom dragpan", () => (this.following = false));
    // Nothing is drawn out of sight, so nothing would move: straight to how it ends.
    document.addEventListener("visibilitychange", () => document.hidden && this.finish());
  }

  /** Brings a node just added in, from the one it follows; answers with the place it is headed for. */
  add(id: string, by?: string): Point {
    const n = this.cy.getElementById(id) as NodeSingular;
    this.join();
    const me = this.bodies.get(id)!;
    const parent = by ? this.bodies.get(by) : undefined;
    me.home = this.place(id, me, parent);
    if (parent) {
      const p = parent.n.position();
      const [dx, dy] = [me.home.x - p.x, me.home.y - p.y];
      const d = Math.hypot(dx, dy) || 1;
      // From the edge of the parent's box, which gives a little the other way.
      const out = Math.min(parent.w / 2 / (Math.abs(dx / d) || 1e-6), parent.h / 2 / (Math.abs(dy / d) || 1e-6));
      n.position({ x: p.x + (dx / d) * out, y: p.y + (dy / d) * out });
      parent.v.x -= (dx / d) * 45;
      parent.v.y -= (dy / d) * 45;
    } else n.position({ ...me.home });
    n.addClass("folded");
    setTimeout(() => n.removeClass("folded"), DOT_MS);
    if (!this.newcomers.size) this.following = true;
    this.newcomers.add(id);
    if (document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches) this.finish();
    else if (!this.frame) {
      this.last = performance.now();
      this.owed = 0;
      this.frame = requestAnimationFrame(this.tick);
    }
    const end = this.frame ? me.home : n.position();
    return { x: Math.round(end.x), y: Math.round(end.y) };
  }

  /** Straight to where everything comes to rest. */
  finish(): void {
    if (!this.newcomers.size) return;
    for (let i = 0; i < 1200 && !this.step(); i++);
    for (let i = 0; i < 200 && this.follow(); i++);
    this.end();
  }

  private end(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.bodies.clear();
    this.kept.clear();
    this.newcomers.clear();
    this.scale = 0;
    this.rested();
  }

  /** Every node on the graph now has a body: one already in the simulation keeps its own. */
  private join(): void {
    const fresh: string[] = [];
    this.cy.nodes(".task, .artifact").forEach((n) => {
      if (this.bodies.has(n.id())) return;
      this.bodies.set(n.id(), { n: n as NodeSingular, home: { ...n.position() }, v: { x: 0, y: 0 }, w: n.data("w"), h: n.data("h") });
      fresh.push(n.id());
    });
    // The first newcomer finds the rest standing: whatever stood close together may go on doing so.
    if (fresh.length < 2) return;
    const all = [...this.bodies];
    for (let i = 0; i < all.length; i++)
      for (let j = i + 1; j < all.length; j++) {
        const [a, b] = [all[i][1], all[j][1]];
        const g = gapOf(a, a.home, b, b.home);
        const gap = Math.max(g.x, g.y);
        if (gap < ROOM) this.kept.set(`${all[i][0]}|${all[j][0]}`, gap);
      }
  }

  /** The clearest place near the parent (or the middle of the view): off other boxes, off the lines, away from its other follow-ups. */
  private place(id: string, me: Body, parent?: Body): Point {
    for (const k of [...this.kept.keys()]) if (k.split("|").includes(id)) this.kept.delete(k);
    const others = [...this.bodies.values()].filter((b) => b !== me);
    const names = others.flatMap((b) => tagOf(b.n, b.home) ?? []);
    const lines = this.cy
      .edges()
      .toArray()
      .filter((e) => e.source().id() !== id && e.target().id() !== id)
      .flatMap((e) => {
        const [a, b] = [this.bodies.get(e.source().id()), this.bodies.get(e.target().id())];
        return a && b ? [[a, b] as const] : [];
      });
    const e = this.cy.extent();
    const from = parent?.home ?? { x: (e.x1 + e.x2) / 2, y: (e.y1 + e.y2) / 2 };
    let best = from;
    let least = Infinity;
    for (let ring = parent ? 0 : -1; ring < 7; ring++) {
      for (let i = 0; i < (ring < 0 ? 1 : 24); i++) {
        const a = (i / 24) * Math.PI * 2 + Math.PI / 2;
        // Boxes are wide and low: a place to the side is further off than one above or below.
        const r = ring < 0 ? 0 : 1 + ring * 0.35;
        const p = { x: from.x + Math.cos(a) * r * (parent ? (parent.w + me.w) / 2 + 34 : 130), y: from.y + Math.sin(a) * r * (parent ? 84 : 70) };
        let cost = Math.max(0, ring) * 26;
        for (const b of others) {
          const g = gapOf(me, p, b, b.home);
          const gap = Math.max(g.x, g.y);
          if (gap < ROOM) cost += gap < 0 ? 90 - gap * 3 : (ROOM - gap) * 1.6;
          // Its own line should not run through somebody else's box.
          if (parent && b !== parent && offLine(b.home, from, p) < b.h / 2 + 4) cost += 70;
        }
        // Nor on a name, nor its own name on somebody.
        const own = tagOf(me.n, p, false);
        const on = (a: Point & { w: number; h: number }, b: Point & { w: number; h: number }): boolean => Math.abs(a.x - b.x) < (a.w + b.w) / 2 + 6 && Math.abs(a.y - b.y) < (a.h + b.h) / 2 + 6;
        for (const t of names) if (on(t, { ...p, w: me.w, h: me.h }) || (own && on(t, own))) cost += 80;
        if (own) for (const b of others) if (on(own, { ...b.home, w: b.w, h: b.h })) cost += 80;
        for (const [s, t] of lines) {
          const off = offLine(p, s.home, t.home);
          if (off < me.h) cost += 60 - off;
        }
        if (cost < least) [least, best] = [cost, p];
      }
      // Nothing further out can be better than a clear place this near.
      if (least <= Math.max(0, ring + 1) * 26) break;
    }
    return best;
  }

  private tick = (now: number): void => {
    this.owed += Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    let still = false;
    this.cy.batch(() => {
      for (; this.owed >= STEP; this.owed -= STEP) still = this.step();
    });
    const moved = this.follow();
    if (still && !moved) return this.end();
    this.frame = requestAnimationFrame(this.tick);
  };

  /** One step of the simulation; true once everything is at rest. */
  private step(): boolean {
    for (const [id, b] of this.bodies) if (b.n.removed()) this.bodies.delete(id);
    const all = [...this.bodies];
    const at = all.map(([, b]) => ({ ...b.n.position() }));
    const f = all.map(([, b], i) => ({ x: (b.home.x - at[i].x) * PULL - b.v.x * DAMP, y: (b.home.y - at[i].y) * PULL - b.v.y * DAMP }));
    for (let i = 0; i < all.length; i++)
      for (let j = i + 1; j < all.length; j++) {
        const [a, b] = [all[i][1], all[j][1]];
        const g = gapOf(a, at[i], b, at[j]);
        if (g.x >= ROOM || g.y >= ROOM) continue;
        const room = this.kept.get(`${all[i][0]}|${all[j][0]}`) ?? ROOM;
        const near = room - Math.max(g.x, g.y);
        if (near <= 0) continue;
        // Apart the short way; a newcomer still leaving its parent is let out of it.
        const along = g.x > g.y ? "x" : "y";
        const push = Math.min(near, 30) * PUSH * (at[i][along] < at[j][along] ? -1 : 1) * 0.5;
        f[i][along] += push;
        f[j][along] -= push;
      }
    let still = true;
    all.forEach(([, b], i) => {
      // In the user's hand: it goes where it is put, and stays there.
      if (b.n.grabbed()) {
        b.home = at[i];
        b.v = { x: 0, y: 0 };
        return;
      }
      b.v.x += f[i].x * STEP;
      b.v.y += f[i].y * STEP;
      if (Math.hypot(b.v.x, b.v.y) > 1.5 || Math.hypot(f[i].x, f[i].y) > 40) still = false;
      if (Math.abs(b.v.x) + Math.abs(b.v.y) > 0.01) b.n.position({ x: at[i].x + b.v.x * STEP, y: at[i].y + b.v.y * STEP });
    });
    return still;
  }

  /** The view eased until the newcomers are in it, further out only if they do not fit; true while it still moves. */
  private follow(): boolean {
    const [w, h] = [this.cy.width(), this.cy.height()];
    let come = [...this.newcomers].flatMap((id) => this.bodies.get(id) ?? []);
    if (!this.following || !come.length || w < EDGE * 3 || h < EDGE * 3) return false;
    const z = this.cy.zoom();
    this.scale ||= z;
    let box = around(come);
    // Too far apart to see together without going far out: the last to come are the ones shown.
    const fits = () => Math.min((w - EDGE * 2) / (box.x2 - box.x1), (h - EDGE * 2) / (box.y2 - box.y1));
    while (come.length > 1 && fits() < this.scale * 0.75) box = around((come = come.slice(1)));
    const fit = Math.max(this.cy.minZoom(), Math.min(z, fits()));
    const pan = this.cy.pan();
    const mid = { x: (w / 2 - pan.x) / z, y: (h / 2 - pan.y) / z };
    const zoom = z + (fit - z) * 0.1;
    const to = { x: w / 2 - mid.x * zoom, y: h / 2 - mid.y * zoom };
    const off = (lo: number, hi: number, size: number): number => (lo < EDGE ? EDGE - lo : hi > size - EDGE ? size - EDGE - hi : 0);
    const dx = off(box.x1 * zoom + to.x, box.x2 * zoom + to.x, w);
    const dy = off(box.y1 * zoom + to.y, box.y2 * zoom + to.y, h);
    if (Math.hypot(dx, dy) < 0.6 && z - fit < 0.002) return false;
    this.cy.viewport({ zoom, pan: { x: to.x + dx * 0.1, y: to.y + dy * 0.1 } });
    return true;
  }
}
