// Artifacts: the things worth keeping from the work, beside the tasks on a project's graph. One is
// a name with a link, some text, or both. They are kept here, one file per project
// (.notes/<project>.artifacts.json), whoever changes them: its page, or an agent (electron/mcp.cjs).
const { execFile } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const SHAPES = ["pentagon", "circle", "triangle", "square", "half"];
const COLOURS = ["#c8324a", "#f2b233", "#8fbf3f", "#2fa5a0", "#ee7a33", "#4a86d8", "#f08fb0", "#8a63c7"];

const SHAPE_NAMES = { pentagon: "Pentagon", circle: "Circle", triangle: "Triangle", square: "Square", half: "Half Circle" };
const COLOUR_NAMES = ["Red", "Yellow", "Green", "Teal", "Orange", "Blue", "Pink", "Purple"];

/** Whether a point (-1 to 1 each way) is in a shape, as src/graph.ts draws it. */
const PENTAGON = [[0, -1], [1, -0.236], [0.618, 1], [-0.618, 1], [-1, -0.236]];
const within = {
  circle: (x, y) => x * x + y * y <= 1,
  square: (x, y) => Math.max(Math.abs(x), Math.abs(y)) <= 0.9,
  triangle: (x, y) => y <= 0.86 && Math.abs(x) <= (y + 0.86) / 1.72,
  half: (x, y) => y <= 0.5 && x * x + (y - 0.5) ** 2 <= 1,
  pentagon: (x, y) => PENTAGON.every(([ax, ay], i) => {
    const [bx, by] = PENTAGON[(i + 1) % 5];
    return (bx - ax) * (y - ay) - (by - ay) * (x - ax) >= 0;
  }),
};
/** A shape in a colour, small, for a menu. */
function picture(nativeImage, shape, color) {
  const [scale, size] = [2, 32];
  const rgb = [5, 3, 1].map((i) => parseInt(color.slice(i, i + 2), 16));
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let n = 0;
      for (let i = 0; i < 16; i++) if (within[shape]((x + ((i % 4) + 0.5) / 4 - size / 2) / 14, (y + (Math.floor(i / 4) + 0.5) / 4 - size / 2) / 14)) n++;
      const at = (y * size + x) * 4;
      rgb.forEach((c, i) => (buf[at + i] = Math.round((c * n) / 16)));
      buf[at + 3] = Math.round((255 * n) / 16);
    }
  return nativeImage.createFromBuffer(buf, { width: size, height: size, scaleFactor: scale });
}

