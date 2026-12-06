// The v2 shell: one window holding a sticky per open workspace, each a tab, and the menu-bar
// icon that lists them. A workspace is one checklist file in ROOT; its graph sits in .notes.
const { app, BrowserWindow, WebContentsView, ipcMain, Menu, Tray, nativeImage, screen, dialog } = require("electron");
const { execFile } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs/promises");
const os = require("node:os");

const ROOT = process.env.BEDROCK_V2_ROOT || path.join(os.homedir(), "Documents", "bedrock-v2");
const NOTES = path.join(ROOT, ".notes");
/** The workspaces open now (their tabs, and which was in front last): reopened as they were at launch. */
const OPEN = path.join(NOTES, "open.json");

const stickyFile = (ws) => path.join(ROOT, `${ws}.md`);
// The first sticky keeps the graph file it always had (v2 proportions: the old spread-out
// layout.json is left behind on purpose); every other one has its own.
const graphFile = (ws) => path.join(NOTES, ws === "sticky" ? "graph.json" : `${ws}.graph.json`);

const read = (file) => fs.readFile(file, "utf8").catch(() => null);

// Writes to one file go one after another, each through a temp file.
const queues = new Map();
function write(file, text) {
  const next = (queues.get(file) || Promise.resolve()).then(async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + ".tmp";
    await fs.writeFile(tmp, text, "utf8");
    await fs.rename(tmp, file);
  });
  queues.set(file, next.catch(() => {}));
  return next;
}

/** Every workspace on disk, by file name, with the title its heading gives it. */
async function workspaces() {
  const out = [];
  for (const f of (await fs.readdir(ROOT).catch(() => [])).sort()) {
    if (!f.endsWith(".md")) continue;
    const ws = f.slice(0, -3);
    const h = /^#\s+(.+)$/m.exec((await read(stickyFile(ws))) || "");
    out.push({ ws, title: h ? h[1].trim() : ws });
  }
  return out;
}

ipcMain.handle("v2-load", async (e) => {
  const ws = wsOf(e);
  return { text: await read(stickyFile(ws)), layout: await read(graphFile(ws)) };
});
ipcMain.handle("v2-save-text", (e, text) => write(stickyFile(wsOf(e)), text));
ipcMain.handle("v2-save-layout", (e, text) => write(graphFile(wsOf(e)), text));

// Each sticky's folder: where its new Claude sessions start. One map, workspace → path.
const FOLDERS = path.join(NOTES, "folders.json");
const folders = async () => JSON.parse((await read(FOLDERS)) || "{}");
const folderOf = async (ws) => {
  const dir = (await folders())[ws];
  return dir && (await fs.stat(dir).catch(() => null))?.isDirectory() ? dir : null;
};
ipcMain.handle("v2-folder", (e) => folderOf(wsOf(e)));
ipcMain.handle("v2-pick-folder", async (e) => {
  const ws = wsOf(e);
  const now = await folderOf(ws);
  const r = await dialog.showOpenDialog(shell, {
    properties: ["openDirectory", "createDirectory"],
    defaultPath: now || os.homedir(),
    buttonLabel: "Use Folder",
  });
  if (r.canceled || !r.filePaths[0]) return now;
  await write(FOLDERS, JSON.stringify({ ...(await folders()), [ws]: r.filePaths[0] }, null, 2));
  return r.filePaths[0];
});

// Claude Code sessions: each is ~/.claude/projects/<cwd slug>/<id>.jsonl. A task's ring is
// coloured by how full its session's context is: the last main-thread reply's input tokens.
const PROJECTS = path.join(os.homedir(), ".claude", "projects");
const found = new Map();
async function sessionFile(id) {
  if (found.has(id)) return found.get(id);
  for (const dir of await fs.readdir(PROJECTS).catch(() => [])) {
    const file = path.join(PROJECTS, dir, `${id}.jsonl`);
    if (await fs.stat(file).then(() => true, () => false)) {
      found.set(id, file);
      return file;
    }
  }
  return null;
}

