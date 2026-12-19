// The New window screen, behind the + of the tab strip: a card to start a new sticky, and under
// it every sticky there is, the last worked on first, to search, open or delete. After the
// vault picker of the first Bedrock. A new project is a step of its own: its name, and if wanted
// the folder its Claude sessions start in (else one of its own is made beside its file).

export type Listed = { ws: string; title: string; open: boolean; edited: number };
type Row = { kind: "sticky"; s: Listed } | { kind: "create"; name: string };

function ago(ms: number): string {
  if (!ms) return "";
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** A trash bin: what deletes a sticky. */
const BIN = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.5h11 M6.5 4.5v-2h3v2 M4 4.5l.6 9h6.8l.6-9 M6.6 7v4 M9.4 7v4"/></svg>`;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = ""): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text) e.textContent = text;
  return e;
};

/** Puts the screen up in `root`; `close` is called when it should come down (a pick, Esc, a click beside it). */
export function mountPicker(root: HTMLElement, close: () => void): { remove(): void } {
  const host = el("div", "picker-screen");
  const box = el("div", "picker");
  const card = el("button", "picker-card");
  card.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 2.5h11v11h-11z M8 5.5v5 M5.5 8h5"/></svg>`;
  card.append(el("span", "", "New project"));
  const cards = el("div", "picker-cards");
  cards.append(card);
  const input = el("input", "picker-search");
  input.type = "text";
  input.spellcheck = false;
  input.placeholder = "Search projects";
  const list = el("div", "picker-list");
  const note = el("div", "picker-note");
  box.append(el("div", "picker-title", "Bedrock"), cards, el("div", "picker-label", "Recent projects"), input, list, note);
  host.append(box);
  root.append(host);

  /** The New project step, in the block's place: a name, a folder, Create. Esc or Back returns to the list. */
  const draft = (named = ""): void => {
    const form = el("div", "picker picker-form");
    const name = el("input", "picker-search");
    name.type = "text";
    name.spellcheck = false;
    name.placeholder = "Project name";
    name.value = named;
    const where = el("button", "picker-folder");
    const make = el("button", "picker-go", "Create");
    const back = el("button", "picker-back", "Back");
    const foot = el("div", "picker-foot");
    foot.append(back, make);
    let folder: string | null = null;
    const mark = (): void => {
      where.textContent = folder ?? "Its own, beside its file";
      where.title = folder ?? "";
      where.classList.toggle("unset", !folder);
      make.disabled = !name.value.trim();
    };
    const leave = (): void => {
      form.replaceWith(box);
      input.focus();
    };
    const go = (): void => {
      if (make.disabled) return;
      void window.v2?.create?.(name.value.trim(), folder ?? undefined);
      close();
    };
    where.addEventListener("click", async () => {
      folder = (await window.v2?.chooseFolder?.()) ?? folder;
      mark();
      (name.value.trim() ? make : name).focus();
    });
    name.addEventListener("input", mark);
    form.addEventListener("keydown", (e) => {
      if (e.key === "Escape") leave();
      else if (e.key === "Enter" && e.target === name) go();
      else return;
      e.preventDefault();
    });
    make.addEventListener("click", go);
    back.addEventListener("click", leave);
    form.append(el("div", "picker-title", "New project"), el("div", "picker-label", "Name"), name, el("div", "picker-label", "Folder its chats start in (optional)"), where, foot);
    mark();
    box.replaceWith(form);
    name.focus();
  };

  let all: Listed[] = [];
  let rows: Row[] = [];
  let at = 0;
  /** The sticky whose × was pressed once: pressed again, it is deleted. */
  let doomed: string | null = null;

  const build = (): void => {
    const query = input.value.trim();
    const q = query.toLowerCase();
    const hits = q ? all.filter((s) => s.title.toLowerCase().includes(q)) : all;
    if (q) hits.sort((a, b) => Number(!a.title.toLowerCase().startsWith(q)) - Number(!b.title.toLowerCase().startsWith(q)));
    rows = hits.map((s) => ({ kind: "sticky", s }) as Row);
    if (query && !all.some((s) => s.title.toLowerCase() === q)) rows.push({ kind: "create", name: query });
    at = Math.min(at, Math.max(rows.length - 1, 0));
    list.replaceChildren(
      ...rows.map((row, i) => {
        const r = el("div", i === at ? "picker-row on" : "picker-row");
        r.dataset.i = String(i);
        if (row.kind === "create") {
          const name = el("span", "picker-name", "New project ");
          name.append(el("b", "", row.name));
          r.classList.add("picker-new");
          r.append(name, el("span", "picker-side", "↵"));
          return r;
        }
        const del = el("button", "picker-del");
        if (doomed === row.s.ws) del.textContent = "Delete?";
        else del.innerHTML = BIN;
        del.title = "Move to the Trash";
        del.classList.toggle("sure", doomed === row.s.ws);
        r.append(el("span", "picker-name", row.s.title), el("span", "picker-side", row.s.open ? "open" : ago(row.s.edited)), del);
        return r;
      }),
    );
    if (!rows.length) list.append(el("div", "picker-empty", "No projects yet"));
    list.querySelector(".on")?.scrollIntoView({ block: "nearest" });
  };
  const select = (i: number): void => {
    at = (i + rows.length) % Math.max(rows.length, 1);
    list.querySelectorAll(".picker-row").forEach((e, k) => e.classList.toggle("on", k === at));
    list.querySelector(".on")?.scrollIntoView({ block: "nearest" });
  };
  const load = async (): Promise<void> => {
    all = (await window.v2?.stickies?.()) ?? [];
    build();
  };
  const choose = (i: number): void => {
    const row = rows[i];
    if (!row) return;
    if (row.kind === "create") return draft(row.name);
    void window.v2?.pick?.(row.s.ws);
    close();
  };
  const remove = async (ws: string): Promise<void> => {
    if (doomed !== ws) {
      doomed = ws;
      return build();
    }
    doomed = null;
    await window.v2?.remove?.(ws);
    await load();
  };

  card.addEventListener("click", () => draft(input.value.trim()));
  input.addEventListener("input", () => {
    at = 0;
    doomed = null;
    build();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) select(at + 1);
    else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) select(at - 1);
    else if (e.key === "Enter") choose(at);
    else if (e.key === "Escape") {
      if (doomed) {
        doomed = null;
        build();
      } else if (input.value) {
        input.value = "";
        build();
      } else close();
    } else return;
    e.preventDefault();
  });
  list.addEventListener("mousemove", (e) => {
    const i = (e.target as HTMLElement).closest<HTMLElement>("[data-i]")?.dataset.i;
    if (i !== undefined && Number(i) !== at) select(Number(i));
  });
  list.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    const i = target.closest<HTMLElement>("[data-i]")?.dataset.i;
    if (i === undefined) return;
    const row = rows[Number(i)];
    if (target.closest(".picker-del") && row.kind === "sticky") return void remove(row.s.ws);
    choose(Number(i));
  });
  // A click beside the block goes back to the sticky behind.
  host.addEventListener("mousedown", (e) => e.target === host && close());
  host.addEventListener("mouseup", () => box.isConnected && input.focus());
  void load();
  input.focus();
  return { remove: () => host.remove() };
}