const line = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** A link as it is kept: a web address, or a file's full path; null when it is neither. */
function linkOf(v) {
  const s = String(v ?? "").trim();
  if (!s) return "";
  if (/\s/.test(s) && !/^(\/|~\/|file:)/.test(s)) return null;
  if (/^https?:\/\/[^\s/]+/i.test(s)) return s;
  if (/^file:\/\//i.test(s)) {
    try {
      return require("node:url").fileURLToPath(s);
    } catch {
      return null;
    }
  }
  if (s.startsWith("/")) return s;
  if (s.startsWith("~/")) return path.join(os.homedir(), s.slice(2));
  return /^([a-z0-9-]+\.)+[a-z]{2,}([/?#:]\S*)?$/i.test(s) ? `https://${s}` : null;
}

function artifacts({ notes, read, write, ipcMain, Menu, desktop, wsOf, win, tell, chat }) {
  const fileOf = (ws) => path.join(notes, `${ws}.artifacts.json`);
  const held = new Map();
  /** A project's artifacts. A file that cannot be read is an error, not an empty list to be saved over it. */
  const all = (ws) => {
    if (!held.has(ws)) {
      const list = read(fileOf(ws)).then((t) => (t ? JSON.parse(t) : []));
      list.catch(() => held.delete(ws));
      held.set(ws, list);
    }
    return held.get(ws);
  };
  const save = async (ws) => write(fileOf(ws), JSON.stringify(await all(ws), null, 2));

  /** What a new one looks like: a shape and a colour no other here has together, of those used least. Neither means anything. */
  const look = (list) => {
    const count = (f) => list.filter(f).length;
    let best = [];
    let least = Infinity;
    for (const shape of SHAPES)
      for (const color of COLOURS) {
        const n = count((a) => a.shape === shape && a.color === color) * 1000 + count((a) => a.shape === shape) + count((a) => a.color === color);
        if (n < least) [least, best] = [n, []];
        if (n === least) best.push({ shape, color });
      }
    return best[Math.floor(Math.random() * best.length)];
  };

  const clean = {
    name: (v) => line(v, 500),
    text: (v) => String(v ?? "").slice(0, 200_000),
    link: (v) => {
      const l = linkOf(v);
      if (l === null) throw new Error(`"${v}" is not a link: give a web address or a file's full path.`);
      return l;
    },
    task: (v) => (v ? String(v).trim().toLowerCase() : null),
    also: (v) => (Array.isArray(v) ? [...new Set(v.map((t) => String(t).trim().toLowerCase()).filter(Boolean))] : []),
    prompt: (v) => line(v, 4000),
    // Of one that was a task: whether it was done, and its chat.
    was: (v) => (v ? { done: !!v.done } : null),
    session: (v) => (typeof v?.id === "string" ? { id: v.id, ...(typeof v.from === "string" ? { from: v.from } : {}) } : typeof v?.forkOf === "string" ? { forkOf: v.forkOf } : null),
    pending: (v) => !!v,
    x: (v) => (Number.isFinite(v) ? Math.round(v) : undefined),
    y: (v) => (Number.isFinite(v) ? Math.round(v) : undefined),
    shape: (v) => (SHAPES.includes(v) ? v : SHAPES[0]),
    color: (v) => (COLOURS.includes(v) ? v : COLOURS[0]),
  };
  /** One changed, or made when its id is new; answers with it as it is now. */
  async function put(ws, patch) {
    const list = await all(ws);
    const next = {};
    for (const [k, v] of Object.entries(patch)) if (clean[k] && v !== undefined) next[k] = clean[k](v);
    let a = list.find((x) => x.id === patch.id);
    if (!a) {
      a = { id: /^[0-9a-f]{8}$/.test(patch.id ?? "") ? patch.id : crypto.randomBytes(4).toString("hex"), name: "", text: "", link: "", task: null, ...look(list) };
      list.push(a);
    }
    Object.assign(a, next);
    // It has something in it now: whoever was asked for it need not be waited for.
    if (a.pending && (next.text || next.link)) a.pending = false;
    await save(ws);
    return a;
  }

  /** Deleted; its text goes to the Trash, to be had back from there. */
  async function remove(ws, id) {
    const list = await all(ws);
    const i = list.findIndex((a) => a.id === id);
    if (i < 0) return;
    const [a] = list.splice(i, 1);
    for (const x of list) if (x.also?.includes(`a:${id}`)) x.also = x.also.filter((k) => k !== `a:${id}`);
    await save(ws);
    if (!a.text) return;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bedrock-"));
    const file = path.join(dir, `${(a.name || "Artifact").replace(/[\/\\:\0]/g, " ").replace(/^\.+/, "").slice(0, 80) || "Artifact"}.md`);
    await fs.writeFile(file, content(a), "utf8");
    await desktop.trashItem(file).catch(() => {});
    await fs.rm(dir, { recursive: true, force: true });
  }

  /** All of it, to paste somewhere else. */
  const content = (a) => [`# ${a.name}`, a.link, a.text.trim()].filter(Boolean).join("\n\n") + "\n";

  /** A link opened: a page in the browser, a file in its own app. What would run as a program is only shown in the Finder. */
  async function follow(link) {
    const to = linkOf(link);
    if (!to) return "That is not a link Bedrock can open";
    if (/^https?:/i.test(to)) return desktop.openExternal(to).then(() => null, () => "The browser did not open");
    const s = await fs.stat(to).catch(() => null);
    if (!s) return "That file is not there any more";
    const runs = /\.(app|command|tool|sh|zsh|bash|scpt|scptd|applescript|workflow|action|pkg|mpkg|dmg|terminal|jar|py|rb|pl|js|webloc|inetloc|fileloc|prefpane|kext|plugin)$/i.test(to) || (s.isFile() && (s.mode & 0o111) !== 0);
    if (runs) return void desktop.showItemInFolder(to) ?? null;
    return (await desktop.openPath(to)) || null;
  }

  /** What the chat is told: one line, since in a terminal a line break would send it early. */
  const request = (ws, a, task) =>
    `Make a Bedrock artifact${task ? ` for the task "${line(task, 200)}"` : ""}: ${a.prompt} ` +
    `(When it is ready, save it with Bedrock's add_artifact tool, project "${ws}", id "${a.id}": that id is the place already waiting for it on my graph. ` +
    `Give it a short name, and the content itself as text in Markdown, or the link if it lives on a web page or in a file. ` +
    `If you do not have that tool, say that this chat has to be closed and opened again from Bedrock.)`;

  /**
   * The prompt sent to the task's chat (`from`: its session, or the one it is to be forked from; none:
   * a new one). Answers with the session it went to, or with what went wrong.
   */
  async function ask(ws, id, { session, fork, task }) {
    const a = (await all(ws)).find((x) => x.id === id);
    if (!a?.prompt) return { error: "There is no prompt to send" };
    try {
      const to = await chat({ ws, session, fork, note: request(ws, a, task) });
      await put(ws, { id, pending: true });
      return { session: to };
    } catch (err) {
      return { error: err?.message || String(err) };
    }
  }

  // An item is its label, what it answers with, and whether it can be picked; or a submenu, ready made.
  const menu = (items) =>
    new Promise((resolve) => {
      let chosen = null;
      const item = (i) => (!i ? { type: "separator" } : Array.isArray(i) ? { label: i[0], enabled: i[2] !== false, click: () => (chosen = i[1]) } : i);
      Menu.buildFromTemplate(items.map(item)).popup({ window: win(), callback: () => setTimeout(() => resolve(chosen), 0) });
    });

  const on = (name, fn) => ipcMain.handle(`v2-artifact${name}`, (e, ...args) => fn(wsOf(e), ...args));
  on("s", (ws) => all(ws));
  on("-look", async (ws) => ({ id: crypto.randomBytes(4).toString("hex"), ...look(await all(ws)) }));
  on("-put", (ws, patch) => put(ws, patch));
  on("-remove", (ws, id) => remove(ws, id));
  on("-ask", (ws, id, how) => ask(ws, id, how));
  on("-link", (_ws, v) => linkOf(v));
  on("-open", (_ws, link) => follow(link));
  on("-copy", async (ws, id, what) => {
    const a = (await all(ws)).find((x) => x.id === id);
    if (a) require("electron").clipboard.writeText(what === "link" ? a.link : content(a));
  });
  on("-menu", async (ws, id, tasks = []) => {
    const a = (await all(ws)).find((x) => x.id === id);
    if (!a) return null;
    const { nativeImage } = require("electron");
    // Picked here, done here: the page only draws it again.
    const set = (patch) => () => void put(ws, { id, ...patch }).then(async () => tell(ws, await all(ws)));
    const loose = (k) => set({ ...(a.task === k ? { task: null } : {}), also: (a.also ?? []).filter((x) => x !== k) });
    return menu([
      ...(a.link ? [["Open link", "link"]] : []),
      ["Open text", "text"],
      ["Copy content", "copy", !!(a.text || a.link)],
      ...(a.link ? [["Copy link", "copy-link"]] : []),
      null,
      ...(a.pending ? [["Send prompt again", "ask"]] : []),
      ["New task", "task"],
      ...(a.session ? [["Fork", "fork"], ["Open chat", "chat"]] : []),
      ["Connect to task…", "connect"],
      ...(tasks.length ? [{ label: "Disconnect", submenu: tasks.map((t) => ({ label: t.text, click: loose(t.key) })) }] : []),
      { label: "Shape", submenu: SHAPES.map((shape) => ({ label: SHAPE_NAMES[shape], type: "checkbox", checked: shape === a.shape, icon: picture(nativeImage, shape, a.color), click: set({ shape }) })) },
      { label: "Colour", submenu: COLOURS.map((color, i) => ({ label: COLOUR_NAMES[i], type: "checkbox", checked: color === a.color, icon: picture(nativeImage, a.shape, color), click: set({ color }) })) },
      null,
      [a.link ? "Edit link…" : "Add link…", "edit-link"],
      // With something in it, it is more than the task it was.
      ...(a.was ? [["Turn back into task", "back", !a.text && !a.link]] : []),
      ["Rename", "rename"],
      ["Delete", "delete"],
    ]);
  });
  on("-space-menu", () => menu([["New task", "task"], ["Create artifact", "artifact"]]));

  // For agents. One is named by its id, or by its name where only one has it.
  const find = async (ws, which) => {
    const list = await all(ws);
    const k = line(which, 200).toLowerCase();
    const named = list.filter((a) => a.name.toLowerCase() === k);
    const a = list.find((x) => x.id === k) ?? (named.length === 1 ? named[0] : null);
    if (a) return a;
    if (named.length) throw new Error(`${named.length} artifacts are called "${which}"; give one's id: ${named.map((x) => x.id).join(", ")}.`);
    throw new Error(`No artifact "${which}" in this project. ${list.length ? `There are: ${list.map((x) => `${x.name || "(not made yet)"} [${x.id}]`).join(", ")}.` : "It has none."}`);
  };
  /** What one is connected to, besides its task: other tasks, and artifacts by name. */
  const others = (list, a) => {
    const names = (a.also ?? []).flatMap((k) => (/^a:[0-9a-f]{8}$/.test(k) ? (list.find((x) => `a:${x.id}` === k)?.name ?? []) : [k]));
    return names.length ? { also_connected_to: names } : {};
  };
  const told = async (ws, a) => {
    tell(ws, await all(ws));
    return { id: a.id, name: a.name, link: a.link || null };
  };
  const agents = {
    async add(ws, { id, name, text, link, task }) {
      if (!line(name, 120)) throw new Error("`name` is empty.");
      if (!String(text ?? "").trim() && !String(link ?? "").trim()) throw new Error("An artifact needs `text`, a `link`, or both.");
      const known = id ? await find(ws, id) : null;
      return told(ws, await put(ws, { id: known?.id, name, text, link, task: task ?? undefined }));
    },
    async update(ws, which, { name, text, link }) {
      if (name === undefined && text === undefined && link === undefined) throw new Error("Give a new `name`, `text` or `link`.");
      if (name !== undefined && !line(name, 120)) throw new Error("`name` is empty.");
      const a = await find(ws, which);
      return told(ws, await put(ws, { id: a.id, name, text, link }));
    },
    async read(ws, which) {
      const a = await find(ws, which);
      const { id, name, link, text, task, prompt, pending } = a;
      return { id, name, link: link || null, text, task, ...others(await all(ws), a), ...(pending ? { not_made_yet: true, prompt } : {}) };
    },
    list: async (ws) => (await all(ws).catch(() => [])).map((a, _i, list) => ({ id: a.id, name: a.name, ...(a.link ? { link: a.link } : {}), ...(a.task ? { task: a.task } : {}), ...others(list, a), ...(a.pending ? { not_made_yet: true } : {}) })),
  };
  return { agents, fileOf, forget: (ws) => held.delete(ws) };
}

/**
 * Something said to a session (`note`, one line). On screen in a Terminal tab, it is typed there;
 * at work in the background, a terminal is opened onto it and it is typed there; not running, it
 * goes on in the background, as itself, to be opened from its task. No session: a new one, in the
 * project's folder. Where Claude Code will not run in the background (a folder nobody has
 * trusted yet) it is started in a terminal, which asks. Resolves to the session's id.
 */
function chatter({ osa, sh, as, liveOf, ttyOf, sessionFile, headOf, homeOf, sessionId, config }) {
  const type = (tty, note) =>
    osa(`tell application "Terminal"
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
  const terminal = async (cwd, command) => {
    if (!(await osa(`tell application "Terminal"
  activate
  do script ${as(`cd ${sh(cwd)} && ${command}`)}
  return "opened"
end tell`))) throw new Error("Terminal did not open");
  };
  return async ({ ws, session, fork, note }) => {
    if (session) {
      const live = await liveOf(session);
      let tty = await ttyOf(session, live);
      if (!tty && live?.kind === "bg" && /^[0-9a-f]{8}$/.test(live.jobId ?? "")) {
        await terminal(live.cwd || os.homedir(), `claude attach ${live.jobId}`);
        for (let i = 0; i < 16 && !tty; i++) {
          await new Promise((r) => setTimeout(r, 500));
          tty = await ttyOf(session, live);
        }
        // Up, it still takes a moment to draw its prompt.
        await new Promise((r) => setTimeout(r, 1500));
      }
      if (tty && (await type(tty, note)) === "typed") return session;
      if (live) throw new Error("That chat is busy somewhere Bedrock cannot reach it");
    }
    const from = session || fork;
    const file = from ? await sessionFile(from) : null;
    if (fork && !file) throw new Error("The chat this one forks from is not on this Mac");
    const cwd = (file && (await headOf(file)).cwd) || (await homeOf(ws));
    const how = file ? `--resume ${sh(from)}${fork && !session ? " --fork-session" : ""}` : "";
    const tools = config() ? `--mcp-config ${sh(config())} --allowedTools mcp__bedrock` : "";
    // The note right after a flag that takes nothing: --mcp-config would take it for one more file.
    const out = await new Promise((resolve) =>
      execFile("/bin/zsh", ["-lc", `cd ${sh(cwd)} && claude --bg ${sh(note)} ${how} ${tools}`], { timeout: 60000 }, (err, so) => resolve(err ? "" : String(so))),
    );
    const job = /backgrounded\s+\S+\s+([0-9a-f]{8})\b/.exec(out)?.[1];
    if (job) return file && !fork ? session : sessionId(job);
    const id = file && !fork ? session : session || crypto.randomUUID();
    await terminal(cwd, `claude ${sh(note)} ${how}${file && !fork ? "" : ` --session-id ${sh(id)}`} ${tools}`);
    return id;
  };
}

module.exports = { artifacts, chatter };
