// An artifact's text drawn from its Markdown: what agents write most (headings, lists, tables,
// code, links) and no more. Built as elements, never as HTML, so nothing in a text can run.

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.append(...kids);
  return e;
};

const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|(?<![\w*])\*([^*\s](?:[^*]*[^*\s])?)\*(?![\w*])|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>)\]]*[^\s<>)\].,;:!?'"])/;

function inline(text: string): (Node | string)[] {
  const out: (Node | string)[] = [];
  let rest = text;
  for (let m = INLINE.exec(rest); m; m = INLINE.exec(rest)) {
    if (m.index) out.push(rest.slice(0, m.index));
    if (m[1] != null) out.push(make("code", m[1]));
    else if (m[2] != null) out.push(make("strong", ...inline(m[2])));
    else if (m[3] != null) out.push(make("em", ...inline(m[3])));
    else {
      const a = make("a", ...(m[4] != null ? inline(m[4]) : [m[6]]));
      a.dataset.link = m[5] ?? m[6];
      out.push(a);
    }
    rest = rest.slice(m.index + m[0].length);
  }
  if (rest) out.push(rest);
  return out;
}

const ITEM = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/;
const cells = (row: string): string[] => row.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

export function render(md: string): DocumentFragment {
  const out = document.createDocumentFragment();
  const lines = md.replace(/\r/g, "").split("\n");
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (/^\s*```/.test(line)) {
      const code: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      out.append(make("pre", code.join("\n")));
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      out.append(make(h[1].length < 3 ? "h2" : "h3", ...inline(h[2])));
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.append(make("hr"));
      i++;
      continue;
    }
    if (line.includes("|") && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? "")) {
      const table = make("table", make("tr", ...cells(line).map((c) => make("th", ...inline(c)))));
      for (i += 2; i < lines.length && lines[i].includes("|"); i++) table.append(make("tr", ...cells(lines[i]).map((c) => make("td", ...inline(c)))));
      out.append(make("div", table));
      continue;
    }
    if (ITEM.test(line)) {
      // Each list by how far in it is; an item's own list hangs in it.
      const open: { deep: number; list: HTMLElement }[] = [];
      for (; i < lines.length; i++) {
        const m = ITEM.exec(lines[i]);
        const last = open[open.length - 1]?.list.lastElementChild;
        if (!m) {
          // A line further in goes on with its item; anything else ends the list.
          if (!last || !/^\s+\S/.test(lines[i])) break;
          last.append(" ", ...inline(lines[i].trim()));
          continue;
        }
        const deep = m[1].length;
        while (open.length > 1 && deep < open[open.length - 1].deep) open.pop();
        if (!open.length || (deep > open[open.length - 1].deep + 1 && last)) {
          const list = m[2] ? make("ol") : make("ul");
          if (m[2]) (list as HTMLOListElement).start = Number(m[2]);
          (open.length ? last! : out).append(list);
          open.push({ deep, list });
        }
        open[open.length - 1].list.append(make("li", ...inline(m[3].replace(/^\[ \]\s/, "☐ ").replace(/^\[[xX]\]\s/, "☑ "))));
      }
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) quote.push(lines[i].replace(/^\s*>\s?/, ""));
      out.append(make("blockquote", render(quote.join("\n"))));
      continue;
    }
    const p = make("p", ...inline(line));
    for (i++; i < lines.length && lines[i].trim() && !/^(\s*```|#{1,6}\s|\s*>)/.test(lines[i]) && !ITEM.test(lines[i]); i++) p.append(make("br"), ...inline(lines[i]));
    out.append(p);
  }
  return out;
}