/** Tokens in context after the session's last reply, read off the file's tail. */
async function contextOf(file) {
  const fh = await fs.open(file, "r").catch(() => null);
  if (!fh) return null;
  try {
    const { size } = await fh.stat();
    for (let span = 256 * 1024; ; span *= 4) {
      const from = Math.max(0, size - span);
      const buf = Buffer.alloc(size - from);
      await fh.read(buf, 0, buf.length, from);
      const lines = buf.toString("utf8").split("\n");
      for (let i = lines.length - 1; i >= (from ? 1 : 0); i--) {
        if (!lines[i].includes('"usage"')) continue;
        try {
          const d = JSON.parse(lines[i]);
          if (d.type !== "assistant" || d.isSidechain) continue;
          const u = d.message?.usage;
          if (u) return (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        } catch {
          /* a line cut by the window's start */
        }
      }
      if (!from) return 0;
    }
  } finally {
    await fh.close();
  }
}

const watched = new Map();
/** A session not on disk yet (just opened) is looked for again for a while, then watched. */
function lookLater(e, id, tries = 60) {
  setTimeout(async () => {
    const file = await sessionFile(id);
    if (!file) return tries > 1 && lookLater(e, id, tries - 1);
    if (!e.sender.isDestroyed()) e.sender.send("v2-context", id, await contextOf(file));
    watch(e, id, file);
  }, 3000);
}
function watch(e, id, file) {
  if (watched.has(id)) return;
  let timer = null;
  const w = require("node:fs").watch(file, () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!e.sender.isDestroyed()) e.sender.send("v2-context", id, await contextOf(file));
    }, 300);
  });
  watched.set(id, w);
}
ipcMain.handle("v2-contexts", async (e, ids) => {
  const out = {};
  for (const id of ids) {
    const file = await sessionFile(id);
    out[id] = file ? await contextOf(file) : null;
    if (file) watch(e, id, file);
    else lookLater(e, id);
  }
  return out;
});

/** The folder a session ran in, and its first prompt: both near the top of its file. */
async function headOf(file) {
  const fh = await fs.open(file, "r").catch(() => null);
  if (!fh) return {};
  try {
    const buf = Buffer.alloc(128 * 1024);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    let cwd = null;
    let prompt = null;
    for (const line of buf.subarray(0, bytesRead).toString("utf8").split("\n")) {
      try {
        const d = JSON.parse(line);
        cwd = cwd || d.cwd;
        if (!prompt && d.type === "user" && !d.isMeta && !d.isSidechain) {
          let c = d.message?.content;
          if (Array.isArray(c)) c = c.map((x) => x?.text || "").join(" ");
          if (typeof c === "string" && c.trim() && !c.startsWith("<")) prompt = c.replace(/\s+/g, " ").trim();
        }
        if (cwd && prompt) break;
      } catch {
        /* the cut last line */
      }
    }
    return { cwd, prompt };
  } finally {
    await fh.close();
  }
}

// Terminals: Terminal.app, one tab per session. A session already running in a tab is
// brought forward instead of being started twice; Claude Code titles its own tab, so the tab
// is found by its process, not by a title (and some Terminal windows have no tabs: the try).
const osa = (script) =>
  new Promise((resolve) => execFile("osascript", ["-e", script], (err, out) => resolve(err ? "" : out.trim())));
