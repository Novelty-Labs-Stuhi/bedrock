// Electron writes ~/Documents/bedrock-v2/sticky.md; a plain browser falls back to localStorage.
import type { Settings } from "./settings";
import type { ArtifactBridge } from "./artifacts";
import type { Listed } from "./picker";
import { SEED, SEED_LINKS, key, parse, serialize, type Doc, type Layout, type Links, type Sessions } from "./model";

type Bridge = {
  load(): Promise<{ text: string | null; layout: string | null }>;
  saveText(text: string): Promise<void>;
  saveLayout(text: string): Promise<void>;
  open?(how: Open): Promise<void>;
  hint?(how: { to: string; from: string; about: string }): Promise<"typed" | "sent" | null>;
  menu?(opts: { has: boolean; done: boolean; current?: string; plug?: boolean; artifacts?: boolean; graph?: boolean }): Promise<Choice | null>;
  settings?(): Promise<Settings>;
  setSettings?(s: Settings): Promise<void>;
  onSettings?(fn: (s: Settings) => void): void;
  folder?(): Promise<string | null>;
  pickFolder?(): Promise<string | null>;
  chooseFolder?(): Promise<string | null>;
  onFolder?(fn: (dir: string | null) => void): void;
  /** An agent's change (electron/mcp.cjs): a task to add, or a session for one; answered with what was wrong, or nothing. */
  onAgent?(fn: (id: number, change: AgentChange) => void): void;
  agentDone?(id: number, error?: string): Promise<void>;
  artifacts?: ArtifactBridge;
  rename?(ws: string, title: string): Promise<void>;
  onTitle?(fn: (title: string) => void): void;
  tabMenu?(ws: string): Promise<"rename" | null>;
  contexts?(ids: string[]): Promise<Record<string, number | null>>;
  onContext?(fn: (id: string, tokens: number | null, live: boolean) => void): void;
  statuses?(ids: string[]): Promise<Record<string, State>>;
  onStatus?(fn: (id: string, state: State) => void): void;
  onMode?(fn: (mode: "sticky" | "graph") => void): void;
  onOrigin?(fn: (at: { x: number; y: number }) => void): void;
  tabs?(): Promise<[Tab[], string | undefined]>;
  onTabs?(fn: (list: Tab[], me: string) => void): void;
  show?(ws: string): Promise<void>;
  close?(ws?: string): Promise<void>;
  create?(name?: string, folder?: string): Promise<void>;
  onPickScreen?(fn: () => void): void;
  setup?(): Promise<number | null>;
  setupStep?(step: number | null): Promise<void>;
  onSetupStep?(fn: (step: number | null) => void): void;
  setupRun?(what: "install" | "signin"): Promise<void>;
  /** Whether every Claude Code chat on this Mac has Bedrock's tools; and the switch, which answers with what went wrong, or null. */
  mcp?(): Promise<boolean>;
  mcpSet?(on: boolean): Promise<string | null>;
  preflight?(): Promise<Preflight>;
  copy?(text: string): Promise<void>;
  updateStatus?(): Promise<Update | null>;
  updateInstall?(): Promise<boolean>;
  onUpdate?(fn: (state: Update | null) => void): void;
  stickies?(): Promise<Listed[]>;
  pick?(ws: string): Promise<void>;
  remove?(ws: string): Promise<void>;
  unwrap?(): Promise<void>;
  onUnfold?(fn: () => void): void;
  stage?(): Promise<void>;
  unfold?(): Promise<void>;
  bubbleGrab?(): Promise<void>;
  bubbleLetGo?(): Promise<void>;
  onPlay?(fn: (film: Film) => void): void;
  filmReady?(): Promise<string | undefined>;
  filmEnd?(): Promise<void>;
  fit?(w: number, h: number): Promise<void>;
  plan?(w: number, h: number): Promise<{ target: { x: number; y: number; width: number; height: number }; home: { x: number; y: number } }>;
  grow?(): Promise<void>;
  shrink?(w: number, h: number): Promise<void>;
};

export type AgentChange = { text: string; after?: string; session?: string } | { task: string; session: string };

/** What a session's agent is doing, as Claude Code says: at work, between turns, or not running; null when it does not say. */
export type State = "working" | "idle" | "closed" | null;

