// Artifacts on the graph: solid shapes among the tasks' boxes, each a result worth keeping, with a
// link, some text, or both. A click opens it. They are made here, or by a chat asked from here;
// there are no fields to fill in: a name or a prompt is written straight onto the graph, beside the
// shape, and the text on the sheet it is read on. They are kept by electron/artifacts.cjs.
import type { NodeSingular } from "cytoscape";
import type { Graph } from "./graph";
import { render } from "./md";
import { key, type Point, type Session, type Task } from "./model";

export type Look = { id: string; shape: string; color: string };
export type Artifact = Look & {
  name: string;
  text: string;
  link: string;
  /** The task it hangs on, by its key. */
  task?: string | null;
  /** What else it is connected to: tasks by their keys, artifacts by their nodes' ids. */
  also?: string[];
  /** What a chat was asked for, and whether it has yet to deliver. */
  prompt?: string;
  pending?: boolean;
  /** Set on one that was a task, with the chat it had. */
  was?: { done: boolean } | null;
  session?: Session | null;
  x?: number;
  y?: number;
};
export type ArtifactBridge = {
  list(): Promise<Artifact[]>;
  onList(fn: (list: Artifact[]) => void): void;
  look(): Promise<Look>;
  put(patch: Partial<Artifact> & { id: string }): Promise<Artifact>;
  remove(id: string): Promise<void>;
  ask(id: string, how: { session?: string; fork?: string; task?: string }): Promise<{ session?: string; error?: string }>;
  link(v: string): Promise<string | null>;
  open(link: string): Promise<string | null | undefined>;
  copy(id: string, what?: "link"): Promise<void>;
  menu(id: string, tasks: { key: string; text: string }[]): Promise<"task" | "fork" | "chat" | "back" | "connect" | "link" | "text" | "copy" | "copy-link" | "ask" | "edit-link" | "rename" | "delete" | null>;
  spaceMenu(): Promise<"task" | "artifact" | null>;
};

/** An artifact's node, told from the tasks' by its id. */
export const nodeId = (id: string): string => `a:${id}`;
const bare = (node: string): string => node.slice(2);