const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const as = (s) => `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
/**
 * The session a claude command line runs: its `--session-id`, else what it resumes. A fork
 * (`--resume parent --fork-session --session-id child`) runs the child, never the parent.
 */
const ownSession = (line) => {
  const args = line.trim().split(/\s+/);
  const after = (...flags) => {
    const i = args.findIndex((a) => flags.includes(a));
    return i >= 0 ? args[i + 1] : undefined;
  };
  return after("--session-id") || after("--resume", "-r");
};
/** The terminal a session is already running in: the claude process that runs that session. */
const ttyOf = (id) =>
  new Promise((resolve) =>
    execFile("ps", ["-A", "-o", "tty=,command="], (err, out) => {
      const line = err ? null : out.split("\n").find((l) => /\bclaude\b/.test(l) && ownSession(l) === id);
      const tty = line?.trim().split(/\s+/)[0];
      resolve(tty && tty !== "??" ? `/dev/${tty}` : null);
    }),
  );

ipcMain.handle("v2-open", async (e, how) => {
  // Already running: its tab is brought forward rather than a second claude started on it.
  const tty = await ttyOf(how.id);
  if (tty) {
    await osa(`tell application "Terminal"
  repeat with w in windows
    try
      repeat with t in tabs of w
        if tty of t is ${as(tty)} then
          set selected of t to true
          set index of w to 1
          activate
          return
        end if
      end repeat
    end try
  end repeat
end tell`);
    return;
  }
  const from = how.fork || how.id;
  const file = await sessionFile(from);
  // A session that exists resumes where it ran; a new one starts in the sticky's folder, else
  // where its parent's did (`near`), else in the home folder.
  const folder = file ? null : await folderOf(wsOf(e));
  const nearFile = !file && !folder && how.near ? await sessionFile(how.near) : null;
  const cwd = (file && (await headOf(file)).cwd) || folder || (nearFile && (await headOf(nearFile)).cwd) || os.homedir();
  const claude = how.fork
    ? `claude --resume ${sh(how.fork)} --fork-session --session-id ${sh(how.id)}`
    : file
      ? `claude --resume ${sh(how.id)}`
      : `claude --session-id ${sh(how.id)}`;
  await osa(`tell application "Terminal"
  activate
  do script ${as(`cd ${sh(cwd)} && ${claude}`)}
end tell`);
});

/**
 * One task linked into another: the session linked into is told, in one line, where the other
 * task's session is, to remember and not act on. Open in a Terminal tab, the line is typed into
 * that tab, so the chat on screen has it; not open, it is sent to the session in the background.
 * Resolves to how it went: "typed", "sent", or null (one of the two sessions was never run).
 */
ipcMain.handle("v2-hint", async (_e, { to, from, about }) => {
  const [mine, theirs] = [await sessionFile(to), await sessionFile(from)];
  if (!mine || !theirs || to === from) return null;
  const name = String(about).replace(/\s+/g, " ").trim();
  const note = `For later, about the task "${name}": its Claude session is ${from}, transcript at ${theirs}. Just remember this and do not look into it now; read that transcript only when you need its context.`;
  const tty = await ttyOf(to);
  if (tty) {
    const done = await osa(`tell application "Terminal"
  repeat with w in windows
    try
      repeat with t in tabs of w
        if tty of t is ${as(tty)} then
          do script ${as(note)} in t
          -- Claude takes the line as pasted text; a Return of its own sends it.
          delay 0.5
          do script "" in t
          return "typed"
        end if
      end repeat
    end try
  end repeat
