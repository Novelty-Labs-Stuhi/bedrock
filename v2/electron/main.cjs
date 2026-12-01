// The v2 shell: one window, one sticky, two files on disk.
const { app, BrowserWindow, ipcMain, Menu, Tray, nativeImage, screen } = require("electron");
const { execFile } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs/promises");
const os = require("node:os");

const ROOT = process.env.BEDROCK_V2_ROOT || path.join(os.homedir(), "Documents", "bedrock-v2");
const STICKY = path.join(ROOT, "sticky.md");
// v2 proportions: the old spread-out layout.json is left behind on purpose.
const LAYOUT = path.join(ROOT, ".notes", "graph.json");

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

ipcMain.handle("v2-load", async () => ({ text: await read(STICKY), layout: await read(LAYOUT) }));
ipcMain.handle("v2-save-text", (_e, text) => write(STICKY, text));
ipcMain.handle("v2-save-layout", (_e, text) => write(LAYOUT, text));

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

/** The most recent sessions on this machine, newest first — what "plug in" offers. */
async function recentSessions(n = 15) {
  const all = [];
  for (const dir of await fs.readdir(PROJECTS).catch(() => [])) {
    for (const f of await fs.readdir(path.join(PROJECTS, dir)).catch(() => [])) {
      if (!f.endsWith(".jsonl")) continue;
      const file = path.join(PROJECTS, dir, f);
      const st = await fs.stat(file).catch(() => null);
      if (st) all.push({ id: f.slice(0, -6), file, mtime: st.mtimeMs });
    }
  }
  all.sort((a, b) => b.mtime - a.mtime);
  const out = [];
  for (const s of all.slice(0, n)) {
    found.set(s.id, s.file);
    const head = await headOf(s.file);
    out.push({ ...s, ...head, tokens: await contextOf(s.file) });
  }
  return out;
}

// Terminals: Terminal.app, one tab per session. A session already running in a tab is
// brought forward instead of being started twice; Claude Code titles its own tab, so the tab
// is found by its process, not by a title (and some Terminal windows have no tabs: the try).
const osa = (script) =>
  new Promise((resolve) => execFile("osascript", ["-e", script], (err, out) => resolve(err ? "" : out.trim())));
const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const as = (s) => `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
/** The terminal a session is already running in: the claude process with its id on the command line. */
const ttyOf = (id) =>
  new Promise((resolve) =>
    execFile("ps", ["-A", "-o", "tty=,command="], (err, out) => {
      const line = err ? null : out.split("\n").find((l) => /\bclaude\b/.test(l) && l.includes(id));
      const tty = line?.trim().split(/\s+/)[0];
      resolve(tty && tty !== "??" ? `/dev/${tty}` : null);
    }),
  );

ipcMain.handle("v2-open", async (_e, how) => {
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
  // A new session runs where its parent's did (`near`), else in the home folder.
  const nearFile = !file && how.near ? await sessionFile(how.near) : null;
  const cwd = (file && (await headOf(file)).cwd) || (nearFile && (await headOf(nearFile)).cwd) || os.homedir();
  const claude = how.fork
    ? `claude --resume ${sh(how.fork)} --fork-session --session-id ${sh(how.id)}`
    : file
      ? `claude --resume ${sh(how.id)}`
      : `claude --session-id ${sh(how.id)}${how.prompt ? " " + sh(how.prompt) : ""}`;
  await osa(`tell application "Terminal"
  activate
  do script ${as(`cd ${sh(cwd)} && ${claude}`)}
