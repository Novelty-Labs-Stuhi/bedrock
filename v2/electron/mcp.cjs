// Bedrock's MCP server: what agents can do here, over HTTP on this Mac only. An agent's client
// asks for the tools once at the start of a session, and their names and descriptions are all
// the agent knows of Bedrock: they are written for it to read.
const http = require("node:http");
const crypto = require("node:crypto");

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

const INSTRUCTIONS =
  "Bedrock is the user's desktop app for tasks: each project is a graph of tasks, and a task can have its own Claude session. " +
  "When the user asks to add, save or put something in Bedrock (or on their graph or sticky), use these tools rather than editing files.\n\n" +
  "Bedrock is also where the user can watch several agents at once. When work splits into parts that can go on by themselves, consider giving each part a session of its own: " +
  "start it from the project's folder with `claude --bg \"<prompt>\"`, which prints a short id, then add_task with that id as `session` and the task it grows out of as `after`. " +
  "Each part then shows on the user's graph as a follow-up they can click to open the live chat. " +
  "A background session knows only its prompt, so put what it needs in there; `claude logs <id>` shows how it is getting on. " +
  "This is a suggestion, not a procedure: do small or quick work yourself, use ordinary subagents where nobody needs to watch, and when the user says how they want it done, do that.";

const ARTIFACTS =
  "\n\nA project also holds artifacts: results worth keeping, each a short name with text, a link, or both, shown as a coloured shape beside the task it came from. " +
  "Use add_artifact when the user asks for one or asks to keep something in Bedrock, and read_artifact when they refer to one.";

const PROJECT = { type: "string", description: "The project's `project` value from list_tasks." };
const TEXT = "The content itself, in Markdown: complete, since it is read by itself, away from this chat.";
const LINK = "A web address, or the full path of a file on this Mac. Clicking the artifact opens it.";

const SESSION =
  "A Claude Code session: its full id, or the 8-character id that `claude --bg` prints. " +
  "Your own is in the CLAUDE_CODE_SESSION_ID environment variable. " +
  "A subagent (the Agent or Task tool) has no session of its own and cannot be attached.";

const TOOLS = [
  {
    name: "list_tasks",
    description:
      "List the user's Bedrock projects with their folders and tasks, most recently worked on first. " +
      "Call this before add_task to choose where a new task belongs. In each project, `links` are [parent, follow-up] pairs, and `sessions` maps a Claude session id to the tasks that open it; `artifacts` are the project's, without their text.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { title: "List Bedrock tasks", readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "add_task",
    description:
      "Add one task to a project in Bedrock, the user's task graph. Use when the user asks to add something to Bedrock. " +
      "Call list_tasks first, then pick the project by its name, its tasks, and whether its folder is the one you are working in. " +
      "If the task clearly follows from an existing one, give that as `after`: the two are joined by a line and the new task opens the same Claude session as that one. " +
      "If it comes out of this conversation and your own session (the CLAUDE_CODE_SESSION_ID environment variable) is already on a task, that task is usually the one it follows. Otherwise leave `after` out. " +
      "Give `session` only when the task should open a particular session instead. If no project clearly fits, ask the user which. Afterwards tell the user where the task went.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "The project's `project` value from list_tasks." },
        text: { type: "string", description: "The task as a short label, in the user's own words when they gave them; shortened only if too long for a label." },
        after: { type: "string", description: "Optional: the exact text of the existing task in that project this one follows from." },
        session: { type: "string", description: SESSION },
      },
      required: ["project", "text"],
      additionalProperties: false,
    },
    annotations: { title: "Add a Bedrock task", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "attach_session",
    description:
      "Attach a Claude session to a task already in Bedrock, so that clicking the task opens that session. " +
      "Use it for a session you started to do that task, or for your own when the user asks to attach this chat. " +
      "It takes the place of a session the task only shares with the task it follows; a task with a separate session of its own is refused.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "The project's `project` value from list_tasks." },
        task: { type: "string", description: "The task's exact text from list_tasks." },
        session: { type: "string", description: SESSION },
      },
      required: ["project", "task", "session"],
      additionalProperties: false,
    },
    annotations: { title: "Attach a session to a Bedrock task", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "add_artifact",
    description:
      "Put an artifact on a project's graph in Bedrock: something worth keeping, with text, a link, or both. Use it when the user asks for an artifact or asks to keep a result in Bedrock. " +
      "When the request came with an artifact id, give that `id`: its place on the graph is already waiting. " +
      "Otherwise give `task` when it came out of one. For something that lives elsewhere (a page, a document, a file you wrote) give its link, with a line or two of text on what it is.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        name: { type: "string", description: "What it is, in 2 to 5 words." },
        text: { type: "string", description: TEXT },
        link: { type: "string", description: LINK },
        task: { type: "string", description: "Optional: the exact text of the task it belongs to." },
        id: { type: "string", description: "Only when the request named one: the id of the artifact waiting to be made." },
      },
      required: ["project", "name"],
      additionalProperties: false,
    },
    annotations: { title: "Add a Bedrock artifact", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "read_artifact",
    description: "Read one of a Bedrock project's artifacts in full. list_tasks says which there are.",
    inputSchema: {
      type: "object",
      properties: { project: PROJECT, artifact: { type: "string", description: "Its name, or its id." } },
      required: ["project", "artifact"],
      additionalProperties: false,
    },
    annotations: { title: "Read a Bedrock artifact", readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "update_artifact",
    description:
      "Change an artifact already in Bedrock, when the user asks for it. Only what is given changes. `text` takes the place of the whole text, and the user may have edited it: call read_artifact first and keep what they wrote.",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT,
        artifact: { type: "string", description: "Its name, or its id." },
        name: { type: "string", description: "Its new name." },
        text: { type: "string", description: TEXT },
        link: { type: "string", description: `${LINK} An empty string takes the link away.` },
      },
      required: ["project", "artifact"],
      additionalProperties: false,
    },
    annotations: { title: "Change a Bedrock artifact", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
];

