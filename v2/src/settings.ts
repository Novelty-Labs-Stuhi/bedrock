// Settings: the colours every sticky is drawn in. A change is kept and shown at once.
export type Settings = { bg: string; node: string };
export const DEFAULTS: Settings = { bg: "#f5f5f4", node: "#9a9a9e" };

/** Black or white, whichever reads on this colour. */
export function inkOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return r * 0.299 + g * 0.587 + b * 0.114 > 140 ? "#161618" : "#f2f2f0";
}

/** The colours as the page's variables. */
export function paint(s: Settings): void {
  const root = document.documentElement.style;
  root.setProperty("--bg", s.bg);
  root.setProperty("--node", s.node);
  root.setProperty("--on-bg", inkOn(s.bg));
}

/** The settings window: one line per colour. */
export async function settingsPage(root: HTMLElement): Promise<void> {
  document.title = "Settings";
  const now: Settings = { ...DEFAULTS, ...(await window.v2?.settings?.()) };
  const page = document.createElement("div");
  page.className = "settings";
  const line = (name: string, k: keyof Settings): void => {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "color";
    input.value = now[k];
    input.addEventListener("input", () => {
      now[k] = input.value;
      window.v2?.setSettings?.(now);
    });
    label.append(name, input);
    page.append(label);
  };
  line("Background", "bg");
  line("Nodes", "node");
  root.replaceChildren(page);
}
