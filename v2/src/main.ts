import "./style.css";
import { Graph } from "./graph";
import { NO_SESSION, edges, key, newId, sessionOf, type Doc, type Layout, type Links, type Point, type Session, type Sessions, type Task } from "./model";
import type { How, Ring } from "./graph";
import { bubblePage, filmPage } from "./bubble";
import { at, openGraph, toGraph, toSticky } from "./morph";
import { DEFAULTS, paint, settingsPage } from "./settings";
import { SIDE, Sticky } from "./sticky";
import { type State, createStore } from "./store";
import { SHAPES, TINTS, tint, tinted } from "./invaders";
import { mountUpdates } from "./update";
import { mountGuide } from "./guide";
import { connect } from "./connect";
import { Artifacts, type Artifact } from "./artifacts";

/** The emojis agents are told apart by, and the small marks a fork adds to its parent's. */
const FACES = [..."😀😎🤓🥳😇🤠😴🤔😜🥸😤🤯🥶😈🤖👻👽🤡😺🙃😬🤩😷🤑🧐😵🤗🥹😏🫡"];
const MARKS = [..."🌱🔥⭐🍀🌙💧🍄🌸⚡🍋🫐🌵"];

async function start() {
  const root = document.getElementById("app")!;
  const store = createStore();
  // The colours from Settings, on the page before anything is drawn in them.
  let nodeColor = NO_SESSION;
  let look = { ...DEFAULTS, ...(await window.v2?.settings?.()) };
  nodeColor = look.node;
  paint(look);
  const loaded = await store.load();
  const doc: Doc = loaded.doc;
  let layout: Layout = loaded.layout;
  let links: Links = loaded.links;
  let sessions: Sessions = loaded.sessions;
  /** Context in use per session id, as last read off its file (null: not on this machine). */
  const context = new Map<string, number | null>();
  const sessionFor = (t: Task) => sessionOf(sessions[key(t.text)]);
  /**
   * Each agent's icon. A session and its branches are one family, with one figure between them;
   * a branch wears it in a colour of its own, on every task it runs. (An emoji has no colour:
   * there a branch adds a small mark beside the face.) Families with a task still to do are told
   * apart by figure while there are figures enough; past that, one is shared with a family that
   * is finished, and only then with another at work. All of it is read off the ids, in the order
   * the sessions were made, so an agent keeps its icon.
   */
  let cast: { icons: Map<string, string>; colours: Map<string, string>; from: Map<string, string> } | null = null;
  const hash = (s: string): number => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  };
  const rootOf = (id: string, from: Map<string, string>): string => {
    for (let n = 0; n < 50 && from.has(id); n++) id = from.get(id)!;
    return id;
  };
  /** The agent behind a task: its session, or for a fork not made yet, the fork this task will make. */
  const unitOf = (k: string, s: Session): string => ("id" in s ? s.id : `${s.forkOf}>${k}`);
  /** One of `n` from `start` on: a free one, else (for an agent with work left) one only the finished hold, else `start`. */
  const pick = (n: number, start: number, held: Map<number, boolean>, open: boolean): number => {
    const first = (ok: (i: number) => boolean): number => {
      for (let j = 0; j < n; j++) if (ok((start + j) % n)) return (start + j) % n;
      return -1;
    };
    let i = first((x) => !held.has(x));
    if (i < 0 && open) i = first((x) => !held.get(x));
    if (i < 0) i = start % n;
    held.set(i, open || !!held.get(i));
    return i;
  };
  const casting = (): NonNullable<typeof cast> => {
    if (cast) return cast;
    const from = new Map<string, string>();
    for (const s of Object.values(sessions)) if ("id" in s && s.from) from.set(s.id, s.from);
    const todo = new Set(doc.tasks.filter((t) => !t.done).map((t) => key(t.text)));
    const units = new Map<string, { root: string; open: boolean }>();
    const families = new Map<string, boolean>();
    for (const [k, s] of Object.entries(sessions)) {
      const [u, root, open] = [unitOf(k, s), rootOf(sessionOf(s)!, from), todo.has(k)];
      units.set(u, { root, open: open || !!units.get(u)?.open });
      families.set(root, open || !!families.get(root));
    }
    const pool = look.icons === "emoji" ? FACES : look.icons === "block" ? ["blk"] : SHAPES;
    const figures = new Map<string, string>();
    const held = new Map<number, boolean>();
    for (const [root, open] of families) figures.set(root, pool[pick(pool.length, hash(root) % pool.length, held, open)]);
    // Colours: no two alike within a family; or anywhere, where the colour is all that tells
    // agents apart (the block is the only figure, or the nodes are drawn in it).
    const icons = new Map<string, string>();
    const colours = new Map<string, string>();
    const tints = new Map<string, Map<number, boolean>>();
    for (const [u, { root, open }] of units) {
      const figure = figures.get(root)!;
      const scope = look.icons === "invaders" && look.tint === "off" ? root : "";
      if (!tints.has(scope)) tints.set(scope, new Map());
      const c = pick(TINTS, (hash(u) >>> 8) % TINTS, tints.get(scope)!, open);
      colours.set(u, tint(c));
      icons.set(u, look.icons === "emoji" ? figure : tinted(figure, c));
    }
    // Read once per pass over the tasks; the sessions may have changed by the next.
    queueMicrotask(() => (cast = null));
    return (cast = { icons, colours, from });
  };
  /** The session a session came out of, however many forks back. */
  const familyOf = (id: string): string => rootOf(id, casting().from);
  const agent = (t: Task): { icon?: string; badge?: string } => {
    const k = key(t.text);
    const s = sessions[k];
    if (!s || look.icons === "off") return {};
    const u = unitOf(k, s);
    const branch = look.icons === "emoji" && u !== familyOf(sessionOf(s)!);
    return { icon: casting().icons.get(u), badge: branch ? MARKS[hash(u) % MARKS.length] : undefined };
  };
  // Every node the nodes' colour, or (Settings: Agent colours) its agent's; the hover name still says how full its session's context is.
  const ring = (t: Task): Ring => {
    const id = sessionFor(t);
    if (!id) return { color: nodeColor };
    const tokens = context.get(id);
    const own = look.tint === "on" ? casting().colours.get(unitOf(key(t.text), sessions[key(t.text)])) : undefined;
    return { color: own ?? nodeColor, note: tokens == null ? "no session file" : `${Math.round(tokens / 1000)}k`, session: familyOf(id), ...agent(t) };
  };
  /**
   * What each session's agent is doing, as Claude Code says (electron/main.cjs: agentStates). Where
   * it does not say, an agent counts as at work for a moment after its session's file is written to.
   */
  const states = new Map<string, State>();
  /** The sessions whose agent finished a turn that has not been looked at: their figures hop until one of their tasks is clicked. */
  const finished = new Set<string>();
  const live = new Map<string, number>();
  const WORKING = 10_000;
  let liveTimer = 0;
  const pulse = (): void => {
    const now = Date.now();
    for (const [id, until] of live) if (until <= now) live.delete(id);
    const working = new Set<string>();
    const asleep = new Set<string>();
    const hopping = new Set<string>();
    for (const t of doc.tasks) {
      const s = sessions[key(t.text)];
      if (!s) continue;
      if ("id" in s && finished.has(s.id)) hopping.add(t.id);
      // A fork not made yet has no agent running: it sleeps until the task is opened.
      const state = "id" in s ? states.get(s.id) : "closed";
      if (state === "working" || (state == null && "id" in s && live.has(s.id))) working.add(t.id);
      else if (state === "closed") asleep.add(t.id);
    }
    graph.agents(working, asleep, hopping);
    clearTimeout(liveTimer);
    if (live.size) liveTimer = window.setTimeout(pulse, Math.max(200, Math.min(...live.values()) - now + 50));
  };
  /** Asks for the state of every session not followed yet; changes are then reported as they happen. */
  const followStates = async (): Promise<void> => {
    const ids = [...new Set(Object.values(sessions).flatMap((s) => ("id" in s ? [s.id] : [])))].filter((id) => !states.has(id));
    if (!ids.length || !window.v2?.statuses) return pulse();
    for (const id of ids) states.set(id, null);
    for (const [id, state] of Object.entries(await window.v2.statuses(ids))) states.set(id, state);
    pulse();
  };
  const dotRing = (t: Task) => ring(t).color;
  /** Reads the context of every session not read yet; the main process then reports changes. */
  const measure = async (): Promise<void> => {
    void followStates();
    const ids = [...new Set(Object.values(sessions).map((s) => sessionOf(s)!))].filter((id) => !context.has(id));
    if (!ids.length) return;
    for (const [id, tokens] of Object.entries(await store.contexts(ids))) context.set(id, tokens);
    recolor();
  };
  let mode: "sticky" | "graph" = "sticky";
  let busy = false;
  const guide = mountGuide(root);
  /** A chat opens only where it can: Claude Code here and signed in, else the sticky says what to do. */
  const connected = async (): Promise<boolean> => {
    const p = await window.v2?.preflight?.();
    return !p || (p.installed && p.signedIn) || connect(root, p);
  };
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
    if (mode !== "graph") return;
    graph.sync(doc, edges(doc.tasks, links), (t) => layout[key(t.text)], ring);
    artifacts.sync();
  };

  const remember = (): void => {
    layout = { ...layout, ...graph.positions() };
    store.saveGraph(layout, links, sessions);
    artifacts.remember();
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
    async open(id: string) {
      if (!(await connected())) return;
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
    async fork(id: string, from?: string) {
      if (!(await connected())) return;
      const t = task(id);
      const k = t && key(t.text);
      const source = from ?? (k ? sessionOf(sessions[k]) : undefined);
      if (!k || !source) return;
      const fresh = crypto.randomUUID();
      sessions[k] = { id: fresh, from: source };
      resession();
      store.open({ id: fresh, fork: source });
    },
    async menu(id: string) {
      const t = task(id);
      if (!t) return;
      const k = key(t.text);
      const s = sessions[k];
      const opts = { has: !!s, done: t.done, current: sessionOf(s), artifacts: mode === "graph" && artifacts.any(), graph: mode === "graph" };
      // The same menu on the graph and on the sticky: macOS's own, with the sessions to plug into under Plug in.
      const pick = await store.menu(opts);
      if (!pick) return;
      if (pick.action === "artifact") return void artifacts.request(id);
      if (pick.action === "connect") return graph.join(id);
      if (pick.action === "solid") return void actions.solid(id);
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
    carry(s, ck, how, (id) => links.some(([a, b]) => a === pk && b !== ck && (sessions[b] as { id?: string } | undefined)?.id === id));
  };
  /** The same for a session wherever it is kept; `used` says whether a follow-up is on it already. */
  const carry = (s: Session | undefined, ck: string, how: How | undefined, used: (id: string) => boolean): void => {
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
    sessions[ck] = used(s.id) ? { forkOf: s.id } : { id: s.id };
  };

  /** A task by the name an agent gives it. */
  const called = (name: string) => doc.tasks.find((x) => key(x.text) === key(name));
  const missing = (name: string): string => `No task "${name}" in this project; use a task's exact text from list_tasks.`;

  const actions = {
    toggle(id: string) {
      const t = doc.tasks.find((x) => x.id === id);
      if (t) t.done = !t.done;
      if (t?.done) guide.did("done");
      commit();
    },
    add(text: string, at?: Point) {
      const id = newId();
      doc.tasks.push({ id, text, done: false });
      place(text, at);
      commit();
      guide.did("add");
      // Made on the graph: only the new node moves, and only if it landed on another.
      if (mode === "graph" && at) graph.nudge(id).then(remember);
    },
    /** A task grown off another: a line joins them, kept beside the positions, not in the text. */
    spawn(from: string, text: string, at: Point, how?: How) {
      // Out of an artifact: on the chat it had as a task, if it was one.
      if (from.startsWith("a:")) {
        carry(artifacts.sessionOf(from), key(text), how, (id) => Object.values(sessions).some((s) => "id" in s && s.id === id));
        actions.add(text, at);
        artifacts.grew(from, key(text));
        return void measure();
      }
      const parent = doc.tasks.find((x) => x.id === from);
      if (!parent) return;
      links.push([key(parent.text), key(text)]);
      follow(key(parent.text), key(text), how);
      actions.add(text, at);
      guide.did(how === "fork" ? "fork" : "followup");
    },
    /** A task made an artifact, in its place, with its lines and its chat. */
    async solid(id: string) {
      const t = task(id);
      const at = t && graph.positions()[key(t.text)];
      if (!t || !at) return;
      const k = key(t.text);
      const up = links.filter(([, b]) => b === k).map(([a]) => a);
      const down = links.filter(([a]) => a === k).map(([, b]) => b);
      const node = await artifacts.solid(t, at, { task: up[0] ?? null, also: [...up.slice(1), ...down], session: sessions[k] ?? null });
      const i = doc.tasks.indexOf(t);
      if (!node || i < 0) return;
      doc.tasks.splice(i, 1);
      if (!doc.tasks.some((x) => key(x.text) === k)) {
        links = links.filter(([a, b]) => a !== k && b !== k);
        delete sessions[k];
        artifacts.rehang(k, node);
      }
      store.saveGraph(layout, links, sessions);
      commit();
      pulse();
    },
    /** The way back: a task again, with its lines and its chat. */
    back(a: Artifact): string | undefined {
      const k = key(a.name);
      if (!k) return "It needs a name to be a task";
      if (called(a.name)) return "There is a task with this name already";
      doc.tasks.push({ id: newId(), text: a.name, done: !!a.was?.done });
      layout[k] = { x: a.x ?? 0, y: a.y ?? 0 };
      if (a.task && called(a.task)) links.push([a.task, k]);
      for (const b of a.also ?? []) if (called(b)) links.push([k, b]);
      if (a.session) sessions[k] = a.session;
      store.saveGraph(layout, links, sessions);
      commit();
      artifacts.yield(a, k);
      void measure();
    },
    /** A task made under another on the sticky: right below it (after its children), linked parent → child. */
    menu: (id: string) => terminal.menu(id),
    /** The switch in the corner: the graph put away into the tile (no list for now; the tile opens the graph). */
    flip: () => void window.v2?.close?.(),
    /** The sticky's name: its file's heading, which is also what the menu-bar list shows. */
    retitle(title: string) {
      doc.title = title;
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
      guide.did(how === "fork" ? "fork" : "followup");
    },
    /** A task an agent adds, growing out of the one it follows, and on its session unless given another; what was wrong, when it cannot be. */
    adopt(text: string, after?: string, session?: string): string | undefined {
      const parent = after ? called(after) : undefined;
      if (called(text)) return `"${text}" is already a task in this project.`;
      if (after && !parent) return missing(after);
      const k = key(text);
      const id = newId();
      doc.tasks.push({ id, text, done: false });
      if (parent) links.push([key(parent.text), k]);
      const s = session ? { id: session } : parent && sessions[key(parent.text)];
      if (s) sessions[k] = { ...s };
      commit();
      // Not laid out as a graph yet, it is given its place when it is.
      if (mode === "graph") layout[k] = graph.arrive(id, parent?.id);
      resession();
    },
    /** A session an agent gives a task: in place of none, or of one it only shares with the task it follows. */
    attach(name: string, session: string): string | undefined {
      const t = called(name);
      if (!t) return missing(name);
      const k = key(t.text);
      const own = sessions[k];
      if (own && "id" in own) {
        if (own.id === session) return;
        const shared = links.some(([a, b]) => b === k && (sessions[a] as { id?: string } | undefined)?.id === own.id);
        if (!shared) return `"${name}" already has a session of its own (${own.id}).`;
      }
      sessions[k] = { id: session };
      resession();
      if (mode === "graph") graph.greet(t.id);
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
          artifacts.retask(was);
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
        if (was !== now) artifacts.retask(was, now);
      }
      store.saveGraph(layout, links, sessions);
      commit();
    },
  };

  const graph = new Graph(document.getElementById("graph")!, {
    // A click on a task is a look at its agent: a finished one stops hopping, on every task of its session.
    open(id: string) {
      const t = task(id);
      const s = t && sessions[key(t.text)];
      if (s && "id" in s && finished.delete(s.id)) pulse();
      return terminal.open(id);
    },
    menu: terminal.menu,
    create: (text, at) => actions.add(text, at),
    spawn: actions.spawn,
    link: actions.link,
    moved: remember,
    pressed: () => artifacts.pressed(),
    artifact: (node) => artifacts.click(node),
    artifactMenu: (node) => void artifacts.menu(node),
    attach: (node, id) => artifacts.attach(node, id),
    over: (node) => artifacts.hover(node),
    async space(at) {
      const pick = await window.v2?.artifacts?.spaceMenu();
      if (pick === "task") graph.writeAt(at);
      if (pick === "artifact") void artifacts.create(at);
    },
  });
  const artifacts: Artifacts = new Artifacts({
    graph,
    root,
    ready: () => mode === "graph" && !busy,
    task,
    named: (k) => doc.tasks.find((t) => key(t.text) === k),
    session: (k) => sessions[k],
    give(k, session) {
      sessions[k] = session;
      resession();
    },
    connected,
    working: (id) => states.get(id) === "working",
    color: (t) => ring(t).color,
    async chat(a) {
      const s = a.session;
      if (!s || !(await connected())) return;
      if ("id" in s) return store.open({ id: s.id });
      // A fork not made yet is made now.
      const id = crypto.randomUUID();
      artifacts.keep(a.id, { id, from: s.forkOf });
      store.open({ id, fork: s.forkOf });
    },
    back: (a) => actions.back(a),
  });
  if (import.meta.env.DEV) (window as unknown as { __cy: unknown }).__cy = graph.cy;
  const sticky = new Sticky(root, actions);
  window.v2?.folder?.().then((dir) => sticky.setFolder(dir));
  window.v2?.onFolder?.((dir) => sticky.setFolder(dir));
  window.v2?.onAgent?.((id, change) => {
    // Not in the middle of a morph, which has already worked out where everything goes.
    const make = (): void => {
      if (busy) return void setTimeout(make, 100);
      const wrong = "task" in change ? actions.attach(change.task, change.session) : actions.adopt(change.text, change.after, change.session);
      window.v2?.agentDone?.(id, wrong);
    };
    make();
  });
  window.v2?.onTitle?.((title) => actions.retitle(title));
  sticky.folder.addEventListener("click", async () => {
    const dir = await window.v2?.pickFolder?.();
    if (dir !== undefined) sticky.setFolder(dir);
  });
  window.v2?.onStatus?.((id, state) => {
    // A claude now holds the session: a chat has really started.
    if (state === "idle" || state === "working") guide.did("open");
    // A turn that ends (at work, then waiting) is a completed one; back at work, or gone, it is not.
    if (state === "idle" && states.get(id) === "working") finished.add(id);
    else if (state !== "idle") finished.delete(id);
    states.set(id, state);
    pulse();
  });
  store.onContext((id, tokens, working) => {
    // Its transcript is on disk: the chat has really started (a first message sent).
    if (tokens != null && context.get(id) == null) guide.did("open");
    context.set(id, tokens);
    recolor();
    if (!working) return;
    live.set(id, Date.now() + WORKING);
    pulse();
  });
  measure();
  sticky.render(doc, edges(doc.tasks, links), dotRing);
  graph.setLook(look);
  window.v2?.onSettings?.((s) => {
    look = s;
    nodeColor = s.node;
    paint(s);
    graph.setLook(s);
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
      sticky.setMode("graph");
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
      graph.cy.remove("node.artifact");
      mode = "sticky";
      sticky.render(doc, edges(doc.tasks, links), dotRing);
      // One motion back: the tasks fly into the card while the window closes onto it.
      sticky.setMode("sticky");
      const w = sticky.card.offsetWidth;
      const h = sticky.card.offsetTop + sticky.card.offsetHeight;
      await toSticky(root, sticky, graph, home, () => window.v2?.shrink?.(w, h) ?? Promise.resolve());
      root.classList.remove("wide");
    }
    busy = false;
    artifacts.sync();
  };

  window.v2?.onMode?.(go);
  // Out of the tile straight into the graph: laid out out of sight at the size it opens to,
  // then the window opens round it while the switch rides down to its corner.
  window.v2?.onUnfold?.(async () => {
    if (busy || mode === "graph") return;
    busy = true;
    mode = "graph";
    sticky.setMode("graph");
    root.classList.add("wide");
    const p = await window.v2?.plan?.(SIDE, SIDE);
    if (p) {
      home = p.home;
      await window.v2?.stage?.();
      const settle = await openGraph(root, sticky, graph, doc, layout, links, ring, p.target);
      await window.v2?.unfold?.();
      settle();
      remember();
    }
    busy = false;
    artifacts.sync();
  });
  // The tab strip: every open sticky, as the main process lists them; alone in a browser, just this one.
  sticky.setTabs([{ ws: "", title: doc.title || "project" }], "");
  window.v2?.onTabs?.((list, me) => sticky.setTabs(list, me));
  // At launch Bedrock opens on the New window screen: the main process says so to the front page.
  window.v2?.onPickScreen?.(() => sticky.pick(true));
  mountUpdates(root);
  window.v2?.tabs?.().then(([list, me]) => sticky.setTabs(list, me));
}

if (location.hash === "#settings") settingsPage(document.getElementById("app")!);
else if (location.hash === "#bubble") bubblePage(document.getElementById("app")!);
else if (location.hash === "#film") filmPage(document.getElementById("app")!);
else start();
