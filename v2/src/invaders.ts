/**
 * The invaders agents are told apart by: twelve figures on an 11 × 8 grid, each given as its
 * left half (the middle column included) and mirrored, with the rows that differ in its second frame.
 */
const FIGURES: [string[], Record<number, string>][] = [
  [[".#....", "..#...", "..####", ".#####", "##..##", "######", ".#.#..", "#..#.."], { 0: "..#...", 7: ".#..#." }],
  [["....##", "...###", "..####", ".##.##", ".#####", "...#.#", "..#.#.", ".#.#.."], { 6: "...#..", 7: "..#.#." }],
  [["...###", ".#####", "######", "#..###", "######", "..##.#", ".#..#.", "#....."], { 6: "..#..#", 7: ".#...." }],
  [[".#....", ".##...", "..####", ".#####", ".#.###", "######", "#.#..#", "#.#..."], { 6: ".##..#", 7: ".#.#.." }],
  [[".....#", "...###", "..####", ".####.", ".#####", "######", ".#.#.#", "#..#.."], { 7: ".#..#." }],
  [["...###", "..####", ".#####", ".##.##", ".#####", ".#.#.#", ".#.#.#", "#.#.#."], { 6: "#.#.#.", 7: ".#.#.#" }],
  [["#.#...", ".#....", ".#.###", ".#####", "..#.##", "..####", ".#.#..", "#.#..."], { 0: ".#....", 7: ".#.#.." }],
  [["..#...", ".#####", ".#####", ".#..##", ".#####", ".###.#", "..##..", ".##..."], { 0: ".#....", 7: "..##.." }],
  [["......", "#...#.", "##.###", "######", "###.##", "#.####", "#..#.#", "......"], { 1: "....#.", 2: "...###", 5: "######", 6: "##.#.#", 7: "#....." }],
  [["...#..", "....##", "#..###", ".##.##", "..####", ".#####", "#..#..", "..#..."], { 2: "...###", 3: "###.##", 6: ".#.#..", 7: "#...#." }],
  [["..#...", "...###", "..####", "..#.##", "..####", "..##..", "..####", ".##..."], { 5: "..####", 7: "..##.." }],
  [[".....#", "#...##", ".#.###", "..####", "###.##", "..####", ".#.#.#", "#....#"], { 1: "....##", 2: "##.###", 6: "..##.#", 7: ".#...#" }],
];
/** The colours they come in: mid tones that read on a dark page and on a light one. */
const COLOURS = ["#7f77dd", "#1d9e75", "#d85a30", "#d4537e", "#378add", "#639922", "#ba7517", "#e24b4a", "#2aa7b8", "#b565d9", "#8f8c84", "#d9a400"];

/**
 * Bedrock's own figure, a block with the mark's five dots:
 * standing on four feet with two long ears (and a second frame of it, walking), and folded into
 * a plain square sat on the ground. Not mirrored, so its rows are given whole, on a 10 × 12
 * grid; its cells are the invaders' size.
 */
const BODY = ["#########.", "#########.", "#########.", "#########.", "#########.", "#####.#.#.", "######.##.", "#####.#.#."];
const BLOCK_FRAMES: [string, string[]][] = [
  ["a", ["#.#.......", "#.#.......", ...BODY, "##########", "#..#..#..#"]],
  ["b", [".#.#......", "#.#.......", ...BODY, "##########", ".#..#..#.."]],
  ["f", ["..........", "..........", "..........", ...BODY, "#########."]],
];
export const isBlock = (icon: string): boolean => icon.startsWith("blk");

/** The whole cast, each figure once: Bedrock's block, and the twelve invaders. */
export const SHAPES = ["blk", ...FIGURES.map((_, i) => `inv:${i}`)];
/** How many colours a figure comes in. */
export const TINTS = COLOURS.length;
/** A figure's name with its colour, by the colour's number. */
export const tinted = (name: string, n: number): string => `${name}:${tint(n)}`;
/** The colour of that number. */
export const tint = (n: number): string => COLOURS[n % COLOURS.length];
/** Whether an icon is a figure that stands on its node (an invader or the block), not an emoji. */
export const isInvader = (icon: string): boolean => icon.startsWith("inv:") || isBlock(icon);
/** How wide a figure stands, in the graph's own units: its cells are 3 across. */
export const standWidth = (icon: string): number => (isBlock(icon) ? 30 : 33);