end tell`);
    if (done === "typed") return "typed";
  }
  const cwd = (await headOf(mine)).cwd || os.homedir();
  // Through a login shell, so `claude` is found however the app was started.
  return new Promise((resolve) =>
    execFile("/bin/zsh", ["-lc", `cd ${sh(cwd)} && claude -p --resume ${sh(to)} ${sh(note)}`], { timeout: 180000 }, (err) => resolve(err ? null : "sent")),
  );
});

/** Claude Code's folder for a working directory: every character but letters and digits a dash. */
const projectDir = (cwd) => path.join(PROJECTS, cwd.replace(/[^a-zA-Z0-9]/g, "-"));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/;
const ago = (ms) => {
  const m = Math.round((Date.now() - ms) / 60000);
  return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};
/** The latest sessions to plug a task into: the sticky's folder's, else any; newest first. */
async function recentSessions(ws, current) {
  const folder = await folderOf(ws);
  const dirs = folder ? [projectDir(folder)] : (await fs.readdir(PROJECTS).catch(() => [])).map((d) => path.join(PROJECTS, d));
  const files = [];
  for (const dir of dirs)
    for (const f of await fs.readdir(dir).catch(() => [])) {
      if (!UUID.test(f) || f.startsWith(current || "\0")) continue;
      const st = await fs.stat(path.join(dir, f)).catch(() => null);
      if (st) files.push({ file: path.join(dir, f), id: f.slice(0, -6), at: st.mtimeMs });
    }
  files.sort((a, b) => b.at - a.at);
  const out = [];
  for (const f of files) {
    if (out.length >= 15) break;
    const { cwd, prompt } = await headOf(f.file);
    if (!prompt) continue; // opened and left empty
    const label = prompt.length > 60 ? prompt.slice(0, 59) + "…" : prompt;
    out.push({ id: f.id, label, sub: folder || !cwd ? ago(f.at) : `${path.basename(cwd)} · ${ago(f.at)}` });
  }
  return out;
}

/** A node's right-click menu; resolves to what was chosen, or null. */
// Opening a session is a click on the node; here: a task on the same session, a fork of it, done.
ipcMain.handle("v2-menu", async (e, opts) => {
  const recent = await recentSessions(wsOf(e), opts.current);
  return new Promise((resolve) => {
    let chosen = null;
    const pick = (v) => () => (chosen = v);
    const plug = recent.length
      ? recent.map((r) => ({ label: r.label, sublabel: r.sub, click: pick({ action: "plug", id: r.id }) }))
      : [{ label: "No sessions yet", enabled: false }];
    // The graph's wheel has the rest: from it comes only the list of sessions to plug into.
    const menu = Menu.buildFromTemplate(opts.plug ? plug : [
      { label: "New task", click: pick({ action: "task" }) },
      { label: "Fork", enabled: !!opts.has, click: pick({ action: "fork" }) },
      { label: "Plug in", submenu: plug },
      { label: "New session", enabled: !!opts.has, click: pick({ action: "detach" }) },
      { type: "separator" },
      { label: opts.done ? "Mark not done" : "Mark done", click: pick({ action: "toggle" }) },
      { label: "Rename", click: pick({ action: "rename" }) },
      { label: "Delete", click: pick({ action: "delete" }) },
    ]);
    menu.popup({ window: shell, callback: () => setTimeout(() => resolve(chosen), 0) });
  });
});

let tray = null;
let quitting = false;

/**
 * ONE window. Each open sticky is a view inside it, and a tab on every page's tab strip: the
 * front one fills the window, the others are out of sight until their tab is clicked.
 */
let shell = null;
/** The open stickies, in tab order: workspace → { ws, view, wide, target, home, size }. */
const open = new Map();
const byContents = new Map();
const wsOf = (e) => byContents.get(e.sender.id)?.ws ?? "sticky";
const stateOf = (e) => byContents.get(e.sender.id);

/** Open workspaces, the front one first, then the ones shown before it. */
let stack = [];
/** The window's top-left corner while the front sticky is a card (not while it is a graph). */
let anchor = null;

function defaultAnchor() {
  const area = screen.getPrimaryDisplay().workArea;
  return { x: area.x + area.width - 340, y: area.y + 40 };
}

const front = () => open.get(stack[0]);

/** The window's place on screen: the front card hanging from `anchor`, or its graph's own rectangle. */
function frontRect() {
  const top = front();
  if (top.wide && top.rect) return top.rect;
  if (!anchor) anchor = defaultAnchor();
  const area = screen.getDisplayNearestPoint(anchor).workArea;
  const x = Math.max(area.x, Math.min(anchor.x, area.x + area.width - top.size.width));
  const y = Math.max(area.y, Math.min(anchor.y, area.y + area.height - 60));
  anchor = { x, y };
  return { x, y, width: top.size.width, height: top.size.height };
}

/** The bounds we set last: a move or resize that isn't ours is the user's. */
let ours = null;
function setWin(b) {
  ours = b;
  shell.setBounds(b);
}

/** The window round the front sticky, which fills it; the page is told where its corner is on screen (the morph flies in screen space). */
function apply() {
  const st = front();
  const win = frontRect();
  setWin(win);
  st.view.setBounds({ x: 0, y: 0, width: win.width, height: win.height });
  if (st.view.webContents.isDestroyed()) return;
  if (st.origin && st.origin.x === win.x && st.origin.y === win.y) return;
  st.origin = { x: win.x, y: win.y };
  st.view.webContents.send("v2-origin", st.origin);
}

/** Which morph is running; a newer one takes over from wherever things are. */
let glide = 0;
let running = false;
let shown = null;

/** The front sticky's view on top and filling the window; the rest out of sight, each at the size it wants. */
function layout() {
  if (!shell || shell.isDestroyed() || !stack.length) return;
  const top = front();
  for (const st of open.values()) {
    if (st === top) continue;
    st.view.setVisible(false);
    st.view.setBounds({ x: 0, y: 0, ...st.size });
  }
  top.view.setVisible(true);
  if (shown !== top) {
    shown = top;
    shell.contentView.addChildView(top.view);
  }
  // A morph under way lands on the new size by itself.
  if (!running) apply();
}

/** Every page draws the same tab strip: the open stickies by title, its own the selected one. */
async function tabs() {
  const titles = new Map((await workspaces()).map((w) => [w.ws, w.title]));
  const list = [...open.keys()].map((ws) => ({ ws, title: titles.get(ws) || ws }));
  for (const st of open.values()) if (!st.view.webContents.isDestroyed()) st.view.webContents.send("v2-tabs", list, st.ws);
  return list;
}

/**
 * The front card into the graph and back: its rectangle moves a step every few milliseconds
 * (not macOS's animation, which slides the frame while the page has already jumped). Each
 * step the page lays out to the frame it is in.
 */
function morphTo(st, to, ms = 460) {
  const from = { ...frontRect() };
  const start = Date.now();
  const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);
  const id = ++glide;
  running = true;
  st.wide = true;
  return new Promise((resolve) => {
    const step = () => {
      if (id !== glide || !shell || shell.isDestroyed() || !open.has(st.ws)) return resolve();
      const k = Math.min(1, (Date.now() - start) / ms);
      const e = ease(k);
      const lerp = (a, b) => Math.round(a + (b - a) * e);
      st.rect = { x: lerp(from.x, to.x), y: lerp(from.y, to.y), width: lerp(from.width, to.width), height: lerp(from.height, to.height) };
      apply();
      if (k < 1) setTimeout(step, 8);
      else {
        running = false;
        resolve();
      }
    };
    step();
  });
}

// Sticky: the front view is exactly the card, and follows its height as tasks come and go.
// Behind it, a sticky only remembers the size it wants.
ipcMain.handle("v2-fit", (e, w, h) => {
  const st = stateOf(e);
  if (!st) return;
  st.size = { width: Math.ceil(w), height: Math.ceil(h) };
  if (!st.wide) layout();
});

// Asked once the page is listening (what was sent before then is lost).
ipcMain.handle("v2-tabs", async (e) => {
  const st = stateOf(e);
  if (st?.origin) e.sender.send("v2-origin", st.origin);
  return [await tabs(), st?.ws];
});

/** A front sticky open as a graph folds back into its card first. */
async function foldFront() {
  const top = front();
  if (!top?.wide) return;
  // (A graph still opening can't fold yet: then it just waits a moment and the tab changes anyway.)
  const back = new Promise((r) => {
    top.folded = r;
    setTimeout(r, 1500);
  });
  top.view.webContents.send("v2-mode", "sticky");
  await back;
}

// A click on a tab, its ×, and the + at the strip's end.
ipcMain.handle("v2-show", async (_e, ws) => {
  if (!open.has(ws) || stack[0] === ws) return;
  await foldFront();
  toFront(ws);
  front()?.view.webContents.focus();
});
// A tab's ×, or (with no name) the red button of the sticky that asks.
ipcMain.handle("v2-close", (e, ws) => closeSticky(ws ?? wsOf(e)));
ipcMain.handle("v2-create", async () => {
  await foldFront();
  await create();
});

/** A sticky to the front: its tab selected. */
function toFront(ws) {
  if (stack[0] === ws || front()?.wide) return;
  stack = [ws, ...stack.filter((w) => w !== ws)];
  remember();
  layout();
}

/**
 * Where the graph opens: from the card, towards the middle of the screen; back, it closes
 * onto the card at home.
 */
ipcMain.handle("v2-plan", (e, w, h) => {
  const st = stateOf(e);
  if (!st || stack[0] !== st.ws) return null;
  st.home = frontRect();
  const area = screen.getDisplayMatching(st.home).workArea;
  // As big as the graph asks for — packed round its nodes — up to most of the screen.
  const width = Math.round(Math.min(w, area.width * 0.9));
  const height = Math.round(Math.min(h, area.height * 0.9));
  // The card's corner farthest from the screen's centre stays put; the graph grows from it
  // towards the centre (and, short of room, glides back onto the screen).
  const h0 = st.home;
  const right = h0.x + h0.width / 2 > area.x + area.width / 2;
  const below = h0.y + h0.height / 2 > area.y + area.height / 2;
  const fit = (at, size, lo, hi) => Math.max(lo, Math.min(at, hi - size));
  st.target = {
    x: fit(right ? h0.x + h0.width - width : h0.x, width, area.x, area.x + area.width),
    y: fit(below ? h0.y + h0.height - height : h0.y, height, area.y, area.y + area.height),
    width,
    height,
  };
  return { target: st.target, home: { x: st.home.x, y: st.home.y } };
});

ipcMain.handle("v2-grow", async (e) => {
  const st = stateOf(e);
  if (!st?.target) return;
  await morphTo(st, st.target);
  if (shell && !shell.isDestroyed() && front() === st) shell.setResizable(true);
});

// Back: the graph closes onto the card and carries it home.
ipcMain.handle("v2-shrink", async (e, w, h) => {
  const st = stateOf(e);
  if (!st?.home) return;
  shell?.setResizable(false);
  await morphTo(st, { x: st.home.x, y: st.home.y, width: Math.ceil(w), height: Math.ceil(h) });
  st.size = { width: Math.ceil(w), height: Math.ceil(h) };
  st.wide = false;
  st.rect = null;
  anchor = { x: st.home.x, y: st.home.y };
  layout();
  st.folded?.();
  st.folded = null;
});

/**
 * The menu-bar glyph: Bedrock's graph from the app icon (build/icon.svg) — two hubs, four
 * leaves. Drawn here pixel by pixel as a template image (black + alpha) so macOS tints it
 * for light and dark menu bars.
 */
function trayIcon() {
  const scale = 2;
  const size = 16 * scale;
  // The icon's own coordinates, fitted into the 16pt square.
  const fit = (v) => 0.5 + ((v - 250) * 15) / 524;
  const node = (x, y, r) => [fit(x), fit(y), Math.max(1.3, (r * 15) / 524)];
  const n = [node(298, 298, 48), node(472, 442, 90), node(726, 372, 48), node(298, 610, 48), node(683, 646, 90), node(458, 726, 48)];
  const lines = [
    [n[0], n[1]],
    [n[1], n[2]],
    [n[1], n[3]],
    [n[1], n[4]],
    [n[4], n[5]],
  ];
  const segment = (px, py, [ax, ay], [bx, by]) => {
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
  };
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = (x + 0.5) / scale;
      const py = (y + 0.5) / scale;
      let cover = 0;
      for (const [cx, cy, r] of n) cover = Math.max(cover, r - Math.hypot(px - cx, py - cy));
      for (const [a, b] of lines) cover = Math.max(cover, 0.5 - segment(px, py, a, b));
      buf[(y * size + x) * 4 + 3] = Math.round(Math.max(0, Math.min(1, cover * scale)) * 255);
    }
  }
  const image = nativeImage.createFromBuffer(buf, { width: size, height: size, scaleFactor: scale });
  image.setTemplateImage(true);
  return image;
}

const remember = () => write(OPEN, JSON.stringify({ stack, anchor, tabs: [...open.keys()] }));

/** Brings a workspace forward, opening it in a new tab if it isn't open. */
function show(ws) {
  if (open.has(ws)) toFront(ws);
  else createView(ws);
  // Folded away by the yellow light: the menu-bar list brings it back.
  if (shell?.isMinimized()) shell.restore();
  shell?.show();
  front()?.view.webContents.focus();
  app.focus({ steal: true });
}

/** A new, empty workspace: `sticky 2.md`, `sticky 3.md`, … titled for the menu. */
async function create() {
  const names = new Set((await workspaces()).map((w) => w.ws));
  let n = 2;
  while (names.has(`sticky ${n}`)) n++;
  const ws = `sticky ${n}`;
  await write(stickyFile(ws), `# ${ws}\n`);
  show(ws);
}

