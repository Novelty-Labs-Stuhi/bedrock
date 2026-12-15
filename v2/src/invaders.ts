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
const COLOURS = ["#7f77dd", "#1d9e75", "#d85a30", "#d4537e", "#378add", "#639922", "#ba7517", "#e24b4a"];

export const INVADERS = FIGURES.map((_, i) => `inv:${i}`);
/** An invader's name with its colour, picked by a number of its session's. */
export const tinted = (name: string, n: number): string => `${name}:${COLOURS[n % COLOURS.length]}`;
export const isInvader = (icon: string): boolean => icon.startsWith("inv:");

const NS = "http://www.w3.org/2000/svg";
/** One frame as a single path: a square per filled cell. */
const frame = (rows: string[], cls: string): SVGElement => {
  let d = "";
  rows.forEach((half, y) => {
    const row = half + [...half.slice(0, 5)].reverse().join("");
    for (let x = 0; x < row.length; x++) if (row[x] === "#") d += `M${x} ${y}h1v1h-1z`;
  });
  const p = document.createElementNS(NS, "path");
  p.setAttribute("d", d);
  p.setAttribute("class", cls);
  return p;
};

/** The figure an icon names ("inv:3:#1d9e75"), both frames drawn; the page shows one at a time. */
export function invader(icon: string): SVGElement {
  const [, i, colour] = icon.split(":");
  const [a, changes] = FIGURES[Number(i) % FIGURES.length];
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 11 8");
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.setAttribute("fill", colour || "currentColor");
  svg.append(frame(a, "a"), frame(a.map((r, y) => changes[y] ?? r), "b"));
  return svg;
}
