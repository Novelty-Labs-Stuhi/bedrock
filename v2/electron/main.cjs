// The v2 shell: one window holding a sticky per open workspace, each a tab, and the menu-bar
// icon that lists them. A workspace is one checklist file in ROOT; its graph sits in .notes.
const { app, BrowserWindow, WebContentsView, ipcMain, Menu, Tray, nativeImage, screen, dialog, shell: desktop } = require("electron");
const { execFile } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs/promises");
const os = require("node:os");
const { serveMcp } = require("./mcp.cjs");
const { artifacts, chatter } = require("./artifacts.cjs");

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
// A save that changes the heading renames the project: every tab strip is drawn again.
const titles = new Map();
ipcMain.handle("v2-save-text", async (e, text) => {
  const ws = wsOf(e);
  await write(stickyFile(ws), text);
  const title = /^#\s+(.+)$/m.exec(text)?.[1].trim();
  if (titles.get(ws) !== title) tabs();
  titles.set(ws, title);
});
ipcMain.handle("v2-save-layout", (e, text) => write(graphFile(wsOf(e)), text));

// Each sticky's folder: where its new Claude sessions start. One map, workspace → path.
const FOLDERS = path.join(NOTES, "folders.json");
const folders = async () => JSON.parse((await read(FOLDERS)) || "{}");
const folderOf = async (ws) => {
  const dir = (await folders())[ws];
  return dir && (await fs.stat(dir).catch(() => null))?.isDirectory() ? dir : null;
};
ipcMain.handle("v2-folder", (e) => folderOf(wsOf(e)));
/**
 * The folder a new chat starts in: the project's own, else one made for it beside its file
 * (~/Documents/bedrock-v2/<project>/), kept as its folder. Nobody is asked to choose one first;
 * it can be changed from the tab's menu.
 */
