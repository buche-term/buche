// Shared design tokens. Every color goes through light-dark().

const injected = new Set<string>();

export function injectStyle(id: string, css: string) {
  if (injected.has(id)) return;
  injected.add(id);
  const s = document.createElement("style");
  s.dataset.bu = id;
  s.textContent = css;
  document.head.append(s);
}

const BASE = `
:where(:root) {
  color-scheme: light dark;
  --bu-fg: light-dark(#1f2328, #d4d7dd);
  --bu-fg-strong: light-dark(#0b0d10, #f2f4f7);
  --bu-muted: light-dark(#6a717c, #858c97);
  --bu-faint: light-dark(#a9afb8, #4a505a);
  --bu-bg: light-dark(#ffffff, #15171b);
  --bu-bg-alt: light-dark(#f4f5f7, #1b1e23);
  --bu-border: light-dark(#e3e5e9, #262a31);
  --bu-border-strong: light-dark(#c9cdd3, #3a3f48);
  --bu-accent: light-dark(#2563eb, #5b9dff);
  --bu-accent-fg: light-dark(#ffffff, #0d1117);
  --bu-sel: light-dark(#e9f0fd, #1c2738);
  --bu-sel-faint: light-dark(#f2f5fa, #1a1f27);
  --bu-sel-strong: light-dark(#c6d9fb, #29456f);
  --bu-ok: light-dark(#15803d, #4ade80);
  --bu-warn: light-dark(#b45309, #fbbf24);
  --bu-err: light-dark(#b91c1c, #f87171);
  /* charts: recessive chrome, and the categorical series order (validated; fixed order, never cycled) */
  --bu-grid: light-dark(#eef0f2, #1f2227);
  --bu-axis: light-dark(#c9cdd3, #3a3f48);
  --bu-series-1: light-dark(#2a78d6, #3987e5);
  --bu-series-2: light-dark(#eb6834, #d95926);
  --bu-series-3: light-dark(#1baf7a, #199e70);
  --bu-series-4: light-dark(#eda100, #c98500);
  --bu-series-5: light-dark(#e87ba4, #d55181);
  --bu-series-6: light-dark(#008300, #008300);
  --bu-series-7: light-dark(#6250d6, #9085e9);
  --bu-series-8: light-dark(#e34948, #e66767);
  --bu-mark-fg: light-dark(#a16207, #facc15);
  --bu-mark-bg: light-dark(#fefae8, #26220f);
  --bu-font-mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
  --bu-font-sans: system-ui, -apple-system, "Segoe UI", "Helvetica Neue", sans-serif;
  --bu-size: 13px;
}
.bu {
  color: var(--bu-fg);
  font-size: var(--bu-size);
  box-sizing: border-box;
}
.bu *, .bu *::before, .bu *::after { box-sizing: inherit; }
.bu-icon { display: inline-block; width: 1em; height: 1em; }
.bu-icon svg { display: block; width: 100%; height: 100%; }
`;

export function ensureBase() {
  injectStyle("bu-base", BASE);
}

/** A page drawing a host: buche's base sheet, the page's own (`css`), and the host's container
 *  (`.buche-page`), in the body. */
export function mountPage(css: string): HTMLElement {
  ensureBase();
  injectStyle("buche-page", css);
  const container = document.createElement("div");
  container.className = "buche-page";
  document.body.append(container);
  return container;
}

/** How many workers a page's host starts with: the cores, less the page's own, up to 4. */
export function defaultWorkers(): number {
  return Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
}
