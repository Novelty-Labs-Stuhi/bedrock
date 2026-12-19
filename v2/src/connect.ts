import type { Preflight } from "./store";

const TICK = `<svg viewBox="0 0 13 13" aria-hidden="true"><rect x="0.7" y="0.7" width="11.6" height="11.6"/><path d="M3 6.6l2.4 2.4 4.8-5.4"/></svg>`;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = ""): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text) e.textContent = text;
  return e;
};

/** The panel up now, if one is: a second click on a task waits on the same one. */
let up: Promise<boolean> | null = null;

/**
 * A chat asked for where it cannot open: Claude Code missing, or not signed in. Instead of a
 * Terminal that would only fail, the sticky shows what to do — each fix as a command, to copy or
 * to run in Terminal — and checks again every couple of seconds. Once both are done the screen
 * goes by itself and resolves true, so the chat opens; × or Esc resolves false, and the next
 * click on a task brings it back. A panel over the graph, which stays in sight round it.
 */
export function connect(root: HTMLElement, first: Preflight): Promise<boolean> {
  if (up) return up;
  up = new Promise<boolean>((resolve) => {
    const host = el("div", "connect-screen");
    const box = el("div", "connect");
    const rows = el("div", "connect-rows");
    const cancel = el("button", "connect-x", "×");
    cancel.title = "Close";
    const foot = el("div", "connect-wait", "Checks again on its own; once both are ticked, the chat opens.");
    box.append(cancel, el("div", "connect-title", "Connect Claude Code"), el("div", "connect-lead", "Bedrock starts each task's chat with Claude Code, in Terminal. It needs:"), rows, foot);
    box.tabIndex = -1;
    host.append(box);
    root.append(host);
    box.focus();
    let timer = 0;
    let over = false;
    const end = (ok: boolean): void => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      host.remove();
      up = null;
      resolve(ok);
    };
    const row = (ok: boolean, title: string, command: string, run: "install" | "signin", can: boolean): HTMLElement => {
      const r = el("div", ok ? "connect-row ok" : "connect-row");
      r.innerHTML = TICK;
      const body = el("div", "connect-body");
      body.append(el("div", "connect-name", title));
      if (!ok) {
        const line = el("div", "connect-line");
        const code = el("code", "", command);
        const copy = el("button", "connect-btn", "Copy");
        copy.addEventListener("click", async () => {
          await window.v2?.copy?.(command);
          copy.textContent = "Copied";
          setTimeout(() => (copy.textContent = "Copy"), 1200);
        });
        const go = el("button", "connect-btn solid", "Run in Terminal");
        go.disabled = !can;
        go.addEventListener("click", () => void window.v2?.setupRun?.(run));
        line.append(code, copy, go);
        body.append(line);
      }
      r.append(body);
      return r;
    };
    const draw = (p: Preflight): void => {
      rows.replaceChildren(
        row(p.installed, "Claude Code installed", p.install, "install", true),
        row(p.signedIn, "Signed in to your Claude account", p.signin, "signin", p.installed),
      );
    };
    const check = async (): Promise<void> => {
      const p = await window.v2?.preflight?.();
      if (over || !p) return;
      draw(p);
      if (p.installed && p.signedIn) {
        timer = window.setTimeout(() => end(true), 600);
        return;
      }
      timer = window.setTimeout(check, 2000);
    };
    cancel.addEventListener("click", () => end(false));
    host.addEventListener("keydown", (e) => e.key === "Escape" && end(false));
    draw(first);
    timer = window.setTimeout(check, 2000);
  });
  return up;
}
