// The sticky: under the window's title bar, a strip of tabs, one per open sticky; then the
// card: the one checklist, each task a row with a grey line under it, and a foot with `task`
// and the folder. One tile in the window's bottom right corner puts the window away. (For
// now the sticky only ever shows as its graph: the list is not reached.) Rows are dragged to reorder them. Each row's square box is drawn
// like a graph node folded small, so in the morph the box simply becomes the node.
import { mountPicker } from "./picker";
import type { How } from "./graph";
import type { Doc, Point, Task } from "./model";
import type { Tab } from "./store";
import { LOGO } from "./bubble";

type Actions = {
  toggle(id: string): void;
  add(text: string): void;
  rename(id: string, text: string): void;
  reorder(ids: string[]): void;
  child(parent: string, text: string, how?: How): void;
  menu(id: string): void;
  retitle(title: string): void;
  flip(): void;
};

type Mode = "sticky" | "graph";

/** A row's height, and the mesh's square. */
export const ROW = 28;
/** As tall as the window gets as a list (then the list scrolls); the graph's window is a square this size. */
export const SIDE = 494;

type Edit = { commit(value: string): void; cancel(): void };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  return e;
}

/** What the screen behind + is called, on its tab and in the top bar (for now). */
const NEW_WINDOW = "New window";

export class Sticky {
  readonly card: HTMLElement;
  private body: HTMLElement;
  private list: HTMLUListElement;
  private strip: HTMLElement;
  private title: HTMLElement;
  private flip: HTMLButtonElement;
  /** The New window screen, while it is up, and the tabs as last drawn (drawn again when it goes). */
  private picker: { remove(): void } | null = null;
  private tabs: [Tab[], string | undefined] = [[], undefined];
  readonly folder: HTMLButtonElement;

  constructor(
    private root: HTMLElement,
    private on: Actions,
  ) {
    this.card = el("div", "card");
    // The window's top bar, the same in both views: macOS's own lights at its left (the red one
    // puts the whole window away), the front sticky's name in the middle; the window is dragged by it.
    const header = el("div", "header");
    this.title = el("span", "title");
    header.append(this.title);
    // The switch: one tile, a finished task's colour, in the window's bottom right corner. It
    // goes between the two states there are for now: the graph, and put away (the floating tile).
    this.flip = el("button", "flip");
    this.flip.addEventListener("click", () => this.on.flip());
    this.setMode("sticky");
    // Under the top bar, every open sticky as a tab.
    this.strip = el("div", "tabs");
    // The folder its new Claude sessions start in, as Terminal shows it: click to choose another.
    // It sits under the list, next to `task`.
    this.folder = el("button", "folder");
    this.setFolder(null);
    this.body = el("div", "body");
    this.list = el("ul", "");
    const add = el("button", "add");
    add.innerHTML = PLUS_ICON;
    add.append("task");
    add.addEventListener("click", () => this.draft());
    const foot = el("div", "foot");
    foot.append(add, this.folder);
    this.body.append(this.list);
    this.card.append(this.body, foot);
    // The graph's ground: a mesh a row to the square, its lines across where the rows' lines are.
    const mesh = el("div", "mesh");
    mesh.append(el("div", "h"), el("div", "v"));
    root.append(header, this.strip, this.card, mesh, this.flip);
  }

  setFolder(dir: string | null): void {
    const name = el("span", "name");
    name.textContent = dir ? dir.split("/").filter(Boolean).pop() || "/" : "folder";
    this.folder.classList.toggle("unset", !dir);
    this.folder.title = dir || "Choose the folder its Claude sessions start in";
    this.folder.replaceChildren(folderIcon(), name);
  }

  /** The switch only puts the window away for now (no list): Bedrock's mark, what it folds into. */
  setMode(_mode: Mode): void {
    this.flip.title = "Put away";
    this.flip.innerHTML = LOGO;
  }

  /** The open stickies as tabs, this one's selected; a click shows another, × closes one, + makes a new one. */
  setTabs(list: Tab[], me: string | undefined): void {
    this.tabs = [list, me];
    // A tab being renamed is left alone; the strip is drawn again when the name field closes.
    if (this.strip.querySelector("input")) return;
    const picking = !!this.picker;
    this.title.textContent = picking ? NEW_WINDOW : (list.find((t) => t.ws === me)?.title ?? list[0]?.title ?? "");
    const tabs = list.map((t) => {
      const tab = el("div", t.ws === me && !picking ? "tab on" : "tab");
      const name = el("span", "name");
      name.textContent = t.title;
      const close = el("button", "close");
      close.textContent = "×";
      close.title = "Close";
      close.addEventListener("click", (e) => {
        e.stopPropagation();
        window.v2?.close?.(t.ws);
      });
      tab.title = t.title;
      tab.append(name, close);
      tab.addEventListener("click", () => {
        if (tab.querySelector("input")) return;
        this.pick(false);
        if (t.ws !== me) window.v2?.show?.(t.ws);
      });
      // Its name is changed on the tab itself: a double click, or Rename in its right-click menu
      // (which also sets the project's folder, and closes it).
      name.addEventListener("dblclick", () => this.retab(tab, name, t));
      tab.addEventListener("contextmenu", async (e) => {
        e.preventDefault();
        if ((await window.v2?.tabMenu?.(t.ws)) === "rename") this.retab(tab, name, t);
      });
      return tab;
    });
    // The New window screen has a tab of its own while it is up, the one in front.
    if (picking) {
      const tab = el("div", "tab on");
      const close = el("button", "close");
      close.textContent = "×";
      close.title = "Close";
      close.addEventListener("click", () => this.pick(false));
      tab.append(Object.assign(el("span", "name"), { textContent: NEW_WINDOW }), close);
      tabs.push(tab);
    }
    const fresh = el("button", "newtab");
    fresh.textContent = "+";
    fresh.title = "Open a project, or start a new one";
    fresh.addEventListener("click", () => this.pick(true));
    this.strip.replaceChildren(...tabs, fresh);
  }