type Page = {
  graph: Graph;
  root: HTMLElement;
  /** Whether the graph is open and still: nothing is put on it in the middle of a morph. */
  ready(): boolean;
  task(id: string): Task | undefined;
  named(key: string): Task | undefined;
  session(key: string): Session | undefined;
  /** The task now has this session, made for the prompt. */
  give(key: string, session: Session): void;
  /** Whether a chat can open at all; it says so itself when not. */
  connected(): Promise<boolean>;
  working(session: string): boolean;
  color(t: Task): string;
  /** Its chat opened. */
  chat(a: Artifact): void;
  /** Made a task again; what is in the way, when it cannot be. */
  back(a: Artifact): string | undefined;
};
/** Something an artifact has a line to. */
type End = { id: string; key: string; text: string; color: string };

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = ""): HTMLElementTagNameMap[K] => Object.assign(document.createElement(tag), { className: cls, textContent: text });
/** A field as tall as what is in it. */
const fit = (t: HTMLTextAreaElement): void => {
  t.style.height = "0";
  t.style.height = `${t.scrollHeight}px`;
};
/** A name in short lines, broken between words; a word longer than a line has one to itself. */
const wrap = (s: string, wide = 14, most = 4): string => {
  const lines: string[] = [];
  for (const w of s.split(/\s+/).filter(Boolean)) {
    const last = lines.length - 1;
    if (last >= 0 && lines[last].length + 1 + w.length <= wide) lines[last] += ` ${w}`;
    else lines.push(short(w, 28));
  }
  return lines.length > most ? `${lines.slice(0, most).join("\n")}…` : lines.join("\n");
};
const short = (s: string, n = 60): string => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
/** What a link is called until somebody names it: its last part, or the site. */
const linkName = (link: string): string => {
  const parts = link.replace(/^https?:\/\/(www\.)?/i, "").replace(/[?#].*$/, "").split("/").filter(Boolean);
  let last = parts[parts.length - 1] ?? link;
  try {
    last = decodeURIComponent(last);
  } catch {
    /* as it is written */
  }
  return short(parts.length > 1 && /^https?:/i.test(link) ? `${parts[0]} ${last}` : last, 60);
};

export class Artifacts {
  private list: Artifact[] = [];
  private bridge = window.v2?.artifacts;
  /** What is being written on the graph now. */
  private writing: { node: string; box: HTMLElement; field: HTMLTextAreaElement; keep(): void; drop(): void; blurKeeps: boolean } | null = null;
  private label: HTMLElement;
  private over: string | null = null;
  private sheet: { id: string; box: HTMLElement; update(a: Artifact): void; close(): void } | null = null;

  constructor(private page: Page) {
    this.label = page.root.appendChild(el("div", "art-name"));
    this.label.hidden = true;
    page.graph.cy.on("render", () => this.follow());
    this.bridge?.onList((list) => {
      this.list = list;
      this.sync();
      const a = this.sheet && list.find((x) => x.id === this.sheet!.id);
      if (a) this.sheet!.update(a);
    });
    void this.bridge?.list().then((list) => {
      this.list = list;
      this.sync();
    });
  }

  private get(id: string): Artifact | undefined {
    return this.list.find((a) => a.id === id);
  }
  /** Changed here and kept; what comes back is how it is now. */
  private async put(patch: Partial<Artifact> & { id: string }): Promise<Artifact | undefined> {
    const now = await this.bridge?.put(patch).catch(() => undefined);
    if (!now) return undefined;
    const i = this.list.findIndex((a) => a.id === now.id);
    if (i < 0) this.list.push(now);
    else this.list[i] = now;
    this.sync();
    return now;
  }

  /** The graph shows exactly these: a new one with no place yet comes in out of its task. */
  sync(): void {
    if (!this.page.ready()) return;
    const { graph } = this.page;
    const { cy } = graph;
    const come: { a: Artifact; by?: string }[] = [];
    cy.batch(() => {
      const there = new Set(this.list.map((a) => nodeId(a.id)));
      cy.nodes(".artifact").filter((n) => !there.has(n.id()) && n.id() !== this.writing?.node).remove();
      for (const a of this.list) {
        if (cy.getElementById(nodeId(a.id)).empty()) {
          graph.shape(a, { x: a.x ?? 0, y: a.y ?? 0 });
          if (a.x == null || a.y == null) come.push({ a, by: this.endsOf(a)[0]?.id });
        } else graph.reshape(a);
        graph.tag(nodeId(a.id), this.title(a, nodeId(a.id) === this.over));
      }
      for (const a of this.list) this.hang(a.id, this.endsOf(a));
    });
    for (const { a, by } of come) this.placed(a, graph.arrive(nodeId(a.id), by));
    graph.sides();
  }

  /** What it is connected to that is on the graph, the task it came from first. */
  private endsOf(a: Artifact): End[] {
    const { graph } = this.page;
    return [...new Set([a.task, ...(a.also ?? [])])].flatMap((k): End[] => {
      const other = k?.startsWith("a:") ? this.get(bare(k)) : undefined;
      const t = k && !other ? this.page.named(k) : undefined;
      const n = graph.cy.getElementById(other ? k! : (t?.id ?? ""));
      if (!k || n.empty()) return [];
      return [{ id: n.id(), key: k, text: t?.text ?? other!.name, color: t ? this.page.color(t) : graph.lineOf(n as NodeSingular) }];
    });
  }

  /** Its lines drawn as they should be now. */
  private hang(id: string, ends: End[]): void {
    const { cy } = this.page.graph;
    const node = nodeId(id);
    const want = new Map(ends.map((t) => [`${node}<${t.id}`, t]));
    cy.getElementById(node).connectedEdges(".art").filter((e) => e.target().id() === node && !want.has(e.id())).remove();
    for (const [line, t] of want) {
      const there = cy.getElementById(line);
      if (there.nonempty()) there.data("color", t.color);
      else cy.add({ group: "edges", data: { id: line, source: t.id, target: node, color: t.color }, classes: "art" });
    }
  }

  /** Whether there are any to connect to. */
  any(): boolean {
    return this.list.length > 0;
  }

  private placed(a: Artifact, at: Point): void {
    a.x = at.x;
    a.y = at.y;
    void this.bridge?.put({ id: a.id, x: at.x, y: at.y });
  }

  /** Where they were dragged, or pushed to, kept. */
  remember(): void {
    this.page.graph.sides();
    for (const a of this.list) {
      const n = this.page.graph.cy.getElementById(nodeId(a.id));
      if (n.empty()) continue;
      const p = n.position();
      const at = { x: Math.round(p.x), y: Math.round(p.y) };
      if (at.x !== a.x || at.y !== a.y) this.placed(a, at);
    }
  }

  /** A task renamed, or gone (`now` left out): what hangs on it goes with the name, or stays, loose. */
  retask(was: string, now?: string): void {
    for (const a of this.list) {
      const also = a.also?.includes(was) ? a.also.flatMap((k) => (k !== was ? [k] : now ? [now] : [])) : undefined;
      if (a.task === was || also) void this.put({ id: a.id, ...(a.task === was ? { task: now ?? null } : {}), ...(also ? { also } : {}) });
    }
  }

  /** Connected to this task, besides any it is connected to already. Only a line: no chat hears of it. */
  attach(node: string, task: string): void {
    const t = this.page.task(task);
    const a = this.get(bare(node));
    if (!t || !a) return;
    const k = key(t.text);
    if (a.task === k || a.also?.includes(k)) return;
    void this.put({ id: a.id, ...(a.task ? { also: [...(a.also ?? []), k] } : { task: k }) });
  }

  /** The chat of one that was a task. */
  sessionOf(node: string): Session | undefined {
    return this.get(bare(node))?.session ?? undefined;
  }
  /** That chat, forked at last, or otherwise changed. */
  keep(id: string, session: Session): void {
    void this.put({ id, session });
  }

  /** A task grown out of it: a line joins them. */
  grew(node: string, k: string): void {
    const a = this.get(bare(node));
    if (a && a.task !== k && !a.also?.includes(k)) void this.put({ id: a.id, also: [...(a.also ?? []), k] });
  }

  /** A task made into one, where it stands; false when it could not be kept. Its lines are the caller's to give (`task`, `also`). */
  async solid(t: Task, at: Point, has: Pick<Artifact, "task" | "also" | "session">): Promise<string | null> {
    if (!this.bridge || !this.stop()) return null;
    const look = await this.bridge.look();
    this.page.graph.shape(look, at, true);
    const a = await this.put({ ...look, ...at, ...has, name: t.text, was: { done: t.done } });
    if (a) return nodeId(a.id);
    this.page.graph.cy.getElementById(nodeId(look.id)).remove();
    return null;
  }
  /** What hung on a task that is an artifact now hangs on that. */
  rehang(was: string, node: string): void {
    for (const a of this.list) {
      if (nodeId(a.id) === node || (a.task !== was && !a.also?.includes(was))) continue;
      void this.put({ id: a.id, ...(a.task === was ? { task: null } : {}), also: [...(a.also ?? []).filter((k) => k !== was), node] });
    }
  }
  /** One that is a task again (`k`) goes; what was joined to it is joined to the task. */
  yield(a: Artifact, k: string): void {
    this.list = this.list.filter((x) => x !== a);
    const node = nodeId(a.id);
    for (const x of this.list) {
      const also = x.also ?? [];
      if (also.includes(node)) void this.put({ id: x.id, also: also.map((o) => (o === node ? k : o)) });
      else if (a.also?.includes(nodeId(x.id))) void this.put({ id: x.id, also: [...also, k] });
    }
    this.sync();
    void this.bridge?.remove(a.id);
  }

  // ——— Made ———

  /** On empty space: its name, or a link, written beside it. */
  async create(at: Point): Promise<void> {
    if (!this.bridge || !this.stop()) return;
    const look = await this.bridge.look();
    this.page.graph.shape(look, at, true);
    this.write(look, "Name", "or paste a link", "", true, async (v) => {
      const link = /^(https?:|file:|\/|~\/)|^\S+\.\S+$/i.test(v) ? await this.bridge!.link(v) : null;
      await this.put({ ...look, ...at, ...(link ? { link, name: linkName(link) } : { name: v }) });
      if (!link) this.open(look.id, "text");
    });
  }

  /** Out of a task: the prompt for its chat written beside it. */
  async request(task: string): Promise<void> {
    if (!this.bridge || !this.stop() || !(await this.page.connected())) return;
    const t = this.page.task(task);
    if (!t) return;
    const look = await this.bridge.look();
    const node = nodeId(look.id);
    this.page.graph.shape(look, { x: 0, y: 0 });
    this.hang(look.id, [{ id: t.id, key: key(t.text), text: t.text, color: this.page.color(t) }]);
    const at = this.page.graph.arrive(node, task);
    this.write(look, "Prompt", "What should it make?", "", false, async (prompt) => {
      const p = this.page.graph.cy.getElementById(node).position() ?? at;
      await this.put({ ...look, x: p.x, y: p.y, task: key(t.text), prompt, pending: true });
      await this.ask(look.id);
    });
  }

  /** Its prompt to its task's chat; a task with none is given a new one. */
  private async ask(id: string): Promise<void> {
    const a = this.get(id);
    if (!a) return;
    const t = a.task ? this.page.named(a.task) : undefined;
    const s = t && this.page.session(key(t.text));
    const r = await this.bridge!.ask(id, { ...(s ? ("id" in s ? { session: s.id } : { fork: s.forkOf }) : {}), task: t?.text });
    if (r.error || !r.session) return this.say(nodeId(id), r.error ?? "The prompt was not sent");
    if (t && !(s && "id" in s && s.id === r.session)) this.page.give(key(t.text), s && !("id" in s) ? { id: r.session, from: s.forkOf } : { id: r.session });
  }

  /**
   * Written on the graph, right of the shape: a small heading in its colour, and the words, with
   * no box round them. Return keeps it, Escape drops it.
   */
  private write(look: Look, heading: string, hint: string, value: string, blurKeeps: boolean, done: (v: string) => Promise<void> | void): void {
    const { cy } = this.page.graph;
    const node = nodeId(look.id);
    const made = !!this.get(look.id);
    this.hover(null);
    const box = this.page.root.appendChild(el("div", "art-write"));
    const head = el("div", "art-head", heading);
    head.style.color = look.color;
    const field = el("textarea", "art-field");
    field.rows = 1;
    field.placeholder = hint;
    field.value = value;
    field.spellcheck = false;
    box.append(head, field);
    const end = (): void => {
      if (box.isConnected) this.page.graph.only(null);
      cy.getElementById(node).removeClass("quiet");
      box.remove();
      if (this.writing?.node === node) this.writing = null;
    };
    const drop = (): void => {
      end();
      if (!made) cy.getElementById(node).remove();
    };
    const keep = (): void => {
      const v = field.value.trim();
      if (!v) return drop();
      // Still this one's while it is being kept, so that the graph does not take it for a stray.
      box.remove();
      this.page.graph.only(null);
      void Promise.resolve(done(v)).finally(end);
    };
    field.addEventListener("input", () => fit(field));
    field.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") drop();
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        keep();
      }
    });
    this.writing = { node, box, field, keep, drop, blurKeeps };
    this.page.graph.only(node);
    cy.getElementById(node).addClass("quiet");
    this.follow();
    this.reveal(node, 270);
    field.focus();
    field.select();
    fit(field);
  }

  /** The canvas pressed while something is being written: a name is kept, a prompt half written stays. True when that is all the press did. */
  pressed(): boolean {
    const w = this.writing;
    if (!w || !w.box.isConnected) return false;
    if (!w.field.value.trim()) w.drop();
    else if (w.blurKeeps) w.keep();
    else w.field.focus();
    return true;
  }
  /** Room for something new to be written; false while a prompt is still in hand. */
  private stop(): boolean {
    this.pressed();
    return !this.writing?.box.isConnected;
  }

  /** The graph slid until there is room right of the shape for what is written there. */
  private reveal(node: string, room: number): void {
    const { cy } = this.page.graph;
    const n = cy.getElementById(node);
    const r = n.renderedPosition();
    const x = r.x + n.renderedWidth() / 2 + 12 + room;
    const by = { x: Math.min(0, cy.width() - 12 - x), y: Math.max(0, 40 - r.y) + Math.min(0, cy.height() - 60 - r.y) };
    if (by.x || by.y) cy.animate({ panBy: by } as never, { duration: 220, easing: "ease-out-cubic" });
  }

  // ——— On the graph ———

  /** Under the cursor, one still awaited says how that is going. */
  hover(node: string | null): void {
    const was = this.over;
    this.over = node && !this.writing && !this.sheet ? node : null;
    this.label.hidden = true;
    if (was) this.page.graph.cy.getElementById(was).removeClass("quiet");
    for (const id of new Set([was, this.over])) {
      const a = id && this.get(bare(id));
      if (a) this.page.graph.tag(id, this.title(a, id === this.over));
    }
  }

  /** Its name, or while it is awaited, what was asked for; and how that is going. */
  private title(a: Artifact, asked: boolean): string {
    if (!a.pending) return wrap(a.name || "Untitled");
    const s = a.task ? this.page.session(a.task) : undefined;
    return wrap(a.name || a.prompt || "") + (asked ? `\n${s && "id" in s && this.page.working(s.id) ? "being made" : "not made yet"}` : "");
  }

  /** Something that went wrong, said beside the shape for a while. */
  private say(node: string, text: string): void {
    this.hover(null);
    this.over = node;
    const lines = wrap(text, 28, 9);
    this.label.textContent = lines;
    this.page.graph.cy.getElementById(node).addClass("quiet");
    this.label.hidden = false;
    this.follow();
    setTimeout(() => this.label.textContent === lines && this.hover(null), 5000);
  }

  /** What is written beside a shape stays beside it, wherever the graph goes. */
  private follow(): void {
    const { cy } = this.page.graph;
    const box = cy.container()!;
    const beside = (e: HTMLElement, node: string, turn: boolean): void => {
      const n = cy.getElementById(node) as NodeSingular;
      if (n.empty()) return void (e.hidden = true);
      const r = n.renderedPosition();
      const w = n.renderedWidth() / 2 + 10;
      const z = Math.max(0.9, Math.min(1.6, cy.zoom()));
      e.style.fontSize = `${12 * z}px`;
      // On the right; a name goes on the left where the right has no room, or something in the way, and the left has not.
      const bad = (x: number): number =>
        (x < 6 || x + e.offsetWidth > cy.width() - 6 ? 2 : 0) +
        ((cy.nodes(".task, .artifact").toArray() as NodeSingular[]).some((o) => {
          const b = o.renderedPosition();
          return o.id() !== node && Math.abs(b.x - x - e.offsetWidth / 2) < (o.renderedWidth() + e.offsetWidth) / 2 && Math.abs(b.y - r.y) < (o.renderedHeight() + e.offsetHeight) / 2;
        }) ? 1 : 0);
      const left = turn && bad(r.x - w - e.offsetWidth) < bad(r.x + w);
      e.style.transform = `translate(${box.offsetLeft + r.x + (left ? -w - e.offsetWidth : w)}px, ${box.offsetTop + r.y}px) translateY(-50%)`;
    };
    if (this.over && !this.label.hidden) beside(this.label, this.over, true);
    if (this.writing) beside(this.writing.box, this.writing.node, false);
  }

  async menu(node: string): Promise<void> {
    const a = this.get(bare(node));
    if (!a || !this.bridge) return;
    this.hover(null);
    const pick = await this.bridge.menu(a.id, this.endsOf(a).map((t) => ({ key: t.key, text: t.text })));
    if (pick === "task" || pick === "fork") return this.page.graph.aim(node, pick === "fork" ? "fork" : "same");
    if (pick === "chat") return this.page.chat(a);
    if (pick === "back") {
      const wrong = this.page.back(a);
      return wrong ? this.say(node, wrong) : undefined;
    }
    if (pick === "connect") return this.page.graph.join(node);
    if (pick === "link") return this.visit(a);
    if (pick === "text") return this.open(a.id, "text");
    if (pick === "edit-link") return this.open(a.id, "link");
    if (pick === "copy") return this.bridge.copy(a.id);
    if (pick === "copy-link") return this.bridge.copy(a.id, "link");
    if (pick === "ask") return this.ask(a.id);
    if (pick === "rename" && this.stop()) return this.write(a, "Name", "", a.name, true, (name) => void this.put({ id: a.id, name }));
    if (pick === "delete") {
      this.list = this.list.filter((x) => x !== a);
      this.sync();
      return this.bridge.remove(a.id);
    }
  }

  /** A click: its link, or with none, its text. */
  click(node: string): void {
    const a = this.get(bare(node));
    if (!a) return;
    if (a.link) void this.visit(a);
    else this.open(a.id);
  }
  private async visit(a: Artifact): Promise<void> {
    const wrong = await this.bridge!.open(a.link);
    if (wrong) this.say(nodeId(a.id), wrong);
  }

  // ——— The sheet ———

  /** Its text on a sheet edged in its colour, over the graph. Pressed, the text is written on right there; it is kept as it is written. */
  open(id: string, at?: "text" | "link"): void {
    const a = this.get(id);
    if (!a || !this.bridge) return;
    this.sheet?.close();
    this.hover(null);
    const { root } = this.page;
    const veil = root.appendChild(el("div", "art-veil"));
    const box = veil.appendChild(el("div", "art-sheet"));
    box.style.setProperty("--art", a.color);
    const top = el("div", "art-top");
    const name = el("textarea", "art-title");
    name.rows = 1;
    name.placeholder = "Untitled";
    const copy = el("button", "art-act", "Copy");
    const go = el("button", "art-act", "Open");
    top.append(name, go, copy);
    const link = el("input", "art-link");
    link.placeholder = "+ add a link";
    const body = el("div", "art-body");
    const read = el("div", "art-read");
    const field = el("textarea", "art-text");
    name.spellcheck = link.spellcheck = field.spellcheck = false;
    field.placeholder = "Write here";
    body.append(read, field);
    box.append(top, link, body);
    let text = a.text;

    const show = (now: Artifact): void => {
      read.replaceChildren();
      read.classList.toggle("asked", !text && !!now.pending);
      if (text) read.append(render(text));
      else if (now.pending) read.append(el("div", "art-head", "Prompt"), el("p", "", now.prompt), el("p", "art-still", "What the chat makes will be here."));
      else read.append(el("p", "art-still", "Write here"));
    };
    const fill = (now: Artifact): void => {
      box.style.setProperty("--art", now.color);
      if (document.activeElement !== name) name.value = now.name;
      if (document.activeElement !== link) link.value = now.link;
      go.hidden = !now.link;
      if (!box.classList.contains("edit")) {
        text = field.value = now.text;
        show(now);
      }
      fit(name);
    };
    // Kept a moment after each change, and at the latest when the sheet closes.
    let timer = 0;
    let owed: Partial<Artifact> = {};
    const flush = (): void => {
      clearTimeout(timer);
      if (!Object.keys(owed).length) return;
      const patch = { id, ...owed };
      owed = {};
      void this.put(patch);
    };
    const keep = (patch: Partial<Artifact>): void => {
      owed = { ...owed, ...patch };
      clearTimeout(timer);
      timer = window.setTimeout(flush, 350);
    };
    const edit = (on: boolean): void => {
      if (on === box.classList.contains("edit")) return;
      const y = body.scrollTop;
      box.classList.toggle("edit", on);
      if (on) {
        field.value = text;
        fit(field);
        field.focus();
        field.setSelectionRange(text.length, text.length);
      } else show(this.get(id) ?? a);
      body.scrollTop = y;
    };
    const close = (): void => {
      if (this.sheet?.box !== box) return;
      this.sheet = null;
      (document.activeElement as HTMLElement | null)?.blur();
      flush();
      document.removeEventListener("keydown", keys, true);
      window.removeEventListener("pagehide", flush);
      veil.classList.add("away");
      root.classList.remove("reading");
      setTimeout(() => veil.remove(), 160);
    };
    const keys = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close();
    };

    name.addEventListener("input", () => {
      name.value = name.value.replace(/\n/g, " ");
      fit(name);
      keep({ name: name.value });
    });
    name.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      edit(true);
    });
    link.addEventListener("keydown", (e) => e.key === "Enter" && link.blur());
    link.addEventListener("change", async () => {
      const to = await this.bridge!.link(link.value);
      link.classList.toggle("wrong", to === null);
      if (to === null) return;
      link.value = to;
      go.hidden = !to;
      keep({ link: to });
    });
    field.addEventListener("input", () => {
      text = field.value;
      const y = body.scrollTop;
      fit(field);
      body.scrollTop = y;
      keep({ text });
    });
    field.addEventListener("blur", () => document.hasFocus() && edit(false));
    read.addEventListener("click", (e) => {
      const to = (e.target as HTMLElement).closest<HTMLElement>("[data-link]")?.dataset.link;
      if (to) return void this.bridge!.open(to);
      // Words picked out, to be copied, are not a press.
      if (getSelection()?.isCollapsed ?? true) edit(true);
    });
    body.addEventListener("click", (e) => e.target === body && edit(true));
    copy.addEventListener("click", async () => {
      flush();
      await this.put({ id });
      await this.bridge!.copy(id);
      copy.textContent = "Copied";
      setTimeout(() => (copy.textContent = "Copy"), 1200);
    });
    go.addEventListener("click", () => void this.bridge!.open(link.value));
    veil.addEventListener("mousedown", (e) => e.target === veil && close());
    document.addEventListener("keydown", keys, true);
    window.addEventListener("pagehide", flush);

    this.sheet = { id, box, close, update: fill };
    root.classList.add("reading");
    fill(a);
    if (at === "link") {
      link.focus();
      link.select();
    } else if (at === "text" && !a.text && !a.pending) edit(true);
  }
}