async function homeOf(ws) {
  const dir = await folderOf(ws);
  if (dir) return dir;
  const made = path.join(ROOT, ws);
  await fs.mkdir(made, { recursive: true });
  await setFolder(ws, made);
  return made;
}
/** The folder dialog; null when it is cancelled. */
const chooseFolder = async (now) => {
  const r = await dialog.showOpenDialog(shell, {
    message: "Choose the folder this project's Claude sessions start in",
    properties: ["openDirectory", "createDirectory"],
    defaultPath: now || os.homedir(),
    buttonLabel: "Use Folder",
  });
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
};
/** A sticky's folder kept, and its page told (the folder may be set from another page's tab). */
const setFolder = async (ws, dir) => {
  await write(FOLDERS, JSON.stringify({ ...(await folders()), [ws]: dir }, null, 2));
  const st = open.get(ws);
  if (st && !st.view.webContents.isDestroyed()) st.view.webContents.send("v2-folder", dir);
};
/** Asks for a sticky's folder; resolves to the one it has after (the old one, when cancelled). */
async function pickFolder(ws) {
  const now = await folderOf(ws);
  const dir = await chooseFolder(now);
  if (!dir) return now;
  await setFolder(ws, dir);
  return dir;
}
ipcMain.handle("v2-pick-folder", (e) => pickFolder(wsOf(e)));
// A folder for a project not made yet: only chosen, kept when the project is created.
ipcMain.handle("v2-choose-folder", () => chooseFolder(null));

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
function lookLater(e, id, tries = 200) {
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
      // The file was just written to: its agent is at work (the last word says so).
      if (!e.sender.isDestroyed()) e.sender.send("v2-context", id, await contextOf(file), true);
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

// What each agent is doing, as Claude Code itself says: every running claude keeps a small file,
// ~/.claude/sessions/<pid>.json, with its session's id and a status ("busy" through a whole turn,
// tools and thinking included; "idle" between turns). A session no live process holds is "closed".
// The file is Claude Code's own and not documented: where it has no status, the state is null
// and the page falls back on the transcript having just been written to.
const RUNNING = path.join(os.homedir(), ".claude", "sessions");
/** Who is told about each session id, and what each was last told. */
const followers = new Map();
const told = new Map();
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
};
/** What every live claude says of itself: `{ sessionId, pid, status, kind, jobId, cwd }`. */
async function liveClaudes() {
  const out = [];
  for (const f of await fs.readdir(RUNNING).catch(() => [])) {
    if (!f.endsWith(".json")) continue;
    let d;
    try {
      d = JSON.parse(await fs.readFile(path.join(RUNNING, f), "utf8"));
    } catch {
      continue; // being written
    }
    if (d?.sessionId && Number.isInteger(d.pid) && alive(d.pid)) out.push(d);
  }
  return out;
}
/** The state of every session a live claude holds. */
async function agentStates() {
  const out = new Map();
  for (const d of await liveClaudes()) {
    const state = d.status === "busy" ? "working" : typeof d.status === "string" ? "idle" : null;
    // Two processes on one session (it should not happen): at work if either is.
    if (out.get(d.sessionId) !== "working") out.set(d.sessionId, state);
  }
  return out;
}
let checking = null;
/** Reads the states again and tells each page what changed. */
function checkStates() {
  if (checking) return checking;
  checking = (async () => {
    const now = await agentStates();
    for (const [id, pages] of followers) {
      const state = now.has(id) ? now.get(id) : "closed";
      if (told.get(id) === state) continue;
      told.set(id, state);
      for (const wc of pages) wc.isDestroyed() ? pages.delete(wc) : wc.send("v2-status", id, state);
    }
    checking = null;
  })();
  return checking;
}
let statesWatched = false;
function watchStates() {
  if (statesWatched) return;
  statesWatched = true;
  let timer = null;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(checkStates, 120);
  };
  fs.mkdir(RUNNING, { recursive: true }).then(() => require("node:fs").watch(RUNNING, soon)).catch(() => {});
  // A claude that is killed leaves its file as it was: only its process says it is gone.
  setInterval(checkStates, 4000);
}
ipcMain.handle("v2-statuses", async (e, ids) => {
  watchStates();
  for (const id of ids) {
    if (!followers.has(id)) followers.set(id, new Set());
    followers.get(id).add(e.sender);
  }
  const now = await agentStates();
  const out = {};
  for (const id of ids) {
    out[id] = now.has(id) ? now.get(id) : "closed";
    told.set(id, out[id]);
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
/**
 * The terminal a session is already on screen in: the claude that says it holds it, else the
 * one whose command line names it. One running in the background is in none, unless somebody
 * attached to it.
 */
const ttyOf = (id, live) =>
  new Promise((resolve) =>
    execFile("ps", ["-A", "-o", "pid=,tty=,command="], (err, out) => {
      const rows = err ? [] : out.split("\n").flatMap((l) => (/^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(l) ? [/^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(l).slice(1)] : []));
      const named = (test) => rows.find(([, tty, line]) => tty !== "??" && /\bclaude\b/.test(line) && test(line));
      const row =
        live?.kind === "bg"
          ? named((line) => line.trim().split(/\s+/).slice(-2).join(" ") === `attach ${live.jobId}`)
          : rows.find(([pid, tty]) => live && Number(pid) === live.pid && tty !== "??") || named((line) => ownSession(line) === id);
      resolve(row ? `/dev/${row[1]}` : null);
    }),
  );
const liveOf = async (id) => (await liveClaudes()).find((d) => d.sessionId === id);

ipcMain.handle("v2-open", async (e, how) => {
  // Already running: its tab is brought forward rather than a second claude started on it.
  const live = await liveOf(how.id);
  const tty = await ttyOf(how.id, live);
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
  // At work in the background: a terminal is opened onto it, and it goes on as it was.
  if (live?.kind === "bg" && /^[0-9a-f]{8}$/.test(live.jobId ?? "")) {
    await osa(`tell application "Terminal"
  activate
  do script ${as(`cd ${sh(live.cwd || os.homedir())} && claude attach ${live.jobId}`)}
end tell`);
    return;
  }
  const from = how.fork || how.id;
  const file = await sessionFile(from);
  // A session that exists resumes where it ran; a new one starts in the sticky's folder, else
  // where its parent's did (`near`), else in the home folder.
  const folder = file ? null : await homeOf(wsOf(e));
  const nearFile = !file && !folder && how.near ? await sessionFile(how.near) : null;
  const cwd = (file && (await headOf(file)).cwd) || folder || (nearFile && (await headOf(nearFile)).cwd) || os.homedir();
  // The chat is given Bedrock's tools, whatever else Claude Code is set up with.
  const run = mcpReady ? `claude --mcp-config ${sh(MCP)}` : "claude";
  const claude = how.fork
    ? `${run} --resume ${sh(how.fork)} --fork-session --session-id ${sh(how.id)}`
    : file
      ? `${run} --resume ${sh(how.id)}`
      : `${run} --session-id ${sh(how.id)}`;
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
  const live = await liveOf(to);
  // In the background it is left to its work: a second claude on its session would cross it.
  if (live?.kind === "bg") return null;
  const tty = await ttyOf(to, live);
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

/*
 * Get started: the box in the graph's corner walks through the steps one at a time (guide.ts);
 * which one it is on is kept here, in .notes/setup.json, for every page. Opening a chat first asks
 * whether Claude Code is here and signed in (v2-preflight): when it is not, the page shows what to
 * do instead of a Terminal that would only fail.
 */
const SETUP = path.join(NOTES, "setup.json");
/** The project Get started is done in, opened in front at launch until it is over. */
const SETUP_WS = "Setup";
const INSTALL = "curl -fsSL https://claude.ai/install.sh | bash";
const SIGNIN = "claude auth login";
/** Where `claude` is; kept once found, as is being signed in. */
let claudeAt = null;
let signedIn = false;
/** A command through a login shell, so it finds what Terminal would; its output, or null. */
const viaShell = (cmd, timeout = 20000) =>
  new Promise((resolve) => execFile("/bin/zsh", ["-lc", cmd], { timeout }, (err, out) => resolve(err ? null : String(out).trim())));
async function findClaude() {
  if (claudeAt) return claudeAt;
  // On the shell's PATH, else where the installers put it (a PATH set only in .zshrc is not seen here).
  const places = [(await viaShell("command -v claude"))?.split("\n").pop(), path.join(os.homedir(), ".local", "bin", "claude"), path.join(os.homedir(), ".claude", "local", "claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude"];
  for (const at of places) if (at && (await fs.stat(at).catch(() => null))) return (claudeAt = at);
  return null;
}
async function checkSignedIn() {
  if (signedIn || !claudeAt) return signedIn;
  try {
    signedIn = !!JSON.parse((await viaShell(`${sh(claudeAt)} auth status --json`)) || "{}").loggedIn;
  } catch {
    signedIn = false;
  }
  return signedIn;
}
ipcMain.handle("v2-preflight", async () => {
  const installed = !!(await findClaude());
  return { installed, signedIn: installed && (await checkSignedIn()), install: INSTALL, signin: SIGNIN };
});
// The two fixes, run in Terminal where they can be watched and answered; or copied, to run by hand.
ipcMain.handle("v2-setup-run", async (_e, what) => {
  const line = what === "install" ? INSTALL : what === "signin" ? `${claudeAt ? sh(claudeAt) : "claude"} auth login` : null;
  if (!line) return;
  await osa(`tell application "Terminal"
  activate
  do script ${as(line)}
end tell`);
});
ipcMain.handle("v2-copy", (_e, text) => require("electron").clipboard.writeText(String(text)));
/** The step the guide is on; null once it is over (every step done, or closed). */
async function setupStep() {
  try {
    const o = JSON.parse((await read(SETUP)) || "{}");
    return o.over ? null : Number.isInteger(o.step) ? o.step : 0;
  } catch {
    return 0;
  }
}
ipcMain.handle("v2-setup", () => setupStep());
ipcMain.handle("v2-setup-step", async (_e, step) => {
  const next = Number.isInteger(step) && step >= 0 ? { step } : { over: true };
  await write(SETUP, JSON.stringify(next));
  for (const st of open.values()) if (!st.view.webContents.isDestroyed()) st.view.webContents.send("v2-setup-step", next.over ? null : step);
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
    const menu = Menu.buildFromTemplate(opts.plug ? plug : [
      { label: "New task", click: pick({ action: "task" }) },
      { label: "Create artifact…", click: pick({ action: "artifact" }) },
      { label: "Connect to artifact…", enabled: !!opts.artifacts, click: pick({ action: "connect" }) },
      { label: "Fork", enabled: !!opts.has, click: pick({ action: "fork" }) },
      { label: "Plug in", submenu: plug },
      { label: "New session", enabled: !!opts.has, click: pick({ action: "detach" }) },
      { type: "separator" },
      { label: opts.done ? "Mark not done" : "Mark done", click: pick({ action: "toggle" }) },
      ...(opts.graph ? [{ label: "Turn into artifact", click: pick({ action: "solid" }) }] : []),
      { label: "Rename", click: pick({ action: "rename" }) },
      { label: "Delete", click: pick({ action: "delete" }) },
    ]);
    menu.popup({ window: shell, callback: () => setTimeout(() => resolve(chosen), 0) });
  });
});

let tray = null;
let quitting = false;
/** Set at launch until the front page is ready, which then opens by itself: on the New window screen ("pick"), or its graph ("graph"). */
let greeting = null;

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
  if (top.unfolding?.rect) return top.unfolding.rect;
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
    // One being laid out as a graph out of sight keeps the size it is laid out at.
    if (st.unfolding) continue;
    st.view.setBounds({ x: 0, y: 0, ...(st.wide && st.rect ? { width: st.rect.width, height: st.rect.height } : st.size) });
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
  if (st) {
    st.ready = true;
    // A graph asked for before the page could hear it.
    if (st.unfolding) e.sender.send("v2-unfold");
    // Just launched: the window opens out of the tile by itself, on the New window screen.
    if (greeting && st === front()) {
      if (greeting === "pick") e.sender.send("v2-pick-screen");
      greeting = null;
      unwrap();
    }
  }
  return [await tabs(), st?.ws];
});

/**
 * There is no list for now: a sticky is only ever a graph, or put away. One not open as a
 * graph yet is laid out as one by its page, out of sight — opening out of the tile on the
 * film, or at `rect` in place of the front one (a tab clicked, a new sticky, one closed) —
 * and `then` runs once it is.
 */
function openGraph(st, { rect = null, film = false, then = null } = {}) {
  st.unfolding = { rect, film, then };
  if (st.ready) st.view.webContents.send("v2-unfold");
}

/** A sticky to the front, as a graph where the front one's graph is. */
function bringForward(ws) {
  const st = open.get(ws);
  const top = front();
  if (!st || st === top) return;
  const focus = () => front()?.view.webContents.focus();
  if (st.wide || !top?.wide || !top.rect) {
    if (st.wide && top?.rect) st.rect = { ...top.rect };
    toFront(ws);
    return focus();
  }
  openGraph(st, { rect: { ...top.rect }, then: () => (toFront(ws), focus()) });
}

// A tab's name changed: the project's page writes it (the heading of its file is its to save).
ipcMain.handle("v2-rename", (_e, ws, title) => {
  const name = String(title ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  const st = open.get(ws);
  if (name && st && !st.view.webContents.isDestroyed()) st.view.webContents.send("v2-title", name);
});
/** A tab's right-click menu. Resolves to "rename" for the page to do on the tab itself; the rest is done here. */
ipcMain.handle("v2-tab-menu", async (_e, ws) => {
  if (!open.has(ws)) return null;
  const folder = await folderOf(ws);
  return new Promise((resolve) => {
    let chosen = null;
    const menu = Menu.buildFromTemplate([
      { label: "Rename", click: () => (chosen = "rename") },
      { label: folder ? "Change Folder…" : "Set Folder…", sublabel: folder || undefined, click: () => void pickFolder(ws) },
      { type: "separator" },
      { label: "Close", click: () => closeSticky(ws) },
    ]);
    menu.popup({ window: shell, callback: () => setTimeout(() => resolve(chosen), 0) });
  });
});
// A click on a tab, its ×, and the + at the strip's end.
ipcMain.handle("v2-show", (_e, ws) => bringForward(ws));
// A tab's × closes that sticky. The red button (no name) puts the whole window away, tabs and
// all, folded into the floating tile; the tile (or the menu-bar icon) brings it back as it was.
ipcMain.handle("v2-close", (_e, ws) => (ws ? closeSticky(ws) : wrap()));
ipcMain.handle("v2-unwrap", () => unwrap());
// The tile carried by the cursor, read off the screen (not the page, whose own window moves).
let grab = null;
ipcMain.handle("v2-bubble-grab", () => {
  if (!bubble || bubble.isDestroyed()) return;
  const [x, y] = bubble.getPosition();
  const at = screen.getCursorScreenPoint();
  clearInterval(grab?.timer);
  grab = { x, y, at, moved: false };
  grab.timer = setInterval(() => {
    if (!bubble || bubble.isDestroyed()) return clearInterval(grab.timer);
    const p = screen.getCursorScreenPoint();
    const dx = p.x - grab.at.x;
    const dy = p.y - grab.at.y;
    if (!grab.moved && Math.hypot(dx, dy) < 4) return;
    grab.moved = true;
    bubble.setPosition(grab.x + dx, grab.y + dy);
  }, 8);
});
ipcMain.handle("v2-bubble-let-go", () => {
  if (!grab) return;
  clearInterval(grab.timer);
  const moved = grab.moved;
  grab = null;
  if (!moved) return unwrap();
  drop();
});
// Let go, the tile glides to the nearest docking place and stays there.
function drop() {
  if (!bubble || bubble.isDestroyed()) return;
  const b = bubble.getBounds();
  const from = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  spot = dock(from);
  remember();
  const start = Date.now();
  const step = () => {
    if (!bubble || bubble.isDestroyed() || !wrapped) return;
    const k = Math.min(1, (Date.now() - start) / 220);
    const e = 1 - (1 - k) ** 3;
    bubble.setPosition(Math.round(from.x + (spot.x - from.x) * e - BUBBLE / 2), Math.round(from.y + (spot.y - from.y) * e - BUBBLE / 2));
    if (k < 1) setTimeout(step, 8);
  };
  step();
}
/** Every sticky there is, the last worked on first, and whether it is open in a tab. */
async function stickies() {
  const when = (file) => fs.stat(file).then((s) => s.mtimeMs, () => 0);
  const out = [];
  for (const w of await workspaces()) out.push({ ...w, open: open.has(w.ws), edited: Math.max(await when(stickyFile(w.ws)), await when(graphFile(w.ws))) });
  return out.sort((a, b) => b.edited - a.edited);
}
/** The stickies not open now, the last worked on first. */
const recent = async (limit = 10) => (await stickies()).filter((s) => !s.open).slice(0, limit);
// The New window screen behind the + of the tab strip: the list it shows, a sticky picked off
// it, a new one (named, when a name was typed), and one deleted.
ipcMain.handle("v2-stickies", () => stickies());
ipcMain.handle("v2-pick", async (_e, ws) => {
  if ((await workspaces()).some((w) => w.ws === ws)) show(ws);
});
ipcMain.handle("v2-create", (_e, name, folder) => create(name, folder));
// Deleted is moved to the Trash, its graph with it: it can be put back from there.
ipcMain.handle("v2-remove", async (_e, ws) => {
  if (!(await workspaces()).some((w) => w.ws === ws)) return;
  if (open.has(ws)) closeSticky(ws);
  kept.forget(ws);
  for (const file of [stickyFile(ws), graphFile(ws), kept.fileOf(ws)]) await desktop.trashItem(file).catch(() => {});
  if (open.size) tabs();
});

/** A sticky to the front: its tab selected. */
function toFront(ws) {
  if (stack[0] === ws) return;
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
  if (!st || (stack[0] !== st.ws && !st.unfolding)) return null;
  if (st.unfolding?.rect) {
    st.target = { ...st.unfolding.rect };
    st.home = { ...st.target };
    return { target: st.target, home: { x: st.home.x, y: st.home.y } };
  }
  if (st.unfolding && spot) {
    // Out of the tile: the graph, and the list it folds back to, both reach out from it.
    st.home = placeFrom(spot, st.size.width, st.size.height);
    anchor = { x: st.home.x, y: st.home.y };
    const area = screen.getDisplayNearestPoint({ x: Math.round(spot.x), y: Math.round(spot.y) }).workArea;
    st.target = placeFrom(spot, Math.round(Math.min(w, area.width * 0.9)), Math.round(Math.min(h, area.height * 0.9)));
    return { target: st.target, home: { x: st.home.x, y: st.home.y } };
  }
  st.home = frontRect();
  const area = screen.getDisplayMatching(st.home).workArea;
  const width = Math.round(Math.min(w, area.width * 0.9));
  const height = Math.round(Math.min(h, area.height * 0.9));
  // The graph opens sideways from the card, towards the screen's centre, its top where the
  // card's is (short of room below, it glides up onto the screen).
  const h0 = st.home;
  const right = h0.x + h0.width / 2 > area.x + area.width / 2;
  const fit = (at, size, lo, hi) => Math.max(lo, Math.min(at, hi - size));
  st.target = {
    x: fit(right ? h0.x + h0.width - width : h0.x, width, area.x, area.x + area.width),
    y: fit(h0.y, height, area.y, area.y + area.height),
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
 * Two states for now, gone between by the one switch: the graph, and put away. Put away,
 * the window is a tile — Bedrock's mark, in a finished task's colour — docked on the screen's
 * border wherever it was dropped. Folding, the window closes onto the tile while the switch
 * rides from its corner into it; unfolding, the window opens out of the tile towards the
 * screen's middle (so which way depends on where the tile sits), the switch riding down to its
 * corner, straight into the graph.
 *
 * Both are played on a film: a transparent window over everything showing a picture of the
 * page, uncovered or covered by a clip, and the switch flying — one animation on one clock,
 * so the window's frame never has to move in step with the page. The real window is behind
 * it, out of sight, and takes over the moment the film ends.
 */
let wrapped = false;
/** A fold or an unfold playing: nothing else starts meanwhile. */
let folding = false;
/** The switch in the page: its size and its place from the window's bottom-right corner (style.css .flip). */
const SWITCH = { size: 44, right: 12, bottom: 12 };
/** The tile's window, and the tile drawn in its middle (style.css .tile). */
const BUBBLE = 60;
const TILE = 44;
/** The tile's gap from the screen's edges. */
const MARGIN = 14;
const FOLD = 420;
let bubble = null;
let film = null;
/** Where the tile is docked: its middle on screen. */
let spot = null;
/** The tile kept off the screen (the menu-bar menu's Hide icon), even while the window is put away. */
let tileHidden = false;

const tileAt = (c) => ({ x: Math.round(c.x - TILE / 2), y: Math.round(c.y - TILE / 2), width: TILE, height: TILE });
const switchOf = (win) => ({ x: win.x + win.width - SWITCH.right - SWITCH.size, y: win.y + win.height - SWITCH.bottom - SWITCH.size, width: SWITCH.size, height: SWITCH.size });
/** The places a tile docks on a screen: three along each side — its two corners and its middle. */
function spots(area) {
  const h = TILE / 2 + MARGIN;
  const xs = [area.x + h, area.x + area.width / 2, area.x + area.width - h];
  const ys = [area.y + h, area.y + area.height / 2, area.y + area.height - h];
  const out = [];
  for (const [i, x] of xs.entries()) for (const [j, y] of ys.entries()) if (i !== 1 || j !== 1) out.push({ x: Math.round(x), y: Math.round(y) });
  return out;
}
const defaultSpot = () => spots(screen.getPrimaryDisplay().workArea)[6];
/** The tile's middle, at the nearest of its screen's docking places. */
function dock(c) {
  const all = spots(screen.getDisplayNearestPoint({ x: Math.round(c.x), y: Math.round(c.y) }).workArea);
  return all.reduce((a, b) => (Math.hypot(b.x - c.x, b.y - c.y) < Math.hypot(a.x - c.x, a.y - c.y) ? b : a));
}
/**
 * A window of this size opened out of the tile: the tile in the corner nearest the screen's
 * own, the window reaching from it towards the middle.
 */
function placeFrom(c, width, height) {
  const area = screen.getDisplayNearestPoint({ x: Math.round(c.x), y: Math.round(c.y) }).workArea;
  const t = tileAt(c);
  // In the middle of a side, the window is centred on the tile along that side.
  const mid = (v, lo, size) => Math.abs(v - (lo + size / 2)) < 2;
  const right = c.x > area.x + area.width / 2;
  const below = c.y > area.y + area.height / 2;
  const fitC = (at, size, lo, hi) => Math.round(Math.max(lo + MARGIN, Math.min(at, hi - MARGIN - size)));
  if (mid(c.x, area.x, area.width) || mid(c.y, area.y, area.height)) {
    const x = mid(c.x, area.x, area.width) ? c.x - width / 2 : right ? t.x + t.width - width : t.x;
    const y = mid(c.y, area.y, area.height) ? c.y - height / 2 : below ? t.y + t.height - height : t.y;
    return { x: fitC(x, width, area.x, area.x + area.width), y: fitC(y, height, area.y, area.y + area.height), width, height };
  }
  const fit = (at, size, lo, hi) => Math.round(Math.max(lo, Math.min(at, hi - size)));
  return {
    x: fit(right ? t.x + t.width - width : t.x, width, area.x, area.x + area.width),
    y: fit(below ? t.y + t.height - height : t.y, height, area.y, area.y + area.height),
    width,
    height,
  };
}

function floating(hash) {
  const win = new BrowserWindow({
    width: BUBBLE,
    height: BUBBLE,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    show: false,
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), backgroundThrottling: false },
  });
  win.setAlwaysOnTop(true, "floating");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  const dev = process.env.VITE_DEV_SERVER_URL;
  if (dev) win.loadURL(`${dev}#${hash}`);
  else win.loadFile(path.join(__dirname, "..", "dist", "index.html"), { hash });
  return win;
}
function makeBubble() {
  if (bubble && !bubble.isDestroyed()) return bubble;
  bubble = floating("bubble");
  bubble.on("closed", () => (bubble = null));
  return bubble;
}
function makeFilm() {
  if (film && !film.isDestroyed()) return film;
  film = floating("film");
  film.setIgnoreMouseEvents(true);
  film.on("closed", () => (film = null));
  return film;
}
function showBubble() {
  makeBubble().setBounds({ x: Math.round(spot.x - BUBBLE / 2), y: Math.round(spot.y - BUBBLE / 2), width: BUBBLE, height: BUBBLE });
  if (!tileHidden) bubble.showInactive();
}
/** The floating icon taken off the screen altogether, or put back where it was docked. */
function hideTile(hide) {
  tileHidden = hide;
  if (hide) bubble?.hide();
  else if (wrapped && open.size) showBubble();
  remember();
}

/** The switch hidden (or shown again) in the page; resolves to what it showed, once that is painted. */
const hideSwitch = (st, hide) =>
  Promise.race([
    st.view.webContents.executeJavaScript(
      `(async () => { const f = document.querySelector(".flip"); f.style.visibility = ${hide ? '"hidden"' : '""'}; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return f.innerHTML; })()`,
    ),
    new Promise((r) => setTimeout(() => r(null), 150)),
  ]);

let filmReady = null;
let filmEnd = null;
ipcMain.handle("v2-film-ready", () => filmReady?.());
ipcMain.handle("v2-film-end", () => filmEnd?.());

/**
 * Plays one fold or unfold: the page's picture inside `win`, clipped from rectangle `a` to `b`,
 * and the switch flying from `chipA` to `chipB`, its face from `faceA` to `faceB` (null: the
 * mark). `covered` runs once the film is up and over everything; resolves when it has played.
 */
async function roll({ img, win, a, b, chipA, chipB, faceA, faceB }, covered) {
  const f = makeFilm();
  const all = [win, a, b, chipA, chipB];
  const pad = 40;
  const x0 = Math.min(...all.map((r) => r.x)) - pad;
  const y0 = Math.min(...all.map((r) => r.y)) - pad;
  const x1 = Math.max(...all.map((r) => r.x + r.width)) + pad;
  const y1 = Math.max(...all.map((r) => r.y + r.height)) + pad;
  f.setOpacity(0);
  f.setBounds({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
  f.showInactive();
  // Where macOS really put it: never above the menu bar, say, however far up it was asked for.
  // Everything on the film is placed from there, so nothing on it is ever out by that much.
  const real = f.getBounds();
  const rel = (r) => ({ x: r.x - real.x, y: r.y - real.y, width: r.width, height: r.height });
  const ended = new Promise((r) => (filmEnd = r));
  // Up and painted, the film is shown; once it is over everything the window behind may change,
  // and `covered` may hand back a second picture to swap in before anything moves.
  filmReady = async () => {
    filmReady = null;
    f.setOpacity(1);
    await new Promise((r) => setTimeout(r, 34));
    const second = await covered();
    return second ? second.toDataURL() : undefined;
  };
  f.webContents.send("v2-play", { img: img.toDataURL(), win: rel(win), a: rel(a), b: rel(b), chipA: rel(chipA), chipB: rel(chipB), faceA, faceB, ms: FOLD });
  await ended;
  return () => setTimeout(() => {
    if (!f.isDestroyed()) {
      f.setOpacity(0);
      f.hide();
    }
  }, 60);
}

/** The window folds into the tile at its docked spot. */
async function wrap() {
  if (!shell || shell.isDestroyed() || wrapped || folding || running || !stack.length) return;
  folding = true;
  wrapped = true;
  makeBubble();
  const st = front();
  const full = frontRect();
  if (!spot) spot = defaultSpot();
  const t = tileAt(spot);
  // The window as it is, switch and all, goes up on the film; under it the switch is hidden
  // and the window pictured again, so nothing blinks; then the window behind is put away.
  const faceA = await st.view.webContents.executeJavaScript(`document.querySelector(".flip").innerHTML`).catch(() => null);
  const img = await st.view.webContents.capturePage();
  const done = await roll({ img, win: full, a: full, b: t, chipA: switchOf(full), chipB: t, faceA, faceB: null }, async () => {
    await hideSwitch(st, true);
    const bare = await st.view.webContents.capturePage();
    shell.hide();
    return bare;
  });
  showBubble();
  done();
  hideSwitch(st, false);
  folding = false;
  remember();
}

/** The window opens out of the tile: a graph straight into the graph, from the list via the page (v2-unfold). */
async function unwrap() {
  if (!wrapped || folding || !shell || shell.isDestroyed() || !stack.length) return;
  folding = true;
  wrapped = false;
  const st = front();
  if (bubble && !bubble.isDestroyed()) {
    const b = bubble.getBounds();
    spot = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  }
  if (!spot) spot = defaultSpot();
  if (st.wide && st.rect) {
    st.rect = placeFrom(spot, st.rect.width, st.rect.height);
    if (st.home) {
      st.home = placeFrom(spot, st.home.width, st.home.height);
      anchor = { x: st.home.x, y: st.home.y };
    }
    await reveal(st, st.rect);
    folding = false;
    return;
  }
  // Not open as a graph yet: the page lays it out first, out of sight (v2-plan, v2-stage),
  // then asks for the film (v2-unfold).
  openGraph(st, { film: true });
  setTimeout(() => {
    // The page never asked (still loading, say): it opens as it is.
    if (st.unfolding) {
      st.unfolding = false;
      reveal(st, frontRect()).then(() => (folding = false));
    }
  }, 4000);
}

/** The page laid out in place at `full`, out of sight; then the film opens it out of the tile. */
async function reveal(st, full) {
  const t = tileAt(spot);
  shell.setOpacity(0);
  setWin(full);
  st.view.setBounds({ x: 0, y: 0, width: full.width, height: full.height });
  shell.showInactive();
  const faceB = await hideSwitch(st, true);
  await new Promise((r) => setTimeout(r, 30));
  const img = await st.view.webContents.capturePage();
  const done = await roll({ img, win: full, a: t, b: full, chipA: t, chipB: switchOf(full), faceA: null, faceB }, () => bubble?.hide());
  await hideSwitch(st, false);
  shell.setOpacity(1);
  shell.show();
  app.focus({ steal: true });
  done();
  apply();
  remember();
  front()?.view.webContents.focus();
}

// The graph laid out at the size it opens to, while the window is still put away.
ipcMain.handle("v2-stage", (e) => {
  const st = stateOf(e);
  if (st?.target) st.view.setBounds({ x: 0, y: 0, width: st.target.width, height: st.target.height });
});
ipcMain.handle("v2-unfold", async (e) => {
  const st = stateOf(e);
  const u = st?.unfolding;
  if (!u || !st.target || !shell || shell.isDestroyed()) return;
  st.unfolding = null;
  st.wide = true;
  st.rect = { ...st.target };
  if (u.film) {
    await reveal(st, st.rect);
    folding = false;
  } else layout();
  u.then?.();
  shell.setResizable(true);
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

const remember = () => write(OPEN, JSON.stringify({ stack, anchor, tile: spot, tabs: [...open.keys()], hidden: tileHidden }));

/** Brings a workspace forward, opening it in a new tab if it isn't open. */
function show(ws) {
  // Nothing open: the first one opens out of the tile's place, as a graph.
  if (!open.size) {
    createView(ws);
    wrapped = false;
    folding = true;
    if (!spot) spot = defaultSpot();
    return openGraph(front(), { film: true });
  }
  if (open.has(ws)) bringForward(ws);
  else createView(ws);
  if (wrapped) return void unwrap();
  // Folded away by the yellow light: the menu-bar list brings it back.
  if (shell?.isMinimized()) shell.restore();
  shell?.show();
  front()?.view.webContents.focus();
  app.focus({ steal: true });
}

/** A new, empty workspace: `project 2.md`, `project 3.md`, … titled for the menu. */
async function create(name, folder) {
  const list = await workspaces();
  const names = new Set(list.map((w) => w.ws));
  // Named: the name is its file's too, less what a file name cannot hold; one there already is opened.
  const asked = typeof name === "string" ? name.replace(/[\/\\:\0]/g, " ").replace(/^\.+/, "").trim().slice(0, 80) : "";
  const there = asked && list.find((w) => w.ws.toLowerCase() === asked.toLowerCase());
  if (there) return show(there.ws);
  let n = 2;
  while (names.has(`project ${n}`)) n++;
  const ws = asked || `project ${n}`;
  await write(stickyFile(ws), `# ${ws}\n`);
  if (typeof folder === "string" && (await fs.stat(folder).catch(() => null))?.isDirectory()) await setFolder(ws, folder);
  show(ws);
}

// Agents in Bedrock (electron/mcp.cjs). The file is a Claude Code MCP config, port and token in
// it, both kept from one launch to the next so a session set up with it goes on working.
const MCP = path.join(NOTES, "mcp.json");
let mcpReady = false;
const keyOf = (text) => text.trim().toLowerCase();
/** A closed project's graph file, whichever way it was written (src/store.ts: graphFile). */
async function graphOf(ws) {
  const o = JSON.parse((await read(graphFile(ws))) || "{}");
  return "positions" in o ? { positions: o.positions ?? {}, links: o.links ?? [], sessions: o.sessions ?? {} } : { positions: o, links: [], sessions: {} };
}
const TASK_LINE = /^\s*[-*]\s+\[( |x|X)\]\s?(.*\S)\s*$/;
const tasksIn = (text) => (text || "").split("\n").flatMap((l) => (TASK_LINE.exec(l) ? [{ text: TASK_LINE.exec(l)[2].trim(), done: TASK_LINE.exec(l)[1] !== " " }] : []));

/** An open project's page makes an agent's change itself: what it holds is what gets saved. */
const asked = new Map();
let askedSeq = 0;
function askPage(st, change) {
  return new Promise((resolve, reject) => {
    const id = ++askedSeq;
    const timer = setTimeout(() => {
      asked.delete(id);
      reject(new Error("Bedrock did not answer in time; call list_tasks to see whether it was done before trying again."));
    }, 8000);
    asked.set(id, (error) => {
      clearTimeout(timer);
      asked.delete(id);
      if (error) reject(new Error(error));
      else resolve();
    });
    st.view.webContents.send("v2-agent", id, change);
  });
}
ipcMain.handle("v2-agent-done", (_e, id, error) => asked.get(id)?.(error));

/** A project not open: changed in its files, by the same rules as the page's (src/main.ts: adopt, attach). */
async function changeFiles(ws, { text, after, session, task }) {
  const md = (await read(stickyFile(ws))) || "";
  const names = new Set(tasksIn(md).map((t) => keyOf(t.text)));
  const missing = (name) => new Error(`No task "${name}" in this project; use a task's exact text from list_tasks.`);
  const g = await graphOf(ws);
  if (task) {
    const k = keyOf(task);
    if (!names.has(k)) throw missing(task);
    const own = g.sessions[k];
    const shared = own && "id" in own && g.links.some(([a, b]) => b === k && g.sessions[a]?.id === own.id);
    if (own && "id" in own && own.id !== session && !shared) throw new Error(`"${task}" already has a session of its own (${own.id}).`);
    if (own?.id === session) return;
    g.sessions[k] = { id: session };
    return write(graphFile(ws), JSON.stringify(g, null, 2));
  }
  const [k, pk] = [keyOf(text), after ? keyOf(after) : null];
  if (names.has(k)) throw new Error(`"${text}" is already a task in this project.`);
  if (pk && !names.has(pk)) throw missing(after);
  if (pk) g.links.push([pk, k]);
  const s = session ? { id: session } : pk && g.sessions[pk];
  if (s) g.sessions[k] = { ...s };
  if (pk || s) await write(graphFile(ws), JSON.stringify(g, null, 2));
  await write(stickyFile(ws), `${md.trimEnd()}\n${tasksIn(md).length ? "" : "\n"}- [ ] ${text}\n`);
}

// One plain line: a line break would end the task, and [[…]] is the old way of writing a link.
const plain = (v) => (typeof v === "string" ? v.replace(/\[\[|\]\]/g, "").replace(/\s+/g, " ").trim() : "");
/** A session as an agent names it: its id, or the short one `claude --bg` prints, which is how the id begins. */
const sessionId = async (v) => {
  const id = plain(v).toLowerCase();
  if (!id || UUID.test(`${id}.jsonl`)) return id || undefined;
  if (!/^[0-9a-f]{8}$/.test(id)) throw new Error("`session` is not a Claude Code session id: give the full id, or the 8-character one `claude --bg` prints. A subagent's id cannot be attached.");
  // Just started, a session may take a moment to say it is there.
  for (let i = 0; i < 12; i++) {
    const ids = new Set((await liveClaudes()).filter((d) => d.jobId === id || d.sessionId.startsWith(id)).map((d) => d.sessionId));
    if (!ids.size)
      for (const dir of await fs.readdir(PROJECTS).catch(() => []))
        for (const f of await fs.readdir(path.join(PROJECTS, dir)).catch(() => [])) if (f.startsWith(id) && UUID.test(f)) ids.add(f.slice(0, -6));
    if (ids.size === 1) return [...ids][0];
    if (ids.size) throw new Error(`More than one session begins with ${id}; give the full id.`);
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`No Claude session ${id} on this Mac.`);
};
// Artifacts (electron/artifacts.cjs): kept there, whichever page or agent changes them.
const kept = artifacts({
  notes: NOTES, read, write, ipcMain, Menu, desktop, wsOf,
  win: () => shell,
  tell: (ws, list) => {
    const st = open.get(ws);
    if (st && !st.view.webContents.isDestroyed()) st.view.webContents.send("v2-artifacts", list);
  },
  chat: chatter({ osa, sh, as, liveOf, ttyOf, sessionFile, headOf, homeOf, sessionId, config: () => (mcpReady ? MCP : null) }),
});
/** The project an agent names, by its file's name or its title. */
async function projectOf(project) {
  const all = await workspaces();
  const named = all.filter((w) => keyOf(w.title) === keyOf(project));
  const w = all.find((x) => x.ws === project) ?? (named.length === 1 ? named[0] : null);
  if (!w) throw new Error(`No one project "${project}". The projects are: ${all.map((x) => x.ws).join(", ")}.`);
  return w;
}
// One change at a time: an agent may ask for several at once.
let changing = Promise.resolve();
/** An agent's change made to the project it names; resolves to that project's title. */
function change(project, what) {
  const next = changing.then(async () => {
    const w = await projectOf(project);
    const st = open.get(w.ws);
    if (st && !st.ready) throw new Error("Bedrock is still starting; try again in a moment.");
    await (st ? askPage(st, what) : changeFiles(w.ws, what));
    return w.title;
  });
  changing = next.catch(() => {});
  return next;
}
const agentTools = {
  async list_tasks() {
    const out = [];
    for (const { ws, title } of await stickies()) {
      const tasks = tasksIn(await read(stickyFile(ws)));
      const { links, sessions } = await graphOf(ws).catch(() => ({ links: [], sessions: {} }));
      const name = new Map(tasks.map((t) => [keyOf(t.text), t.text]));
      const held = {};
      for (const [k, s] of Object.entries(sessions)) if (s.id && name.has(k)) (held[s.id] ??= []).push(name.get(k));
      out.push({
        project: ws,
        title,
        folder: await folderOf(ws),
        todo: tasks.filter((t) => !t.done).map((t) => t.text),
        done: tasks.filter((t) => t.done).map((t) => t.text),
        links: links.filter(([a, b]) => name.has(a) && name.has(b)).map(([a, b]) => [name.get(a), name.get(b)]),
        sessions: held,
        artifacts: await kept.agents.list(ws),
      });
    }
    return out;
  },
  async add_task(args) {
    const [text, after, session] = [plain(args.text), plain(args.after) || undefined, await sessionId(args.session)];
    if (!text) throw new Error("`text` is empty.");
    if (text.length > 200) throw new Error("`text` is too long: a task is a short label, 200 characters at most.");
    const project = await change(plain(args.project), { text, after, session });
    return { added: text, project, after: after ?? null, session: session ?? (after ? "the same as the task it follows" : null) };
  },
  async attach_session(args) {
    const [task, session] = [plain(args.task), await sessionId(args.session)];
    if (!task || !session) throw new Error("`task` and `session` are both needed.");
    return { attached: session, task, project: await change(plain(args.project), { task, session }) };
  },
  async add_artifact(args) {
    const w = await projectOf(plain(args.project));
    const task = plain(args.task);
    if (task && !tasksIn(await read(stickyFile(w.ws))).some((t) => keyOf(t.text) === keyOf(task))) throw new Error(`No task "${task}" in this project; use a task's exact text from list_tasks.`);
    return { ...(await kept.agents.add(w.ws, { ...args, task: task || undefined })), project: w.title };
  },
  async read_artifact(args) {
    return kept.agents.read((await projectOf(plain(args.project))).ws, args.artifact);
  },
  async update_artifact(args) {
    const w = await projectOf(plain(args.project));
    return { ...(await kept.agents.update(w.ws, args.artifact, args)), project: w.title };
  },
};
async function startMcp() {
  let was = null;
  try {
    was = JSON.parse((await read(MCP)) || "null")?.mcpServers?.bedrock;
  } catch {}
  const token = /^Bearer (\S{32,})$/.exec(was?.headers?.Authorization ?? "")?.[1] ?? require("node:crypto").randomBytes(32).toString("base64url");
  const kept = Number(/:(\d+)\/mcp$/.exec(was?.url ?? "")?.[1]) || 7437;
  const port = await serveMcp({ port: kept, token, version: app.getVersion(), tools: agentTools });
  const config = { mcpServers: { bedrock: { type: "http", url: `http://127.0.0.1:${port}/mcp`, headers: { Authorization: `Bearer ${token}` } } } };
  // The token is this user's alone to read.
  await fs.mkdir(NOTES, { recursive: true });
  await fs.writeFile(MCP, JSON.stringify(config, null, 2), { mode: 0o600 });
  await fs.chmod(MCP, 0o600);
  mcpReady = true;
  // Given another port this time: a Claude Code set up with the old one is moved along.
  const reg = await registered();
  if (reg && reg.url !== config.mcpServers.bedrock.url && reg.headers?.Authorization === `Bearer ${token}`) await register(true);
}

// Any chat on this Mac, not only those opened here: Bedrock's tools put in Claude Code's own
// user-wide settings (Get started's Connect step, and Settings), by Claude Code itself.
const CLAUDE_JSON = process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, ".claude.json") : path.join(os.homedir(), ".claude.json");
async function registered() {
  try {
    return JSON.parse(await fs.readFile(CLAUDE_JSON, "utf8")).mcpServers?.bedrock ?? null;
  } catch {
    return null;
  }
}
const mine = async () => JSON.parse(await fs.readFile(MCP, "utf8")).mcpServers.bedrock;
async function isRegistered() {
  const [is, want] = [await registered(), await mine().catch(() => null)];
  return !!is && !!want && is.url === want.url && is.headers?.Authorization === want.headers.Authorization;
}
/** Puts Bedrock in Claude Code's settings, or takes it out; resolves to what went wrong, or null. */
async function register(on) {
  if (on && !mcpReady) return "Bedrock's tools are not running";
  const at = await findClaude();
  if (!at) return "Claude Code is not installed";
  const was = await registered();
  // Somebody else's server under the same name is theirs.
  if (was && !/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(was.url ?? "")) return "Claude Code already has another server named bedrock";
  if (was) await viaShell(`${sh(at)} mcp remove --scope user bedrock`);
  if (on) {
    // Its key goes in by the input, not the command line, where any program could read it.
    const entry = JSON.stringify(await mine());
    await new Promise((resolve) => {
      const child = execFile("/bin/zsh", ["-lc", `${sh(at)} mcp add-json --scope user bedrock -`], { timeout: 20000 }, () => resolve());
      child.stdin.on("error", () => {});
      child.stdin.end(entry);
    });
  }
  return (await isRegistered()) === !!on ? null : "Claude Code did not take the change";
}
ipcMain.handle("v2-mcp", () => isRegistered());
ipcMain.handle("v2-mcp-set", (_e, on) => register(!!on));

// Settings: how every sticky is drawn, one file for them all.
const SETTINGS = path.join(NOTES, "settings.json");
const DEFAULTS = { look: "flat", bg: "#101113", node: "#e9e5da", shape: "round", name: "inside", pattern: "dots", icons: "block", tint: "off" };
const hex = (v, d) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : d);
const oneOf = (v, list, d) => (list.includes(v) ? v : d);
/** Only what Settings can hold; anything else falls back to its default. */
const clean = (o = {}) => ({
  look: oneOf(o.look, ["flat", "smooth", "classic"], DEFAULTS.look),
  bg: hex(o.bg, DEFAULTS.bg),
  node: hex(o.node, DEFAULTS.node),
  shape: oneOf(o.shape, ["box", "round", "pill", "dot"], DEFAULTS.shape),
  icons: oneOf(o.icons, ["off", "emoji", "invaders", "block"], DEFAULTS.icons),
  tint: oneOf(o.tint, ["off", "on"], DEFAULTS.tint),
  name: oneOf(o.name, ["inside", "below", "hover"], DEFAULTS.name),
  pattern: oneOf(o.pattern, ["mesh", "dots", "ruled", "none"], DEFAULTS.pattern),
});
async function settings() {
  let saved = {};
  try {
    saved = JSON.parse((await read(SETTINGS)) || "{}");
  } catch {}
  return clean(saved);
}
ipcMain.handle("v2-settings", () => settings());
ipcMain.handle("v2-set-settings", async (_e, next) => {
  const s = clean(next);
  for (const st of byContents.values()) st.view.webContents.send("v2-settings", s);
  for (const w of [bubble, film]) if (w && !w.isDestroyed()) w.webContents.send("v2-settings", s);
  await write(SETTINGS, JSON.stringify(s, null, 2));
});

let settingsWin = null;
/** The settings window: the same page, opened on its settings. */
function openSettings() {
  if (settingsWin) {
    app.focus({ steal: true });
    return settingsWin.focus();
  }
  settingsWin = new BrowserWindow({
    width: 400,
    height: Math.min(942, screen.getPrimaryDisplay().workAreaSize.height - 40),
    useContentSize: true,
    title: "Settings",
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    backgroundColor: "#f2f2f4",
    webPreferences: { preload: path.join(__dirname, "preload.cjs") },
  });
  settingsWin.once("ready-to-show", () => {
    app.focus({ steal: true });
    settingsWin.show();
  });
  settingsWin.on("closed", () => (settingsWin = null));
  const dev = process.env.VITE_DEV_SERVER_URL;
  if (dev) settingsWin.loadURL(`${dev}#settings`);
  else settingsWin.loadFile(path.join(__dirname, "..", "dist", "index.html"), { hash: "settings" });
}

/**
 * The menu-bar icon's menu: the floating icon hidden or shown, settings, quit. The stickies
 * themselves are picked at the + of the tab strip. With nothing on screen to click (every
 * sticky closed, or put away with the icon hidden) it also opens Bedrock.
 */
async function trayMenu() {
  const lost = !open.size || (wrapped && tileHidden);
  const reopen = async () => (open.size ? unwrap() : show((await recent(1))[0]?.ws ?? "sticky"));
  return Menu.buildFromTemplate([
    ...(lost ? [{ label: "Open Bedrock", click: reopen }, { type: "separator" }] : []),
    { label: tileHidden ? "Show icon" : "Hide icon", click: () => hideTile(!tileHidden) },
    { type: "separator" },
    { label: "Settings…", click: () => openSettings() },
    updateReady() ? { label: `Restart to Update to ${updateReady()}`, click: () => restartToUpdate() } : { label: "Check for Updates…", click: () => void checkForUpdatesByHand() },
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
    // macOS's own title bar, hidden so the page draws under it: its lights in the page's top
    // bar beside the front sticky's name, the tabs in a row under it. Yellow and green stay grey (it neither minimises nor goes full screen).
    titleBarStyle: "hidden",
    trafficLightPosition: { x: 14, y: 11 },
    minimizable: false,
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
  // The red light puts the whole window away into the tile; a tab's × closes one sticky.
  shell.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    if (stack.length) wrap();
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
    wrapped = false;
    bubble?.hide();
    return;
  }
  // Closed while open as a graph: the next one opens as a graph where this one's was.
  const next = front();
  if (wasFront && st.wide && st.rect) {
    if (next.wide) next.rect = { ...st.rect };
    else openGraph(next, { rect: { ...st.rect } });
  }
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
  // A sticky added while the front one is a graph waits behind it, laid out as a graph, then comes forward.
  const lead = front();
  stack = top && !lead?.wide ? [ws, ...stack.filter((w) => w !== ws)] : [...stack.filter((w) => w !== ws), ws];
  if (top && lead?.wide && lead.rect) openGraph(st, { rect: { ...lead.rect }, then: () => (toFront(ws), front()?.view.webContents.focus()) });
  remember();
  shell.contentView.addChildView(view);
  shown = null;
  layout();
  tabs();
  view.webContents.once("did-finish-load", () => {
    if (shell && !shell.isVisible() && !wrapped && !st.unfolding) shell.show();
    if (stack[0] === ws) view.webContents.focus();
  });
  const dev = process.env.VITE_DEV_SERVER_URL;
  if (dev) view.webContents.loadURL(dev);
  else view.webContents.loadFile(path.join(__dirname, "..", "dist", "index.html"));
}

// Updates arrive on their own: the packaged app asks the bucket named in package.json's
// `publish` for latest-mac.yml a moment after launch and every half hour after that, and fetches
// a newer zip in the background. Every page is told as soon as one is found (`v2-update`): a
// plaque in the corner says it is downloading, then that it is ready, and offers the restart.
// Left alone, it installs at the next quit, so "Later" costs nothing. Off when run from the repo.
const { autoUpdater } = require("electron-updater");
/** The newer Bedrock once one is found: `{ version, ready, percent }`; null while there is none. */
let updateState = null;
const updateReady = () => (updateState?.ready ? updateState.version : null);
function tellUpdate(next) {
  updateState = next;
  for (const st of open.values()) if (!st.view.webContents.isDestroyed()) st.view.webContents.send("v2-update", updateState);
}
function startUpdates() {
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("update-available", (info) => {
    if (!updateReady()) tellUpdate({ version: String(info.version), ready: false, percent: 0 });
  });
  autoUpdater.on("download-progress", (progress) => {
    if (!updateState || updateState.ready) return;
    const percent = Math.floor(progress.percent || 0);
    if (percent !== updateState.percent) tellUpdate({ ...updateState, percent });
  });
  autoUpdater.on("update-downloaded", (info) => tellUpdate({ version: String(info.version), ready: true, percent: 100 }));
  // No network, a bucket outage, the app run off the mounted dmg: noted, and asked again later.
  autoUpdater.on("error", (err) => console.warn("update check failed:", err && err.message ? err.message : err));
  const check = () => autoUpdater.checkForUpdates().catch(() => null);
  setTimeout(check, 3000);
  setInterval(check, 30 * 60 * 1000);
}
/** The menu-bar menu's Check for Updates…: the same poll, with an answer either way, since somebody asked. */
async function checkForUpdatesByHand() {
  const say = (message, detail) => dialog.showMessageBox({ type: "info", message, detail, buttons: ["OK"] });
  if (!app.isPackaged) return say("Updates come with the packaged app", "Run from the repo, there is nothing to update to.");
  if (updateReady()) {
    const { response } = await dialog.showMessageBox({ type: "info", message: `Bedrock ${updateReady()} is downloaded`, detail: "It installs when Bedrock restarts.", buttons: ["Restart Now", "Later"], defaultId: 0, cancelId: 1 });
    if (response === 0) restartToUpdate();
    return;
  }
  let result;
  try {
    result = await autoUpdater.checkForUpdates();
  } catch (err) {
    return say("Could not check for updates", err && err.message ? err.message : String(err));
  }
  if (result?.isUpdateAvailable) say(`Bedrock ${result.updateInfo.version} is on its way`, "It is downloading now. A plaque in the corner of the window says when it is ready.");
  else say(`Bedrock ${app.getVersion()} is the latest version`);
}
function restartToUpdate() {
  if (!updateReady()) return false;
  // The red light only puts the window away: this is a real quit.
  quitting = true;
  autoUpdater.quitAndInstall();
  return true;
}
// A page opened after the update was found asks, rather than waiting for a message it missed.
ipcMain.handle("v2-update-status", () => updateState);
ipcMain.handle("v2-update-install", () => restartToUpdate());

app.on("before-quit", () => (quitting = true));
// Every sticky closed is not a quit: the menu-bar icon stays.
app.on("window-all-closed", () => {});

// One Bedrock at a time. Opening it again (from Spotlight, say) is the tile's switch: put away,
// the window unfolds; open, it is put away.
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on("second-instance", () => {
  if (!open.size) return show("sticky");
  if (wrapped) return void unwrap();
  wrap();
});

app.whenReady().then(async () => {
  app.dock?.hide();
  createTray();
  startUpdates();
  startMcp().catch((err) => console.warn("no agent tools:", err?.message ?? err));
  // Loaded now, so they are drawn the moment the window first folds.
  makeBubble();
  makeFilm();
  let last = [];
  let order = [];
  try {
    const saved = JSON.parse((await read(OPEN)) || "[]");
    // Older files hold just the list of open workspaces.
    last = Array.isArray(saved) ? saved : saved.stack || [];
    if (saved.anchor) anchor = saved.anchor;
    // Docked again at launch: an older spot, or a screen that changed, lands on a docking place.
    if (saved.tile) spot = dock(saved.tile);
    order = saved.tabs || [];
    tileHidden = !!saved.hidden;
  } catch {
    /* unreadable: start with the first sticky */
  }
  // It starts put away: the tile, which opens the graph.
  wrapped = true;
  if (!spot) spot = defaultSpot();
  // Until Get started is over, Bedrock opens on its own project for it, Setup, in front.
  const setup = (await setupStep()) != null;
  if (setup && (await read(stickyFile(SETUP_WS))) == null) await write(stickyFile(SETUP_WS), `# ${SETUP_WS}\n`);
  const there = new Set((await workspaces()).map((w) => w.ws));
  const reopen = last.filter((ws) => there.has(ws));
  // The tabs in the order they stood in, and the one that was in front in front again.
  const inOrder = [...order.filter((ws) => reopen.includes(ws)), ...reopen.filter((ws) => !order.includes(ws))];
  const tabsNow = inOrder.length ? inOrder : setup ? [] : ["sticky"];
  if (setup && !tabsNow.includes(SETUP_WS)) tabsNow.push(SETUP_WS);
  for (const ws of tabsNow) createView(ws, false);
  if (reopen.length || setup) {
    stack = setup ? [SETUP_WS, ...reopen.filter((ws) => ws !== SETUP_WS)] : reopen;
    remember();
    layout();
  }
  showBubble();
  // Opens by itself: on the Setup project's graph, else on the New window screen.
  greeting = setup ? "graph" : "pick";
});