const NS = "http://www.w3.org/2000/svg";
/** One frame as a single path: a square per filled cell. */
const frame = (rows: string[], cls: string, whole = false): SVGElement => {
  let d = "";
  let faint = "";
  rows.forEach((half, y) => {
    const row = whole ? half : half + [...half.slice(0, 5)].reverse().join("");
    for (let x = 0; x < row.length; x++) {
      if (row[x] === "#") d += `M${x} ${y}h1v1h-1z`;
      else if (row[x] === "o") faint += `M${x} ${y}h1v1h-1z`;
    }
  });
  const p = document.createElementNS(NS, "path");
  p.setAttribute("d", d);
  if (!faint) {
    p.setAttribute("class", cls);
    return p;
  }
  // With cells drawn fainter (an eye): the frame is the two together.
  const eye = document.createElementNS(NS, "path");
  eye.setAttribute("d", faint);
  eye.setAttribute("opacity", "0.55");
  const g = document.createElementNS(NS, "g");
  g.setAttribute("class", cls);
  g.append(p, eye);
  return g;
};

/**
 * An invader asleep, still: its legs tucked away and its body sunk two rows onto the node, its
 * eyes shut (the highest holes in its body, drawn as faint lids). Rows are given whole.
 */
const asleep = (half: string[]): string[] => {
  const g = half.map((r) => [...(r + [...r.slice(0, 5)].reverse().join(""))]);
  const [H, W] = [g.length, g[0].length];
  // The empty cells the outside reaches; any other empty cell is a hole in the body.
  const open = new Set<number>();
  const todo: number[] = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (y === 0 || y === H - 1 || x === 0 || x === W - 1) todo.push(y * W + x);
  while (todo.length) {
    const at = todo.pop()!;
    const [y, x] = [Math.floor(at / W), at % W];
    if (open.has(at) || g[y][x] !== ".") continue;
    open.add(at);
    if (y > 0) todo.push(at - W);
    if (y < H - 1) todo.push(at + W);
    if (x > 0) todo.push(at - 1);
    if (x < W - 1) todo.push(at + 1);
  }
  const holes: [number, number][] = [];
  for (let y = 0; y < H - 2; y++) for (let x = 0; x < W; x++) if (g[y][x] === "." && !open.has(y * W + x)) holes.push([y, x]);
  const top = Math.min(...holes.map(([y]) => y));
  for (const [y, x] of holes) if (y <= top + 1) g[y][x] = "o";
  const blank = ".".repeat(W);
  return [blank, blank, ...g.slice(0, H - 2).map((r) => r.join(""))];
};

/** The figure an icon names ("inv:3:#1d9e75"), every frame drawn (an invader's two steps and its sleep); the page shows one at a time. */
export function invader(icon: string): SVGElement {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("shape-rendering", "crispEdges");
  if (isBlock(icon)) {
    svg.setAttribute("viewBox", "0 0 10 12");
    svg.setAttribute("class", "blk");
    svg.setAttribute("fill", icon.slice(icon.indexOf(":") + 1));
    svg.append(...BLOCK_FRAMES.map(([cls, rows]) => frame(rows, cls, true)));
    return svg;
  }
  const [, i, colour] = icon.split(":");
  const [a, changes] = FIGURES[Number(i) % FIGURES.length];
  svg.setAttribute("viewBox", "0 0 11 8");
  svg.setAttribute("fill", colour || "currentColor");
  svg.append(frame(a, "a"), frame(a.map((r, y) => changes[y] ?? r), "b"), frame(asleep(a), "s", true));
  return svg;
}