/** An open sticky, as the tab strip shows it. */
type Rect = { x: number; y: number; width: number; height: number };
/** One fold or unfold, as the film plays it (electron/main.cjs: roll). */
export type Film = { img: string; win: Rect; a: Rect; b: Rect; chipA: Rect; chipB: Rect; faceA: string | null; faceB: string | null; ms: number };

export type Tab = { ws: string; title: string };

/** Whether a chat can open: Claude Code here, and signed in; with the commands that fix each. */
export type Preflight = { installed: boolean; signedIn: boolean; install: string; signin: string };

/** A newer Bedrock: downloading (`percent` so far) or `ready` to restart into. */
export type Update = { version: string; ready: boolean; percent: number };

declare global {
  interface Window {
    v2?: Bridge;
  }
}

/** How to open a task's terminal: resume `id`, fork `fork` into `id`, or start `id` empty. */
export type Open = { id: string; fork?: string; near?: string };
export type Choice = { action: "task" | "artifact" | "connect" | "solid" | "fork" | "toggle" | "detach" | "rename" | "delete" } | { action: "plug"; id: string };

export type Store = {
  load(): Promise<{ doc: Doc; layout: Layout; links: Links; sessions: Sessions }>;
  save(doc: Doc): void;
  saveGraph(layout: Layout, links: Links, sessions: Sessions): void;
  /** Context in use, in tokens, per session id (null: no such session on this machine). */
  contexts(ids: string[]): Promise<Record<string, number | null>>;
  onContext(fn: (id: string, tokens: number | null, live: boolean) => void): void;
  open(how: Open): void;
  menu(opts: { has: boolean; done: boolean; current?: string; plug?: boolean; artifacts?: boolean; graph?: boolean }): Promise<Choice | null>;
};

/** graph.json is `{ positions, links, sessions }`; older ones were the positions alone. */
const graphFile = (text: string | null): { layout: Layout; links: Links; sessions: Sessions } | null => {
  try {
    if (!text) return null;
    const o = JSON.parse(text);
    if (o && typeof o === "object" && "positions" in o) return { layout: o.positions ?? {}, links: o.links ?? [], sessions: o.sessions ?? {} };
    return { layout: o as Layout, links: [], sessions: {} };
  } catch {
    return null;
  }
};

const browserBridge = (): Bridge => {
  const get = (k: string): string | null => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  };
  const set = (k: string, v: string): void => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* private window: nothing persists */
    }
  };
  return {
    load: async () => ({ text: get("v2.sticky"), layout: get("v2.layout") }),
    saveText: async (t) => set("v2.sticky", t),
    saveLayout: async (t) => set("v2.layout", t),
  };
};

export function createStore(): Store {
  const bridge = window.v2 ?? browserBridge();
  const store: Store = {
    async load() {
      const r = await bridge.load();
      const text = r.text ?? SEED;
      const { doc, legacy } = parse(text);
      const saved = graphFile(r.layout);
      const links = [...(saved?.links ?? (r.text === null ? SEED_LINKS : [])), ...legacy];
      const seen = new Set<string>();
      const unique = links.filter(([a, b]) => {
        const k = `${key(a)}>${key(b)}`;
        return !seen.has(k) && !!seen.add(k);
      });
      const layout = saved?.layout ?? {};
      const sessions = saved?.sessions ?? {};
      // Old markup (links in the text, sublist headings) is rewritten plain, once.
      if (serialize(doc) !== r.text) store.save(doc);
      if (legacy.length || !saved || !r.layout?.includes('"positions"')) store.saveGraph(layout, unique, sessions);
      return { doc, layout, links: unique, sessions };
    },
    save: (doc) => void bridge.saveText(serialize(doc)),
    saveGraph: (layout, links, sessions) => void bridge.saveLayout(JSON.stringify({ positions: layout, links, sessions }, null, 2)),
    contexts: async (ids) => (bridge.contexts ? bridge.contexts(ids) : Object.fromEntries(ids.map((id) => [id, null]))),
    onContext: (fn) => bridge.onContext?.(fn),
    open: (how) => void bridge.open?.(how),
    // Without the app (a plain browser) the only thing a right-click can do is done/not done.
    menu: async (opts) => (bridge.menu ? bridge.menu(opts) : { action: "toggle" }),
  };
  return store;
}