// Settings: the colours every sticky is drawn in, one file for them all.
const SETTINGS = path.join(NOTES, "settings.json");
const DEFAULTS = { bg: "#f5f5f4", node: "#9a9a9e" };
const hex = (v, d) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : d);
async function settings() {
  let saved = {};
  try {
    saved = JSON.parse((await read(SETTINGS)) || "{}");
  } catch {}
  return { bg: hex(saved.bg, DEFAULTS.bg), node: hex(saved.node, DEFAULTS.node) };
}
ipcMain.handle("v2-settings", () => settings());
ipcMain.handle("v2-set-settings", async (_e, next) => {
  const s = { bg: hex(next?.bg, DEFAULTS.bg), node: hex(next?.node, DEFAULTS.node) };
  for (const st of byContents.values()) st.view.webContents.send("v2-settings", s);
  await write(SETTINGS, JSON.stringify(s, null, 2));
});

let settingsWin = null;
/** The settings window: the same page, opened on its settings. */
function openSettings() {
  if (settingsWin) return settingsWin.focus();
  settingsWin = new BrowserWindow({
    width: 240,
    height: 118,
    title: "Settings",
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: "#ffffff",
    webPreferences: { preload: path.join(__dirname, "preload.cjs") },
  });
  settingsWin.on("closed", () => (settingsWin = null));
  const dev = process.env.VITE_DEV_SERVER_URL;
  if (dev) settingsWin.loadURL(`${dev}#settings`);
  else settingsWin.loadFile(path.join(__dirname, "..", "dist", "index.html"), { hash: "settings" });
}