  /** A tab's name in a field: Return or a click elsewhere keeps it, Esc leaves it as it was. */
  private retab(tab: HTMLElement, name: HTMLElement, t: Tab): void {
    if (tab.querySelector("input")) return;
    const input = el("input", "rename");
    input.type = "text";
    input.spellcheck = false;
    input.value = t.title;
    input.style.width = `${Math.max(name.offsetWidth, 60)}px`;
    name.replaceWith(input);
    input.focus();
    input.select();
    let over = false;
    const end = (keep: boolean): void => {
      if (over) return;
      over = true;
      const title = input.value.replace(/\s+/g, " ").trim();
      input.remove();
      if (keep && title && title !== t.title) void window.v2?.rename?.(t.ws, title);
      this.setTabs(...this.tabs);
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") end(true);
      else if (e.key === "Escape") end(false);
    });
    input.addEventListener("blur", () => end(true));
  }

  /** The New window screen put up over the sticky, or taken down. */
  pick(up: boolean): void {
    if (up === !!this.picker) return;
    if (up) this.picker = mountPicker(this.root, () => this.pick(false));
    else {
      this.picker!.remove();
      this.picker = null;
    }
    this.setTabs(...this.tabs);
  }

  /** `joined`: pairs of task ids with a line between them (used to find a task's children). */
  render(doc: Doc, joined: [string, string][] = [], ring?: (t: Task) => string): void {
    if (ring) this.ring = ring;
    this.list.replaceChildren(...doc.tasks.map((t) => this.row(t)));
    // A name that wraps takes whole rows, so every grey line stands on the mesh's 28px.
    for (const li of this.list.querySelectorAll<HTMLElement>("li")) li.style.minHeight = `${Math.ceil(li.offsetHeight / ROW) * ROW}px`;
    const pairs = new Set(joined.flatMap(([a, b]) => [`${a}>${b}`, `${b}>${a}`]));
    this.joins = (li) => {
      const prev = li.previousElementSibling as HTMLElement | null;
      return !!prev?.dataset.id && pairs.has(`${prev.dataset.id}>${li.dataset.id}`);
    };
  }

  /** New ring colours on the rows as they stand — an edit in progress is left alone. */
  recolor(doc: Doc): void {
    for (const t of doc.tasks) this.list.querySelector<HTMLElement>(`li[data-id="${t.id}"] .dot`)?.style.setProperty("--ring", this.ring(t));
  }

  private joins: (li: HTMLElement) => boolean = () => false;
  private ring: (t: Task) => string = () => "";

  /** Where each row's box sits, relative to `base` (the graph) — the start (or end) of the morph. */
  centers(base: DOMRect = this.root.getBoundingClientRect()): Map<string, Point> {
    const out = new Map<string, Point>();
    for (const li of this.body.querySelectorAll<HTMLElement>("li[data-id]")) {
      const r = li.querySelector(".dot")!.getBoundingClientRect();
      out.set(li.dataset.id!, { x: r.left + r.width / 2 - base.left, y: r.top + r.height / 2 - base.top });
    }
    return out;
  }

  private row(t: Task): HTMLLIElement {
    const li = row(t.done);
    li.dataset.id = t.id;
    const dot = li.querySelector<HTMLElement>(".dot")!;
    dot.style.setProperty("--ring", this.ring(t));
    const text = li.querySelector<HTMLElement>(".text")!;
    text.textContent = t.text;
    const more = li.querySelector<HTMLElement>(".more")!;
    more.title = "a task under this one";
    more.addEventListener("click", () => this.draftUnder(li, t.id));
    this.draggable(li, text);
    dot.addEventListener("click", () => this.on.toggle(t.id));
    li.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.on.menu(t.id);
    });
    text.addEventListener("click", () => {
      if (text.isContentEditable) return;
      this.edit(text, {
        commit: (value) => this.on.rename(t.id, value),
        cancel: () => (text.textContent = t.text),
      });
    });
    return li;
  }

  /** From the menu: the row's name, ready to type over. */
  rename(id: string): void {
    this.list.querySelector<HTMLElement>(`li[data-id="${id}"] .text`)?.click();
  }

  /** From the menu: a new row under this task, on its session or a fork of it. */
  under(id: string, how: How): void {
    const li = this.list.querySelector<HTMLElement>(`li[data-id="${id}"]`);
    if (li) this.draftUnder(li, id, how);
  }

  /** A new row right under a task (after any children it already has), linked to it. */
  private draftUnder(parent: HTMLElement, id: string, how?: How): void {
    let after = parent;
    while (after.nextElementSibling && this.joins(after.nextElementSibling as HTMLElement)) after = after.nextElementSibling as HTMLElement;
    const li = row(false);
    li.classList.add("draft");
    after.after(li);
    this.edit(li.querySelector<HTMLElement>(".text")!, {
      commit: (value) => {
        li.remove();
        if (value) this.on.child(id, value, how);
      },
      cancel: () => li.remove(),
    });
  }

  /** A new empty row; Enter submits it, Escape or an empty line drops it. */
  draft(): void {
    const li = row(false);
    li.classList.add("draft");
    this.list.append(li);
    this.edit(li.querySelector<HTMLElement>(".text")!, {
      commit: (value) => {
        li.remove();
        if (value) this.on.add(value);
      },
      cancel: () => li.remove(),
    });
  }

  /**
   * Press a row and move: it lifts and follows the pointer while the others make room; let
   * go and the new order is kept. A press that does not travel is still a click.
   */
  private draggable(li: HTMLLIElement, text: HTMLElement): void {
    li.addEventListener("pointerdown", (down) => {
      if (down.button !== 0 || text.isContentEditable) return;
      let dragging = false;
      let grab = 0;
      const follow = (y: number) => {
        li.style.transform = "";
        li.style.transform = `translateY(${y - grab - li.getBoundingClientRect().top}px)`;
      };
      const move = (e: PointerEvent) => {
        if (!dragging) {
          if (Math.abs(e.clientY - down.clientY) < 4) return;
          dragging = true;
          grab = down.clientY - li.getBoundingClientRect().top;
          li.setPointerCapture(e.pointerId);
          li.classList.add("dragging");
          this.list.classList.add("sorting");
        }
        const rows = [...this.list.querySelectorAll<HTMLLIElement>("li[data-id]")].filter((r) => r !== li);
        const before = rows.find((r) => {
          const b = r.getBoundingClientRect();
          return e.clientY < b.top + b.height / 2;
        });
        if (before) {
          if (li.nextElementSibling !== before) this.list.insertBefore(li, before);
        } else if (rows.length && li.previousElementSibling !== rows[rows.length - 1]) {
          rows[rows.length - 1].after(li);
        }
        follow(e.clientY);
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        if (!dragging) return;
        li.classList.remove("dragging");
        this.list.classList.remove("sorting");
        li.style.transform = "";
        // The release is not a click on whatever is under it.
        const swallow = (c: MouseEvent) => c.stopPropagation();
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, true), 0);
        this.on.reorder([...this.list.querySelectorAll<HTMLLIElement>("li[data-id]")].map((r) => r.dataset.id!));
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    });
  }

  private edit(el: HTMLElement, how: Edit): void {
    let cancelled = false;
    el.contentEditable = "plaintext-only";
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        el.blur();
      } else if (e.key === "Escape") {
        cancelled = true;
        el.blur();
      }
    };
    el.addEventListener("keydown", onKey);
    el.addEventListener(
      "blur",
      () => {
        el.removeEventListener("keydown", onKey);
        el.contentEditable = "false";
        if (cancelled) how.cancel();
        else how.commit((el.textContent ?? "").trim());
      },
      { once: true },
    );
  }
}

function row(done: boolean): HTMLLIElement {
  const li = el("li", done ? "done" : "");
  // The name and its + share one line of flow, so the + always follows the last word.
  const line = el("span", "line");
  const more = el("button", "more");
  more.textContent = "+";
  line.append(el("span", "text"), more);
  li.append(el("span", "dot"), line);
  return li;
}

function folderIcon(): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 13");
  svg.innerHTML =
    '<path d="M1 2.2C1 1.5 1.5 1 2.2 1h3.6c.4 0 .7.2.9.5l.7 1h6.4c.7 0 1.2.5 1.2 1.2v7.1c0 .7-.5 1.2-1.2 1.2H2.2C1.5 12 1 11.5 1 10.8z" fill="#7cc4f0"/>' +
    '<path d="M1 4.2c0-.6.5-1 1-1h12c.6 0 1 .4 1 1v6.6c0 .7-.5 1.2-1.2 1.2H2.2C1.5 12 1 11.5 1 10.8z" fill="#a5d8f7"/>';
  return svg;
}

const PLUS_ICON = `<svg viewBox="0 0 12 12" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M6 1.5v9M1.5 6h9"/></svg>`;
