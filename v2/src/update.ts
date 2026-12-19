import type { Update } from "./store";

/**
 * The plaque in the bottom-left corner when there is a newer Bedrock (the switch has the right).
 * Up as soon as the shell finds one, with how far its download has got; then the one moment there
 * is something to do: restart now, or later. Later folds it away for that version, and the update
 * installs itself at the next quit anyway, so declining costs nothing and the plaque never nags.
 */
export function mountUpdates(root: HTMLElement): void {
  const bridge = window.v2;
  if (!bridge?.onUpdate) return;
  const host = document.createElement("div");
  host.className = "update";
  root.append(host);
  /** The version put off with Later: shown again only for a newer one. */
  let later: string | null = null;

  const show = (u: Update | null): void => {
    if (!u || u.version === later) return void host.classList.remove("open");
    host.classList.add("open");
    host.dataset.version = u.version;
    const word = document.createElement("span");
    word.className = "update-word";
    if (!u.ready) {
      delete host.dataset.ready;
      word.textContent = `Bedrock ${u.version} is downloading… ${u.percent}%`;
      return void host.replaceChildren(word);
    }
    // Ready: built once, so a click on Restart is not undone by a repeat of the message.
    if (host.dataset.ready === u.version) return;
    host.dataset.ready = u.version;
    word.textContent = `Bedrock ${u.version} is ready`;
    const go = Object.assign(document.createElement("button"), { className: "update-go", textContent: "Restart" });
    const wait = Object.assign(document.createElement("button"), { className: "update-later", textContent: "Later", title: "It installs when Bedrock next quits" });
    host.replaceChildren(word, go, wait);
  };

  host.addEventListener("click", (e) => {
    const hit = (e.target as HTMLElement).closest("button");
    if (!hit) return;
    if (hit.classList.contains("update-go")) {
      hit.disabled = true;
      hit.textContent = "Restarting…";
      // Nothing to install after all (the state moved on under the plaque): it goes.
      void bridge.updateInstall?.().then((went) => went || host.classList.remove("open"));
      return;
    }
    later = host.dataset.version ?? null;
    host.classList.remove("open");
  });

  bridge.onUpdate(show);
  // This page may have opened after the update was found and the message went out.
  void bridge.updateStatus?.().then(show).catch(() => undefined);
}
