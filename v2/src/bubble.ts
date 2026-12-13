import { DEFAULTS, paint } from "./settings";
import type { Film } from "./store";

// Put away, the whole window is this tile: Bedrock's mark (build/icon.svg) in the colour of a
// finished task (Settings' node colour), floating
// over everything. A click unfolds the window out of it and opens the graph; a drag moves it,
// and the window then unfolds where it was left.
export const LOGO =
  `<svg viewBox="100 100 824 824" aria-hidden="true">` +
  `<rect x="100" y="100" width="824" height="824" rx="185" fill="currentColor"/>` +
  `<g transform="translate(413 413) scale(0.5)"><path d="M298 298L472 442L726 372M472 442L298 610M472 442L683 646L458 726" style="stroke:var(--mark,#fff)" stroke-width="26" fill="none"/>` +
  `<g style="fill:var(--mark,#fff)"><circle cx="298" cy="298" r="48"/><circle cx="472" cy="442" r="90"/><circle cx="726" cy="372" r="48"/>` +
  `<circle cx="298" cy="610" r="48"/><circle cx="683" cy="646" r="90"/><circle cx="458" cy="726" r="48"/></g></g></svg>`;

export async function bubblePage(root: HTMLElement): Promise<void> {
  document.documentElement.classList.add("bubble");
  paint({ ...DEFAULTS, ...(await window.v2?.settings?.()) });
  window.v2?.onSettings?.(paint);
  const tile = document.createElement("button");
  tile.className = "tile";
  tile.title = "Bedrock";
  tile.innerHTML = LOGO;
  // Pressed, the main process carries the tile with the real cursor (measuring here, in a
  // window that is itself moving, made it run off); let go, it docks or opens.
  tile.addEventListener("pointerdown", (down) => {
    if (down.button !== 0) return;
    tile.setPointerCapture(down.pointerId);
    window.v2?.bubbleGrab?.();
    const end = () => {
      tile.removeEventListener("pointerup", end);
      tile.removeEventListener("lostpointercapture", end);
      tile.removeEventListener("pointermove", check);
      window.v2?.bubbleLetGo?.();
    };
    // A release the window never heard of still ends it.
    const check = (e: PointerEvent) => !(e.buttons & 1) && end();
    tile.addEventListener("pointerup", end);
    tile.addEventListener("lostpointercapture", end);
    tile.addEventListener("pointermove", check);
  });
  root.append(tile);
}

/**
 * The film: over everything while the window folds or unfolds. The page's picture, clipped
 * from one rectangle to another (the window's, the tile's), with a soft shadow round what
 * shows, and the switch flying between the tile and its corner, changing face on the way.
 */
/** The corner radius macOS gives the real window. */
const CORNER = 16;

export async function filmPage(root: HTMLElement): Promise<void> {
  document.documentElement.classList.add("bubble");
  paint({ ...DEFAULTS, ...(await window.v2?.settings?.()) });
  window.v2?.onSettings?.(paint);
  const frame = document.createElement("div");
  frame.className = "film";
  const shade = document.createElement("div");
  shade.className = "shade";
  const clip = document.createElement("div");
  clip.className = "clip";
  const img = document.createElement("img");
  clip.append(img);
  const chip = document.createElement("div");
  chip.className = "chip";
  const faceA = document.createElement("span");
  const faceB = document.createElement("span");
  chip.append(faceA, faceB);
  frame.append(shade, clip);
  root.append(frame, chip);
  const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  // The last film's animations hold their end until the next one starts (the film is out of sight by then).
  let last: Animation[] = [];
  /** A picture up and painted. */
  const show = async (src: string) => {
    await new Promise<void>((r) => {
      img.onload = () => r();
      img.src = src;
      if (img.complete) r();
    });
    await img.decode().catch(() => {});
    await frames();
  };
  window.v2?.onPlay?.(async (f: Film) => {
    for (const a of last) a.cancel();
    const { win } = f;
    const place = (e: HTMLElement, r: Film["win"]) =>
      Object.assign(e.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` });
    // A rectangle as a clip on the picture, its corners round as the real window's (macOS's own)
    // or the tile's; in between, from one to the other.
    const inset = (r: Film["win"]) =>
      `inset(${r.y - win.y}px ${win.x + win.width - r.x - r.width}px ${win.y + win.height - r.y - r.height}px ${r.x - win.x}px round ${r.width <= 60 ? Math.round(r.width * 0.22) : CORNER}px)`;
    // The shadow: a box the window's size, scaled onto the rectangle.
    const fit = (r: Film["win"]) => `translate(${r.x - win.x}px, ${r.y - win.y}px) scale(${r.width / win.width}, ${r.height / win.height})`;
    // The switch drawn at the larger of its two sizes and scaled down, so it is never blown up blurred.
    const size = Math.max(f.chipA.width, f.chipB.width);
    const at = (r: Film["win"]) => `translate(${r.x - f.chipA.x}px, ${r.y - f.chipA.y}px) scale(${r.width / size})`;
    place(clip, win);
    place(shade, win);
    place(chip, { ...f.chipA, width: size, height: size });
    clip.style.clipPath = inset(f.a);
    shade.style.transform = fit(f.a);
    chip.style.transform = at(f.chipA);
    faceA.innerHTML = f.faceA ?? LOGO;
    faceB.innerHTML = f.faceB ?? LOGO;
    faceA.style.opacity = "1";
    faceB.style.opacity = "0";
    await show(f.img);
    // Folding, the first picture still has the switch in it: the page hides it under the film
    // and the second picture, without it, takes over before anything moves.
    const swap = await window.v2?.filmReady?.();
    if (swap) await show(swap);
    const how: KeyframeAnimationOptions = { duration: f.ms, easing: "cubic-bezier(0.65, 0, 0.35, 1)", fill: "forwards" };
    const runs = [
      clip.animate([{ clipPath: inset(f.a) }, { clipPath: inset(f.b) }], how),
      shade.animate([{ transform: fit(f.a) }, { transform: fit(f.b) }], how),
      chip.animate([{ transform: at(f.chipA) }, { transform: at(f.chipB) }], how),
    ];
    if (faceA.innerHTML !== faceB.innerHTML) {
      runs.push(faceA.animate([{ opacity: 1 }, { opacity: 0 }], how), faceB.animate([{ opacity: 0 }, { opacity: 1 }], how));
    }
    await Promise.all(runs.map((a) => a.finished));
    last = runs;
    await window.v2?.filmEnd?.();
  });
}
