// The sticky: a card with the one checklist and its `+ task` button; rows are dragged to
// reorder them. Each
// row's round box is drawn like a graph node at its smallest, so in the morph the box
// simply becomes the node.
import type { Doc, Point, Task } from "./model";

type Actions = {
  toggle(id: string): void;
  add(text: string): void;
  rename(id: string, text: string): void;
  reorder(ids: string[]): void;
  child(parent: string, text: string): void;
  menu(id: string): void;
};

type Edit = { commit(value: string): void; cancel(): void };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  return e;
}

export class Sticky {
  readonly card: HTMLElement;
  private body: HTMLElement;
  private list: HTMLUListElement;
  private heading: HTMLElement;
  readonly flip: HTMLButtonElement;

  constructor(
    private root: HTMLElement,
    private on: Actions,
  ) {
    this.card = el("div", "card");
    // The window's top line, the same in both views: traffic lights, the title (read only),
    // and one switch whose word says where it goes.
    const header = el("div", "header");
    this.heading = el("span", "title");
    this.heading.dataset.placeholder = "untitled";
    this.flip = el("button", "flip");
    this.flip.textContent = "graph";
    header.append(this.heading, this.flip);
    this.body = el("div", "body");
    this.list = el("ul", "");
    const add = el("button", "add");
    add.textContent = "+ task";
    add.addEventListener("click", () => this.draft());
    this.body.append(this.list, add);
    this.card.append(this.body);
    root.append(header, this.card);
  }

  setTitle(title: string): void {
    this.heading.textContent = title;
  }

  /** `joined`: pairs of task ids with a line between them (used to find a task's children). */
  render(doc: Doc, joined: [string, string][] = [], ring?: (t: Task) => string): void {
    if (ring) this.ring = ring;
    this.list.replaceChildren(...doc.tasks.map((t) => this.row(t)));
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

  /** A new row right under a task (after any children it already has), linked to it. */
  private draftUnder(parent: HTMLElement, id: string): void {
    let after = parent;
    while (after.nextElementSibling && this.joins(after.nextElementSibling as HTMLElement)) after = after.nextElementSibling as HTMLElement;
    const li = row(false);
    li.classList.add("draft");
    after.after(li);
    this.edit(li.querySelector<HTMLElement>(".text")!, {
      commit: (value) => {
        li.remove();
        if (value) this.on.child(id, value);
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