/** The menu-bar icon does it all: every workspace (open ones ticked), a new one, settings, quit. */
async function trayMenu() {
  const list = await workspaces();
  if (!list.length) list.push({ ws: "sticky", title: "sticky" });
  return Menu.buildFromTemplate([
    ...list.map(({ ws, title }) => ({ label: title, type: "checkbox", checked: open.has(ws), click: () => show(ws) })),
    { type: "separator" },
    { label: "New sticky", click: () => create() },
    {
      label: "Close all",
      enabled: open.size > 0,
      click: () => {
        for (const ws of [...stack]) closeSticky(ws);
      },
    },
    { type: "separator" },
    { label: "Settings…", click: () => openSettings() },
    { label: "Quit Bedrock", click: () => app.quit() },
  ]);
}

function createTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip("Bedrock");
  const pop = async () => tray.popUpContextMenu(await trayMenu());
  tray.on("click", pop);
  tray.on("right-click", pop);
}

/** The one window, made when the first sticky opens. */
function createShell() {
  if (!anchor) anchor = defaultAnchor();
  shell = new BrowserWindow({
    width: 300,
    height: 340,
    ...anchor,
    // Square corners: macOS only gives them to a window without its own frame. The page's red button closes its sticky (v2-close).
    frame: false,
    roundedCorners: false,
    // The chrome's grey: what shows in window area no view has painted yet.
    backgroundColor: "#ececec",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
  });
  // Dragged by its title bar. In the graph it can also be resized.
  const moved = () => {
    const b = shell.getBounds();
    if (running || (ours && b.x === ours.x && b.y === ours.y && b.width === ours.width && b.height === ours.height)) return;
    ours = b;
    const top = front();
    if (top?.wide) top.rect = { ...b };
    else anchor = { x: b.x, y: b.y };
    layout();
    clearTimeout(shell.settle);
    shell.settle = setTimeout(remember, 250);
  };
  shell.on("move", moved);
  shell.on("resize", moved);
  shell.on("focus", () => front()?.view.webContents.focus());
  // The red light closes the front sticky, not the others.
  shell.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    if (stack.length) closeSticky(stack[0]);
  });
}

