// The wheel: a node's right-click menu, as a thin ring of icons round it, in the node's own
// colour and sized to it: a small node gets a thinner ring and smaller icons. Hovering a slice
// names it; a click on a slice picks it, a click anywhere else (or Esc) folds it away.
import type { Point } from "./model";

/** `off`: shown, but not to be had now (a fork of a task with no session). */
export type Slice = { id: string; label: string; icon: string; off?: boolean };

/** How far off the node's rim the ring starts, and how thick it is round a node of this radius. */
export const GAP = 4;
export const ringFor = (node: number): number => Math.max(18, Math.min(32, node * 1.2));

const NS = "http://www.w3.org/2000/svg";
const svg = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};

const polar = (c: Point, r: number, a: number): string => `${(c.x + r * Math.cos(a)).toFixed(2)} ${(c.y + r * Math.sin(a)).toFixed(2)}`;

/** Opens the wheel over `host`, round a node of radius `node` and this colour at `at`; resolves to the slice picked, or null. */
export function wheel(host: HTMLElement, at: Point, node: number, color: string, slices: Slice[]): Promise<string | null> {
  return new Promise((resolve) => {
    const w = host.clientWidth;
    const h = host.clientHeight;
    const r0 = node + GAP;
    const r1 = r0 + ringFor(node);
    const root = svg("svg", { class: "wheel", viewBox: `0 0 ${w} ${h}`, width: w, height: h });
    root.style.left = `${host.offsetLeft}px`;
    root.style.top = `${host.offsetTop}px`;

    // Unseen, over the whole graph: it takes the click that folds the wheel away.
    root.append(svg("rect", { class: "scrim", width: w, height: h }));

    const ring = svg("g", { class: "ring" });
    ring.style.setProperty("--slice", color);
    ring.style.transformOrigin = `${at.x}px ${at.y}px`;
    const step = (Math.PI * 2) / slices.length;
    // The first slice sits centred on top; the rest follow clockwise.
    const start = -Math.PI / 2 - step / 2;
    const mid = (r0 + r1) / 2;
    // An icon as big as its slice has room for, across and along.
    const size = Math.max(7, Math.min(16, (r1 - r0) * 0.5, mid * step * 0.58));
    let done = false;
    const close = (pick: string | null): void => {
      if (done) return;
      done = true;
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onResize);
      root.classList.remove("open");
      setTimeout(() => root.remove(), 150);
      resolve(pick);
    };
    slices.forEach((s, i) => {
      const a0 = start + i * step;
      const a1 = a0 + step;
      const big = step > Math.PI ? 1 : 0;
      const g = svg("g", { class: s.off ? "slice off" : "slice" });
      g.append(
        svg("path", {
          d: `M${polar(at, r0, a0)}L${polar(at, r1, a0)}A${r1} ${r1} 0 ${big} 1 ${polar(at, r1, a1)}L${polar(at, r0, a1)}A${r0} ${r0} 0 ${big} 0 ${polar(at, r0, a0)}Z`,
        }),
      );
      const a = a0 + step / 2;
      const c = { x: at.x + mid * Math.cos(a), y: at.y + mid * Math.sin(a) };
      const icon = svg("svg", { x: c.x - size / 2, y: c.y - size / 2, width: size, height: size, viewBox: "0 0 16 16" });
      icon.innerHTML = s.icon;
      const name = svg("title");
      name.textContent = s.label;
      g.append(icon, name);
      g.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!s.off) close(s.id);
      });
      ring.append(g);
    });
    root.append(ring);

    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close(null);
    };
    const onResize = (): void => close(null);
    root.addEventListener("click", () => close(null));
    root.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      close(null);
    });
    // Nothing under the wheel scrolls or zooms while it is open.
    root.addEventListener("wheel", (e) => e.preventDefault(), { passive: false });
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onResize);

    host.parentElement!.append(root);
    requestAnimationFrame(() => root.classList.add("open"));
  });
}

const stroke = (d: string): string => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`;

export const ICONS = {
  task: stroke("M8 3v10M3 8h10"),
  fork:
    stroke("M4.5 5.6v1.2c0 1 .8 1.8 1.8 1.8h3.4c1 0 1.8-.8 1.8-1.8V5.6M8 8.6v1.8") +
    `<g fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="4.5" cy="4" r="1.6"/><circle cx="11.5" cy="4" r="1.6"/><circle cx="8" cy="12" r="1.6"/></g>`,
  plug: stroke("M6 2v3M10 2v3M4.5 5h7v2.5a3.5 3.5 0 0 1-7 0zM8 11v3"),
  fresh: stroke("M13 8a5 5 0 1 1-1.5-3.5M13 2.5v2.4h-2.4"),
  done: stroke("M3.5 8.5l3 3 6-7"),
  undone: `<circle cx="8" cy="8" r="5" fill="none" stroke="currentColor" stroke-width="1.5"/>`,
  rename: stroke("M3 13l.6-2.8 7-7 2.2 2.2-7 7zM9.4 4.4l2.2 2.2"),
  delete: stroke("M3.5 4.5h9M6.5 4.5V3h3v1.5M4.8 4.5l.5 8.5h5.4l.5-8.5M7 7v3.5M9 7v3.5"),
};