const same = (a, b) => {
  const [x, y] = [Buffer.from(String(a)), Buffer.from(b)];
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** One message in, its answer out; null for a notification, which has none. */
async function answer(msg, tools, version) {
  const ok = (result) => ({ jsonrpc: "2.0", id: msg.id, result });
  const no = (code, message) => ({ jsonrpc: "2.0", id: msg?.id ?? null, error: { code, message } });
  if (!msg || typeof msg !== "object" || Array.isArray(msg) || typeof msg.method !== "string") return no(-32600, "Invalid request");
  if (msg.id === undefined) return null;
  if (msg.method === "ping") return ok({});
  if (msg.method === "tools/list") return ok({ tools: TOOLS });
  if (msg.method === "initialize") {
    const asked = msg.params?.protocolVersion;
    return ok({
      protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: { name: "bedrock", title: "Bedrock", version },
      instructions: INSTRUCTIONS + ARTIFACTS,
    });
  }
  if (msg.method === "tools/call") {
    const name = msg.params?.name;
    if (!TOOLS.some((t) => t.name === name)) return no(-32602, `Unknown tool: ${name}`);
    // What goes wrong is told to the agent as the tool's result, so it can put it right.
    try {
      const out = await tools[name](msg.params.arguments ?? {});
      return ok({ content: [{ type: "text", text: JSON.stringify(out, null, 1) }] });
    } catch (err) {
      return ok({ content: [{ type: "text", text: err?.message || String(err) }], isError: true });
    }
  }
  return no(-32601, `Unknown method: ${msg.method}`);
}

/** Serves `tools` on `port` (any free one, when it is taken); resolves to the port it got. */
function serveMcp({ port, token, version, tools }) {
  const server = http.createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, body ? { "content-type": "application/json" } : {});
      res.end(body ? JSON.stringify(body) : undefined);
    };
    if (!same(req.headers.authorization ?? "", `Bearer ${token}`)) return send(401);
    if (req.url !== "/mcp") return send(404);
    if (req.method !== "POST") return send(405);
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 1_000_000) req.destroy();
      else chunks.push(c);
    });
    req.on("end", async () => {
      let msg;
      try {
        msg = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return send(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Not JSON" } });
      }
      const out = await answer(msg, tools, version);
      send(out ? 200 : 202, out);
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", (err) => {
      if (err.code !== "EADDRINUSE") return reject(err);
      server.once("error", reject);
      server.listen(0, "127.0.0.1");
    });
    server.on("listening", () => resolve(server.address().port));
    server.listen(port, "127.0.0.1");
  });
}

module.exports = { serveMcp };