end tell`);
});

const age = (ms) => {
  const m = Math.round((Date.now() - ms) / 60000);
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};

/** A node's right-click menu; resolves to what was chosen, or null. */
ipcMain.handle("v2-menu", async (_e, opts) => {
  const recent = await recentSessions();
  return new Promise((resolve) => {
    let chosen = null;
    const pick = (v) => () => (chosen = v);
    const menu = Menu.buildFromTemplate([
      { label: opts.has ? "Open session" : "New session", click: pick({ action: opts.has ? "open" : "new" }) },
      ...(opts.has ? [{ label: "New session", click: pick({ action: "new" }) }] : []),
      { label: "Fork session", enabled: !!opts.has, click: pick({ action: "fork" }) },
      {
        label: "Plug in",
        submenu: recent.length
          ? recent.map((s) => ({
              label: `${(s.prompt || "(no prompt)").slice(0, 48)}${(s.prompt || "").length > 48 ? "…" : ""}  ·  ${s.tokens == null ? "–" : Math.round(s.tokens / 1000) + "k"}  ·  ${path.basename(s.cwd || "")}  ·  ${age(s.mtime)}`,
              type: "checkbox",
              checked: s.id === opts.current,
              click: pick({ action: "plug", id: s.id }),
            }))
          : [{ label: "No sessions found", enabled: false }],
      },
      ...(opts.has ? [{ label: "Unplug", click: pick({ action: "unplug" }) }] : []),
      { type: "separator" },
      { label: opts.done ? "Mark not done" : "Mark done", click: pick({ action: "toggle" }) },
    ]);
    menu.popup({ window: win, callback: () => setTimeout(() => resolve(chosen), 0) });
  });
});

let win = null;
let tray = null;
let quitting = false;

let wide = false;
let target = null;

// Sticky: the window is exactly the card, and follows its height as tasks come and go.
ipcMain.handle("v2-fit", (_e, w, h) => {
  if (!win || wide) return;
  const b = win.getBounds();
  win.setBounds({ x: b.x, y: b.y, width: Math.ceil(w), height: Math.ceil(h) });
});

/**
 * Moves the window frame ourselves, a step every few milliseconds, instead of macOS's
 * animation (which slides the frame while the page has already jumped to the end size).
 * Each step the page lays out to the frame it is in, so frame and content stay together.
 */
function animateTo(to, ms = 460) {
  const from = win.getBounds();
  const start = Date.now();
  const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);
  return new Promise((resolve) => {
    const step = () => {
      const k = Math.min(1, (Date.now() - start) / ms);
      const e = ease(k);
      const lerp = (a, b) => Math.round(a + (b - a) * e);
      win.setBounds({ x: lerp(from.x, to.x), y: lerp(from.y, to.y), width: lerp(from.width, to.width), height: lerp(from.height, to.height) });
      if (k < 1) setTimeout(step, 8);
      else resolve();
    };
    step();
  });
}

/** The sticky's own place on screen, to go back to. */
let home = null;

/**
 * Where the graph window opens. The card rides the window's top-left corner, so nothing
 * inside ever has to keep up with a moving edge: the window opens right and down, and if
 * the screen has no room there, the whole window glides left/up as it opens.
 */
ipcMain.handle("v2-plan", (_e, w, h) => {
  home = win.getBounds();
  const area = screen.getDisplayMatching(home).workArea;
  // As big as the graph asks for — packed round its nodes — up to most of the screen.
  const width = Math.round(Math.min(w, area.width * 0.9));
  const height = Math.round(Math.min(h, area.height * 0.9));
  const fit = (at, size, lo, hi) => Math.max(lo, Math.min(at, hi - size));
  target = {
    x: fit(home.x, width, area.x, area.x + area.width),
    y: fit(home.y, height, area.y, area.y + area.height),
    width,
    height,
  };
  return { target, home: { x: home.x, y: home.y } };
});

ipcMain.handle("v2-grow", async () => {
  wide = true;
  await animateTo(target);
  win.setResizable(true);
});

// Back: the window closes onto the card and carries it home.
ipcMain.handle("v2-shrink", async (_e, w, h) => {
  win.setResizable(false);
  await animateTo({ x: home.x, y: home.y, width: Math.ceil(w), height: Math.ceil(h) });
  wide = false;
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

function show(mode) {
  if (!win) createWindow();
  win.show();
  app.focus({ steal: true });
  if (mode) win.webContents.send("v2-mode", mode);
}

function createTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip("Bedrock");
  tray.on("click", () => (win && win.isVisible() && win.isFocused() ? win.hide() : show()));
  const menu = Menu.buildFromTemplate([
    { label: "Sticky", click: () => show("sticky") },
    { label: "Graph", click: () => show("graph") },
    { type: "separator" },
    { label: "Quit Bedrock", click: () => app.quit() },
  ]);
  tray.on("right-click", () => tray.popUpContextMenu(menu));
}

function createWindow() {
  const area = screen.getPrimaryDisplay().workArea;
  win = new BrowserWindow({
    width: 300,
    height: 340,
    x: area.x + area.width - 340,
    y: area.y + 40,
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 12, y: 12 },
    // The canvas grey: what macOS shows in newly opened window area before the page paints it.
    backgroundColor: "#f5f5f4",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    webPreferences: { preload: path.join(__dirname, "preload.cjs") },
  });
  win.once("ready-to-show", () => win.show());
  // Closing only puts it away; the menu-bar icon brings it back. Quit is in its menu.
  win.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
  });
  const dev = process.env.VITE_DEV_SERVER_URL;
  if (dev) win.loadURL(dev);
  else win.loadFile(path.join(__dirname, "..", "dist", "index.html"));
}

app.on("before-quit", () => (quitting = true));

// One Bedrock at a time: opening it again just brings the sticky forward.
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on("second-instance", () => show());

app.whenReady().then(() => {
  app.dock?.hide();
  createTray();
  createWindow();
});
