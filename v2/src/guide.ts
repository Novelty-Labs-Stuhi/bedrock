/** What a step waits for: something done on the graph (main.ts tells the guide). */
export type Did = "add" | "done" | "open" | "followup" | "fork" | "connect" | "project";

/** The steps, in order: what to do, said as how to do it. */
const STEPS: { did: Did; text: string }[] = [
  { did: "add", text: "Click an empty spot on the graph and name a task" },
  { did: "open", text: "Click the task and send Claude a message" },
  { did: "done", text: "Right-click the task and choose Mark done" },
  { did: "followup", text: "Right-click a task, choose New task, then click an empty spot" },
  { did: "fork", text: "Right-click a task, choose Fork, then click an empty spot" },
  { did: "connect", text: "Let any Claude Code chat add tasks to Bedrock" },
  { did: "project", text: "Click + at the top to start a project of your own" },
];
const TICK = `<svg viewBox="0 0 13 13" aria-hidden="true"><rect x="0.7" y="0.7" width="11.6" height="11.6"/><path d="M3 6.6l2.4 2.4 4.8-5.4"/></svg>`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Get started: one square box in the graph's top-left corner, the step to do now, with a checkbox.
 * Done on the graph, its box is ticked, goes, and the next comes in its place. The step it is on is
 * kept by the main process for every page; past the last one, or closed with its ×, it is over.
 */
export function mountGuide(root: HTMLElement): { did(what: Did): void } {
  const bridge = window.v2;
  let step: number | null = null;
  let box: HTMLElement | null = null;
  /** A move under way: the next is played once it is done. */
  let moving: Promise<void> = Promise.resolve();
  /** The step was put off, not done: it goes without its tick. */
  let later = false;

  /** The one step done with a button: Bedrock's tools given to Claude Code (electron/main.cjs: register), or left for later. */
  const offer = (text: HTMLElement): HTMLElement => {
    const line = document.createElement("div");
    line.className = "guide-line";
    const yes = Object.assign(document.createElement("button"), { className: "connect-btn solid", textContent: "Connect" });
    const no = Object.assign(document.createElement("button"), { className: "connect-btn", textContent: "Later" });
    yes.addEventListener("click", async () => {
      yes.disabled = no.disabled = true;
      yes.textContent = "Connecting…";
      const wrong = await bridge?.mcpSet?.(true);
      if (!wrong) return did("connect");
      yes.disabled = no.disabled = false;
      yes.textContent = "Try again";
      text.firstChild!.textContent = wrong;
    });
    no.addEventListener("click", () => {
      later = true;
      did("connect");
    });
    line.append(yes, no);
    void bridge?.mcp?.().then((on) => on && did("connect"));
    return line;
  };
  const make = (i: number): HTMLElement => {
    const b = document.createElement("div");
    b.className = "guide";
    b.innerHTML = TICK;
    const text = document.createElement("span");
    text.textContent = STEPS[i].text;
    const close = document.createElement("button");
    close.className = "guide-x";
    close.textContent = "×";
    close.title = "Skip the rest";
    close.addEventListener("click", () => void bridge?.setupStep?.(null));
    if (STEPS[i].did === "connect") text.append(offer(text));
    b.append(text, close);
    return b;
  };
  /** To step `to` (null: none): the box shown is ticked first when its step was done, else it just goes. */
  const go = (to: number | null, ticked: boolean): void => {
    moving = moving.then(async () => {
      if (to === step && box) return;
      step = to;
      const old = box;
      box = null;
      if (old) {
        if (ticked && !later) {
          old.classList.add("done");
          await sleep(650);
        }
        await old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, easing: "ease-in", fill: "forwards" }).finished;
        old.remove();
        later = false;
      }
      glow();
      if (to == null || to >= STEPS.length) return;
      box = make(to);
      root.append(box);
      box.animate([{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: "ease-out" });
    });
  };

  // The last step points at the + of the tab strip: it glows until it is clicked.
  const glow = (): void => void root.classList.toggle("glow-new", step != null && STEPS[step]?.did === "project");
  root.addEventListener("click", (e) => (e.target as HTMLElement).closest(".newtab") && did("project"), true);
  bridge?.onSetupStep?.((to) => go(to, to != null && step != null && to === step + 1));
  void bridge?.setup?.().then((at) => go(at, false));
  function did(what: Did): void {
    if (step == null || STEPS[step]?.did !== what) return;
    const next = step + 1;
    // Told to every page, this one too (onSetupStep): past the last step it is over.
    void bridge?.setupStep?.(next < STEPS.length ? next : null);
    if (next >= STEPS.length) go(null, true);
  }
  return { did };
}
