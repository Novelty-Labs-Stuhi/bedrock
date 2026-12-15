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
/** The block in each colour there is: with one figure for every agent, the colour tells them apart. */
export const BLOCKS = COLOURS.map((c) => `blk:${c}`);
export const isBlock = (icon: string): boolean => icon.startsWith("blk");

/** The whole cast: the twelve invaders, and the block among them four times over, so it turns up the most. */
export const INVADERS = FIGURES.flatMap((_, i) => (i % 3 ? [`inv:${i}`] : [`blk~${i}`, `inv:${i}`]));
/** An invader's name with its colour, picked by a number of its session's. */
export const tinted = (name: string, n: number): string => `${name}:${COLOURS[n % COLOURS.length]}`;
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

/** The figure an icon names ("inv:3:#1d9e75"), both frames drawn; the page shows one at a time. */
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
  svg.append(frame(a, "a"), frame(a.map((r, y) => changes[y] ?? r), "b"));
  return svg;
}
