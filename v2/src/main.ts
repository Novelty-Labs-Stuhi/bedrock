import "./style.css";
import { Graph } from "./graph";
import { edges, key, newId, sessionColor, sessionOf, type Doc, type Layout, type Links, type Point, type Sessions, type Task } from "./model";
import type { Ring } from "./graph";
import { toGraph, toSticky } from "./morph";
import { Sticky } from "./sticky";
import { createStore } from "./store";

async function start() {
  const root = document.getElementById("app")!;
  const store = createStore();
  const loaded = await store.load();
  const doc: Doc = loaded.doc;
  let layout: Layout = loaded.layout;
  let links: Links = loaded.links;
  let sessions: Sessions = loaded.sessions;
  /** Context in use per session id, as last read off its file (null: not on this machine). */
  const context = new Map<string, number | null>();
  const sessionFor = (t: Task) => sessionOf(sessions[key(t.text)]);
  const ring = (t: Task): Ring => {
    const id = sessionFor(t);
    if (!id) return { color: sessionColor(null) };
    const tokens = context.get(id);
    return { color: sessionColor(tokens), note: tokens == null ? "no session file" : `${Math.round(tokens / 1000)}k` };
  };
  const dotRing = (t: Task) => ring(t).color;
  /** Reads the context of every session not read yet; the main process then reports changes. */
  const measure = async (): Promise<void> => {
    const ids = [...new Set(Object.values(sessions).map((s) => sessionOf(s)!))].filter((id) => !context.has(id));
    if (!ids.length) return;
    for (const [id, tokens] of Object.entries(await store.contexts(ids))) context.set(id, tokens);
    recolor();
  };
  let mode: "sticky" | "graph" = "sticky";
  let busy = false;
  /** Where the sticky sat on screen before the graph opened. */
  let home = { x: window.screenX, y: window.screenY };

  const commit = (): void => {
    store.save(doc);
    repaint();
  };
  const repaint = (): void => {
    sticky.render(doc, edges(doc.tasks, links), dotRing);
    recolor();
  };
  /** Rings only (a session's context moved): nothing is written, nothing re-made. */
  const recolor = (): void => {
    sticky.recolor(doc);
    if (mode === "graph") graph.sync(doc, edges(doc.tasks, links), (t) => layout[key(t.text)], ring);
  };

  const remember = (): void => {
    layout = { ...layout, ...graph.positions() };
    store.saveGraph(layout, links, sessions);
  };

  const place = (text: string, at?: Point): void => {
    if (!at) return;
    layout[key(text)] = at;
    store.saveGraph(layout, links, sessions);
  };

  /**
   * A follow-up carries on its parent's session; once one follow-up already does, the next
   * is a fork of it instead (made the first time that task is opened).
   */
  const follow = (pk: string, ck: string): void => {
    const s = sessions[pk];
    if (!s) return;
    if (!("id" in s)) {
      sessions[ck] = { forkOf: s.forkOf };
      return;
    }
    const taken = links.some(([a, b]) => a === pk && b !== ck && (sessions[b] as { id?: string } | undefined)?.id === s.id);
    sessions[ck] = taken ? { forkOf: s.id } : { id: s.id };
  };

  const task = (id: string) => doc.tasks.find((x) => x.id === id);
  /** The session of the task this one grew out of, if any. */
  const parentSession = (k: string) => {
    const l = links.find(([, b]) => b === k);
    return l ? sessionOf(sessions[l[0]]) : undefined;
  };
  /** A task's session changed: saved, read, and the colours drawn again. */
  const resession = (): void => {
    store.saveGraph(layout, links, sessions);
    measure();
    recolor();
  };
  const terminal = {
    /** Its session in a terminal: resumed, forked the first time, or started on the task's text. */
    open(id: string) {
      const t = task(id);
      if (!t) return;
      const k = key(t.text);
      const s = sessions[k];
      if (s && "id" in s) return store.open({ id: s.id });
      if (s) return terminal.fork(id, s.forkOf);
      terminal.fresh(id);
    },
    fresh(id: string) {
      const t = task(id);
      if (!t) return;
      const k = key(t.text);
      const fresh = crypto.randomUUID();
      sessions[k] = { id: fresh };
      resession();
      store.open({ id: fresh, prompt: t.text, near: parentSession(k) });
    },
    fork(id: string, from?: string) {
      const t = task(id);
      const k = t && key(t.text);
      const source = from ?? (k ? sessionOf(sessions[k]) : undefined);
      if (!k || !source) return;
      const fresh = crypto.randomUUID();
      sessions[k] = { id: fresh };
      resession();
      store.open({ id: fresh, fork: source });
    },
    async menu(id: string) {
      const t = task(id);
      if (!t) return;
      const k = key(t.text);
      const s = sessions[k];
      const pick = await store.menu({ has: !!s, done: t.done, current: sessionOf(s) });
      if (!pick) return;
      if (pick.action === "toggle") return actions.toggle(id);
      if (pick.action === "open") return terminal.open(id);
      if (pick.action === "new") return terminal.fresh(id);
      if (pick.action === "fork") return terminal.fork(id);
      if (pick.action === "unplug") delete sessions[k];
      if (pick.action === "plug" && pick.id) sessions[k] = { id: pick.id };
      resession();
    },
  };

  const actions = {
    toggle(id: string) {
      const t = doc.tasks.find((x) => x.id === id);
      if (t) t.done = !t.done;
      commit();
    },
    add(text: string, at?: Point) {
      const id = newId();
      doc.tasks.push({ id, text, done: false });
      place(text, at);
      commit();
      // Made on the graph: only the new node moves, and only if it landed on another.
      if (mode === "graph" && at) graph.nudge(id).then(remember);
    },
    /** A task grown off another: a line joins them, kept beside the positions, not in the text. */
    spawn(from: string, text: string, at: Point) {
      const parent = doc.tasks.find((x) => x.id === from);
      if (!parent) return;
      links.push([key(parent.text), key(text)]);
      follow(key(parent.text), key(text));
      actions.add(text, at);
    },
    /** A task made under another on the sticky: right below it (after its children), linked parent → child. */
    menu: (id: string) => terminal.menu(id),
    child(parent: string, text: string) {
      const p = doc.tasks.find((x) => x.id === parent);
      if (!p) return;
      const pk = key(p.text);
      let at = doc.tasks.indexOf(p) + 1;
      while (at < doc.tasks.length && links.some(([a, b]) => a === pk && b === key(doc.tasks[at].text))) at++;
      doc.tasks.splice(at, 0, { id: newId(), text, done: false });
      links.push([pk, key(text)]);
      follow(pk, key(text));
      store.saveGraph(layout, links, sessions);
      commit();
    },
    /** The list in a new order, as dragged on the sticky. */
    reorder(ids: string[]) {
      const at = new Map(ids.map((id, i) => [id, i]));
      doc.tasks.sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0));
      commit();
    },
    /** Two tasks joined on the graph; a pair already joined either way stays one line. */
    link(from: string, to: string) {
      const a = doc.tasks.find((x) => x.id === from);
      const b = doc.tasks.find((x) => x.id === to);
      if (!a || !b) return;
      const [ka, kb] = [key(a.text), key(b.text)];
      if (!links.some(([x, y]) => (x === ka && y === kb) || (x === kb && y === ka))) links.push([ka, kb]);
      store.saveGraph(layout, links, sessions);
      commit();
    },
    rename(id: string, text: string) {
      const t = doc.tasks.find((x) => x.id === id);
      if (!t) return;
      const was = key(t.text);
      if (!text) {
        doc.tasks.splice(doc.tasks.indexOf(t), 1);
        if (!doc.tasks.some((x) => key(x.text) === was)) {
          links = links.filter(([a, b]) => a !== was && b !== was);
          delete sessions[was];
        }
      } else {
        const now = key(text);
        if (was !== now) {
          if (layout[was]) {
            layout[now] = layout[was];
            delete layout[was];
          }
          links = links.map(([a, b]) => [a === was ? now : a, b === was ? now : b]);
          if (sessions[was]) {
            sessions[now] = sessions[was];
            delete sessions[was];
          }
        }
        t.text = text;
      }
      store.saveGraph(layout, links, sessions);
      commit();
    },
  };

  const graph = new Graph(document.getElementById("graph")!, {
    open: terminal.open,
    menu: terminal.menu,
    create: (text, at) => actions.add(text, at),
    spawn: actions.spawn,
    link: actions.link,
    moved: remember,
  });
  if (import.meta.env.DEV) (window as unknown as { __cy: unknown }).__cy = graph.cy;
  const sticky = new Sticky(root, actions);
  sticky.setTitle(doc.title);
  store.onContext((id, tokens) => {
    context.set(id, tokens);
    recolor();
  });
  measure();
  sticky.render(doc, edges(doc.tasks, links), dotRing);

  // In sticky mode the window is the card: it follows the card's height.
  new ResizeObserver(() => {
    if (mode === "sticky" && !busy) window.v2?.fit?.(sticky.card.offsetWidth, sticky.card.offsetTop + sticky.card.offsetHeight);
  }).observe(sticky.card);
  // In graph mode the window can be resized by hand; the canvas follows.
  window.addEventListener("resize", () => mode === "graph" && graph.cy.resize());

  const go = async (to: "sticky" | "graph") => {
    if (busy || to === mode) return;
    busy = true;
    (document.activeElement as HTMLElement | null)?.blur();
    if (to === "graph") {
      mode = "graph";
      root.classList.add("wide");
      sticky.flip.textContent = "sticky";
      // The window is asked for exactly the room the graph needs; then one motion: the window
      // grows while the card fades and every task flies to its place.
      const plan = async (width: number, height: number) => {
        const p = await window.v2?.plan?.(width, height);
        home = p?.home ?? { x: window.screenX, y: window.screenY };
        return p?.target ?? { x: window.screenX, y: window.screenY, width: innerWidth, height: innerHeight };
      };
      await toGraph(root, sticky, graph, doc, layout, links, ring, plan, () => window.v2?.grow?.() ?? Promise.resolve());
      remember();
    } else {
      remember();
      mode = "sticky";
      sticky.render(doc, edges(doc.tasks, links), dotRing);
      // One motion back: the tasks fly into the card while the window closes onto it.
      sticky.flip.textContent = "graph";
      const w = sticky.card.offsetWidth;
      const h = sticky.card.offsetTop + sticky.card.offsetHeight;
      await toSticky(root, sticky, graph, home, () => window.v2?.shrink?.(w, h) ?? Promise.resolve());
      root.classList.remove("wide");
    }
    busy = false;
  };

  sticky.flip.addEventListener("click", () => go(mode === "sticky" ? "graph" : "sticky"));
  window.v2?.onMode?.(go);
  document.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement;
    if (e.key !== "Tab" || t.isContentEditable || t.tagName === "INPUT") return;
    e.preventDefault();
    go(mode === "sticky" ? "graph" : "sticky");
  });
}

start();