/** Closing a sticky takes its tab away; it stays in the menu to open again. */
function closeSticky(ws) {
  const st = open.get(ws);
  if (!st) return;
  const wasFront = stack[0] === ws;
  open.delete(ws);
  stack = stack.filter((w) => w !== ws);
  byContents.delete(st.id);
  shell.contentView.removeChildView(st.view);
  st.view.webContents.close();
  if (shown === st) shown = null;
  remember();
  if (!stack.length) {
    shell.destroy();
    shell = null;
    return;
  }
  // Closed while open as a graph: the next one comes back as a card, where this one's was.
  if (wasFront && st.wide) shell.setResizable(false);
  layout();
  tabs();
  front()?.view.webContents.focus();
}

/** Opens a sticky in a new tab; `top`: in front (else behind the others, as when reopening them at launch). */
function createView(ws, top = true) {
  if (!shell) createShell();
  const view = new WebContentsView({ webPreferences: { preload: path.join(__dirname, "preload.cjs") } });
  view.setBackgroundColor("#ececec");
  const id = view.webContents.id;
  const st = { ws, view, id, wide: false, target: null, home: null, size: { width: 300, height: 340 } };
  open.set(ws, st);
  byContents.set(id, st);
  // A sticky added while the front one is a graph waits behind it.
  stack = top && !front()?.wide ? [ws, ...stack.filter((w) => w !== ws)] : [...stack.filter((w) => w !== ws), ws];
  remember();
  shell.contentView.addChildView(view);
  shown = null;
  layout();
  tabs();
  view.webContents.once("did-finish-load", () => {
    if (shell && !shell.isVisible()) shell.show();
    if (stack[0] === ws) view.webContents.focus();
  });
  const dev = process.env.VITE_DEV_SERVER_URL;
  if (dev) view.webContents.loadURL(dev);
  else view.webContents.loadFile(path.join(__dirname, "..", "dist", "index.html"));
}

