import "./style.css";
import { Graph } from "./graph";
import { NO_SESSION, edges, key, newId, sessionOf, type Doc, type Layout, type Links, type Point, type Sessions, type Task } from "./model";
import type { How, Ring } from "./graph";
import { at, toGraph, toSticky } from "./morph";
import { DEFAULTS, paint, settingsPage } from "./settings";
import { Sticky } from "./sticky";
import { createStore, type Choice } from "./store";
import { ICONS, type Slice } from "./wheel";

async function start() {
  const root = document.getElementById("app")!;
  const store = createStore();
  // The colours from Settings, on the page before anything is drawn in them.
  let nodeColor = NO_SESSION;
  const colours = { ...DEFAULTS, ...(await window.v2?.settings?.()) };
  nodeColor = colours.node;
  paint(colours);
  const loaded = await store.load();
  const doc: Doc = loaded.doc;
  let layout: Layout = loaded.layout;
  let links: Links = loaded.links;
  let sessions: Sessions = loaded.sessions;
  /** Context in use per session id, as last read off its file (null: not on this machine). */
  const context = new Map<string, number | null>();
  const sessionFor = (t: Task) => sessionOf(sessions[key(t.text)]);
  // Every node grey; the hover name still says how full its session's context is.
  const ring = (t: Task): Ring => {
    const id = sessionFor(t);
    if (!id) return { color: nodeColor };
    const tokens = context.get(id);
    return { color: nodeColor, note: tokens == null ? "no session file" : `${Math.round(tokens / 1000)}k` };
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
  let home = { ...at };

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
      store.open({ id: fresh, near: parentSession(k) });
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
      const opts = { has: !!s, done: t.done, current: sessionOf(s) };
      let pick: Choice | null;
      if (mode === "graph") {
        // On the graph the menu is a wheel round the node: the same slices on every node, the two
        // that need a session faint on a task without one.
        const slices: Slice[] = [
          { id: "task", label: "New task", icon: ICONS.task },
          { id: "fork", label: "Fork", icon: ICONS.fork, off: !s },
          { id: "plug", label: "Plug in", icon: ICONS.plug },
          { id: "detach", label: "New session", icon: ICONS.fresh, off: !s },
          { id: "toggle", label: t.done ? "Not done" : "Done", icon: t.done ? ICONS.undone : ICONS.done },
          { id: "rename", label: "Rename", icon: ICONS.rename },
          { id: "delete", label: "Delete", icon: ICONS.delete },
        ];
        const slice = await graph.wheel(id, slices);
        if (!slice) return;
        // Which session to plug into is a list of names: that one stays a menu.
        pick = slice === "plug" ? await store.menu({ ...opts, plug: true }) : ({ action: slice } as Choice);
        if (pick?.action === "toggle" && slice === "plug") return;
      } else pick = await store.menu(opts);
      if (!pick) return;
      if (pick.action === "toggle") return actions.toggle(id);
      if (pick.action === "delete") return actions.rename(id, "");
      if (pick.action === "rename") {
        if (mode === "graph") graph.rename(id, t.text, (text) => text && actions.rename(id, text));
        else sticky.rename(id);
        return;
      }
      // Plugged into a session that already exists; or let go of its own, so the next click starts a fresh one.
      if (pick.action === "plug") {
        sessions[k] = { id: pick.id };
        return resession();
      }
      if (pick.action === "detach") {
        delete sessions[k];
        return resession();
      }
      // A new task, on this one's session or a fork of it: drawn out of the node on the graph,
      // written right under the row on the sticky.
      const how: How = pick.action === "fork" ? "fork" : "same";
      if (mode === "graph") graph.aim(id, how);
      else sticky.under(id, how);
    },
  };

  /**
   * A follow-up carries on its parent's session; once one follow-up already does, the next
   * is a fork of it instead (made the first time that task is opened).
   */
  const follow = (pk: string, ck: string, how?: How): void => {
    const s = sessions[pk];
    if (!s) return;
    const id = sessionOf(s);
    // Asked for from the menu: the very same session, or a fork of it.
    if (how === "same" && id) {
      sessions[ck] = { id };
      return;
    }
    if (how === "fork" && id) {
      sessions[ck] = { forkOf: id };
      return;
    }
    if (!("id" in s)) {
      sessions[ck] = { forkOf: s.forkOf };
      return;
    }
    const taken = links.some(([a, b]) => a === pk && b !== ck && (sessions[b] as { id?: string } | undefined)?.id === s.id);
    sessions[ck] = taken ? { forkOf: s.id } : { id: s.id };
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
    spawn(from: string, text: string, at: Point, how?: How) {
      const parent = doc.tasks.find((x) => x.id === from);
      if (!parent) return;
      links.push([key(parent.text), key(text)]);
      follow(key(parent.text), key(text), how);
      actions.add(text, at);
    },
    /** A task made under another on the sticky: right below it (after its children), linked parent → child. */
    menu: (id: string) => terminal.menu(id),
    /** The sticky's name: its file's heading, which is also what the menu-bar list shows. */
    retitle(title: string) {
      doc.title = title;
      sticky.setTitle(title);
      store.save(doc);
    },
    child(parent: string, text: string, how?: How) {
      const p = doc.tasks.find((x) => x.id === parent);
      if (!p) return;
      const pk = key(p.text);
      let at = doc.tasks.indexOf(p) + 1;
      while (at < doc.tasks.length && links.some(([a, b]) => a === pk && b === key(doc.tasks[at].text))) at++;
      doc.tasks.splice(at, 0, { id: newId(), text, done: false });
      links.push([pk, key(text)]);
      follow(pk, key(text), how);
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
      if (links.some(([x, y]) => (x === ka && y === kb) || (x === kb && y === ka))) return;
      links.push([ka, kb]);
      // The task linked into is told where the other's session is, to remember for later.
      const [sa, sb] = [sessions[ka], sessions[kb]];
      if (sa && sb && "id" in sa && "id" in sb && sa.id !== sb.id) window.v2?.hint?.({ to: sb.id, from: sa.id, about: a.text });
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
  window.v2?.folder?.().then((dir) => sticky.setFolder(dir));
  sticky.folder.addEventListener("click", async () => {
    const dir = await window.v2?.pickFolder?.();
    if (dir !== undefined) sticky.setFolder(dir);
  });
  store.onContext((id, tokens) => {
    context.set(id, tokens);
    recolor();
  });
  measure();
  sticky.render(doc, edges(doc.tasks, links), dotRing);
  window.v2?.onSettings?.((s) => {
    nodeColor = s.node;
    paint(s);
    graph.restyle();
    repaint();
  });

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
      sticky.setFlip("sticky");
      // The window is asked for exactly the room the graph needs; then one motion: the window
      // grows while the card fades and every task flies to its place.
      const plan = async (width: number, height: number) => {
        const p = await window.v2?.plan?.(width, height);
        home = p?.home ?? { ...at };
        return p?.target ?? { ...at, width: innerWidth, height: innerHeight };
      };
      await toGraph(root, sticky, graph, doc, layout, links, ring, plan, () => window.v2?.grow?.() ?? Promise.resolve());
      remember();
    } else {
      remember();
      mode = "sticky";
      sticky.render(doc, edges(doc.tasks, links), dotRing);
      // One motion back: the tasks fly into the card while the window closes onto it.
      sticky.setFlip("graph");
      const w = sticky.card.offsetWidth;
      const h = sticky.card.offsetTop + sticky.card.offsetHeight;
      await toSticky(root, sticky, graph, home, () => window.v2?.shrink?.(w, h) ?? Promise.resolve());
      root.classList.remove("wide");
    }
    busy = false;
  };

  sticky.flip.addEventListener("click", () => go(mode === "sticky" ? "graph" : "sticky"));
  window.v2?.onMode?.(go);
  // Folded behind the front sticky: one cover over the whole page takes the click and brings it forward.
  const cover = document.createElement("div");
  cover.className = "cover";
  // A bar behind: dragged, it moves the whole stack; clicked without moving, it comes to the front.
  cover.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    cover.setPointerCapture(e.pointerId);
    const x0 = e.screenX;
    const y0 = e.screenY;
    let dragging = false;
    const move = (m: PointerEvent) => {
      const dx = m.screenX - x0;
      const dy = m.screenY - y0;
      if (!dragging && Math.hypot(dx, dy) < 4) return;
      dragging = true;
      window.v2?.drag?.(dx, dy);
    };
    const up = () => {
      cover.removeEventListener("pointermove", move);
      cover.removeEventListener("pointerup", up);
      cover.removeEventListener("pointercancel", up);
      if (dragging) window.v2?.dragEnd?.();
      else window.v2?.front?.();
    };
    cover.addEventListener("pointermove", move);
    cover.addEventListener("pointerup", up);
    cover.addEventListener("pointercancel", up);
  });
  root.append(cover);
  // `stacked`: another sticky's bar sits behind this one's, so its top corners round over it.
  const behind = (on: boolean, stacked: boolean) => {
    if (on) (document.activeElement as HTMLElement | null)?.blur();
    root.classList.toggle("behind", on);
    root.classList.toggle("stacked", stacked);
  };
  window.v2?.onBehind?.(behind);
  window.v2?.isBehind?.().then(([on, stacked]) => behind(on, stacked));
  document.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement;
    if (e.key !== "Tab" || t.isContentEditable || t.tagName === "INPUT") return;
    e.preventDefault();
    go(mode === "sticky" ? "graph" : "sticky");
  });
}

if (location.hash === "#settings") settingsPage(document.getElementById("app")!);
else start();