app.on("before-quit", () => (quitting = true));
// Every sticky closed is not a quit: the menu-bar icon stays.
app.on("window-all-closed", () => {});

// One Bedrock at a time: opening it again brings the window forward.
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on("second-instance", () => {
  if (!open.size) return show("sticky");
  shell.show();
  shell.focus();
  app.focus({ steal: true });
});

app.whenReady().then(async () => {
  app.dock?.hide();
  createTray();
  let last = [];
  let order = [];
  try {
    const saved = JSON.parse((await read(OPEN)) || "[]");
    // Older files hold just the list of open workspaces.
    last = Array.isArray(saved) ? saved : saved.stack || [];
    if (saved.anchor) anchor = saved.anchor;
    order = saved.tabs || [];
  } catch {
    /* unreadable: start with the first sticky */
  }
  const there = new Set((await workspaces()).map((w) => w.ws));
  const reopen = last.filter((ws) => there.has(ws));
  // The tabs in the order they stood in, and the one that was in front in front again.
  const inOrder = [...order.filter((ws) => reopen.includes(ws)), ...reopen.filter((ws) => !order.includes(ws))];
  for (const ws of inOrder.length ? inOrder : ["sticky"]) createView(ws, false);
  if (reopen.length) {
    stack = reopen;
    remember();
    layout();
  }
});
