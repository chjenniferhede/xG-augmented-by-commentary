/**
 * Page chrome: one dark "arena at night" theme. Navy surfaces, ice blue for a chance the
 * commentary raised, goal-light red for one it lowered (and for goals themselves), amber for
 * evidence heard on the replay. Declared once as CSS custom properties so every page and chart
 * draws from the same tokens.
 */

export const esc = (s: unknown): string =>
  String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const CSS = `
:root {
  color-scheme: dark;
  --plane: #08111f;      /* arena at night */
  --surface-1: #0f1b2e;  /* cards */
  --surface-2: #15253d;  /* raised: hover, active */
  --ink: #eef3fa; --ink-2: #b6c3d6; --muted: #7d8ca4;
  --grid: #1c2c45; --axis: #2b3e5c; --border: rgba(160,195,240,0.13);
  --ice: #5bb8ff;        /* brand accent and "raised" */
  --red: #ff5d5d;        /* goal light: goals and "lowered" */
  --amber: #f2a541;      /* replay evidence */
  --up: var(--ice); --down: var(--red);
  --pre: var(--ice); --post: var(--amber);
  --good: #4fd18b; --warn: #f2c14e; --crit: #ff5d5d;
  --neutral: #2b3e5c;
}
* { box-sizing: border-box; }
html { background: var(--plane); }
body {
  margin: 0; color: var(--ink); min-height: 100vh;
  background:
    radial-gradient(1200px 500px at 50% -200px, rgba(91,184,255,0.10), transparent 70%),
    var(--plane);
  font: 15px/1.55 ui-sans-serif, -apple-system, "Segoe UI", system-ui, sans-serif;
}
a { color: var(--ice); text-decoration: none; }
a:hover { text-decoration: underline; }

/* Header: a puck mark, the name, and the rink's red line underneath. */
header {
  position: sticky; top: 0; z-index: 5;
  display: flex; gap: 28px; align-items: center; flex-wrap: wrap;
  padding: 12px 28px; background: rgba(8,17,31,0.92); backdrop-filter: blur(8px);
  border-bottom: 1px solid var(--border);
  box-shadow: inset 0 -2px 0 rgba(255,93,93,0.55);
}
.brand { display: flex; align-items: center; gap: 10px; color: var(--ink); text-decoration: none; }
.brand:hover { text-decoration: none; }
.brand .word { font-size: 17px; font-weight: 750; letter-spacing: -0.01em; }
.brand .word b { color: var(--ice); font-weight: 750; }
.brand .tag { font-size: 12px; color: var(--muted); border-left: 1px solid var(--border);
              padding-left: 10px; margin-left: 2px; }
header nav { display: flex; gap: 4px; margin-left: auto; flex-wrap: wrap; }
header nav a { padding: 7px 14px; border-radius: 8px; color: var(--ink-2); font-size: 14px; }
header nav a:hover { background: var(--surface-1); color: var(--ink); text-decoration: none; }
header nav a.on { background: var(--surface-2); color: var(--ink); font-weight: 600;
                  box-shadow: inset 0 -2px 0 var(--ice); }

main { padding: 28px; max-width: 1360px; margin: 0 auto; }
footer { max-width: 1360px; margin: 0 auto; padding: 8px 28px 40px; color: var(--muted); font-size: 12.5px; }
footer a { color: var(--ink-2); }

/* Page intro: every page says what it is and how to read it. */
.intro { margin: 0 0 22px; max-width: 86ch; }
.intro .eyebrow { font-size: 12px; font-weight: 700; color: var(--ice); text-transform: uppercase;
                  letter-spacing: 0.12em; margin-bottom: 6px; }
.intro h1 { font-size: 30px; line-height: 1.2; margin: 0 0 10px; letter-spacing: -0.02em; font-weight: 750; }
.intro p { color: var(--ink-2); margin: 0 0 8px; font-size: 16px; }
.howto { display: inline-flex; gap: 6px 22px; flex-wrap: wrap; font-size: 13.5px; color: var(--ink-2);
         margin: 10px 0 0; padding: 10px 14px; border-radius: 10px; background: var(--surface-1);
         border: 1px solid var(--border); }
.howto b { color: var(--ink); font-weight: 600; }

.card {
  background: var(--surface-1); border: 1px solid var(--border);
  border-radius: 14px; padding: 18px 20px; margin-bottom: 18px;
}
h2 { font-size: 18px; margin: 0 0 6px; font-weight: 700; letter-spacing: -0.01em; color: var(--ink); }
.lede { color: var(--ink-2); margin: 0 0 14px; max-width: 80ch; }
h3 { font-size: 15px; margin: 0 0 4px; font-weight: 650; }

table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
th, td { text-align: left; padding: 10px 10px; border-bottom: 1px solid var(--grid); vertical-align: top; }
th { color: var(--muted); font-weight: 600; font-size: 12px; white-space: nowrap; }
th a { color: var(--muted); }
th a:hover { color: var(--ink); }
tbody tr:hover { background: rgba(91,184,255,0.04); }
.num { text-align: right; font-variant-numeric: tabular-nums; }
.muted { color: var(--muted); }
.small { font-size: 13px; }

/* Tags: what the commentary noticed. */
.tag { display: inline-block; margin: 2px 5px 2px 0; padding: 2px 10px; border-radius: 999px;
       font-size: 12.5px; white-space: nowrap; cursor: help; border: 1px solid var(--border);
       color: var(--ink); background: var(--surface-2); }
.tag.up { border-color: rgba(91,184,255,0.45); background: rgba(91,184,255,0.12); }
.tag.down { border-color: rgba(255,93,93,0.45); background: rgba(255,93,93,0.12); }
.tag i { font-style: normal; font-size: 11px; color: var(--muted); margin-left: 3px; }
.tag.replay i { color: var(--amber); }
.pill { display: inline-block; padding: 0 8px; border-radius: 999px; font-size: 11.5px;
        font-weight: 650; letter-spacing: 0.02em; border: 1px solid var(--border); color: var(--muted); }
.pill.goal { background: var(--red); border-color: var(--red); color: #fff; }

/* A scramble is information, not a problem: a quiet neutral chip. */
.seq { display:inline-block; margin-left:6px; padding:0 7px; border-radius:999px;
       border:1px solid var(--border); font-size:11px; color:var(--muted); cursor:help; }
.clip { position: relative; width: 100%; aspect-ratio: 16/9;
         border-radius: 12px; overflow: hidden; border: 1px solid var(--border); background: #000; }
.clip iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; }
.at { font-variant-numeric: tabular-nums; }

/* Compact fact row -- the recorded data a shot arrives with, read not scanned, so it stays
   one line of small pairs rather than the big .tile treatment used for headline numbers. */
.facts { display: flex; flex-wrap: wrap; gap: 10px 24px; margin: 2px 0 0; }
.facts .k { font-size: 11px; color: var(--muted); font-weight: 600;
            text-transform: uppercase; letter-spacing: 0.07em; }
.facts .v { font-size: 14.5px; color: var(--ink); font-variant-numeric: tabular-nums; margin-top: 1px; }
.facts .v.off { color: var(--amber); }

/* Tiles */
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; margin-bottom: 18px; }
.tile { background: var(--surface-1); border: 1px solid var(--border); border-radius: 14px; padding: 14px 16px; }
.tile .v { font-size: 28px; font-weight: 750; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.tile .k { font-size: 13px; color: var(--ink-2); font-weight: 600; }
.tile .sub { font-size: 12.5px; color: var(--muted); margin-top: 2px; }
.bar { display: block; }

.filters { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-bottom: 14px; }
select, input[type=search] {
  font: inherit; font-size: 14px; padding: 7px 10px; border-radius: 9px;
  border: 1px solid var(--border); background: var(--surface-1); color: var(--ink);
}
button { font: inherit; font-size: 14px; padding: 7px 14px; border-radius: 9px; cursor: pointer;
  border: 1px solid var(--border); background: var(--surface-2); color: var(--ink); }
button:hover { border-color: var(--ice); }
.quote { border-left: 3px solid var(--axis); padding: 2px 0 2px 14px; color: var(--ink-2);
         margin: 6px 0; font-size: 14.5px; }
.quote.pre { border-left-color: var(--ice); } .quote.post { border-left-color: var(--amber); }
mark { background: rgba(242,193,78,0.28); color: var(--ink); padding: 0 2px; border-radius: 3px; }
.empty { color: var(--muted); padding: 28px 0; text-align: center; }
code { font: 12.5px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--ink-2); }
details.more { margin-top: 12px; border-top: 1px solid var(--grid); padding-top: 10px; }
details.more summary { cursor: pointer; color: var(--muted); font-size: 13.5px; }
details.more summary:hover { color: var(--ink); }
details.more[open] summary { margin-bottom: 8px; }

/* Home */
.hero { display: grid; grid-template-columns: 1.25fr 1fr; gap: 28px; align-items: center; margin: 8px 0 26px; }
.hero h1 { font-size: 42px; line-height: 1.08; margin: 0 0 14px; letter-spacing: -0.03em; font-weight: 800; }
.hero h1 em { font-style: normal; color: var(--ice); }
.hero p { color: var(--ink-2); font-size: 17px; margin: 0 0 12px; max-width: 60ch; }
.cta { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 18px; }
.cta a { padding: 10px 18px; border-radius: 10px; font-weight: 650; font-size: 15px; }
.cta a.primary { background: var(--ice); color: #06101e; }
.cta a.secondary { border: 1px solid var(--border); color: var(--ink); background: var(--surface-1); }
.cta a:hover { filter: brightness(1.1); text-decoration: none; }
.example { background: var(--surface-1); border: 1px solid var(--border); border-radius: 16px; padding: 18px 20px; }
.example .k { font-size: 12px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: 0.1em; }
.compare { display: flex; align-items: center; gap: 16px; margin: 10px 0 12px; flex-wrap: wrap; }
.compare .n { font-size: 34px; font-weight: 800; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; line-height: 1.1; }
.compare .n.base { color: var(--ink-2); }
.compare .n.up { color: var(--up); } .compare .n.down { color: var(--down); }
.compare .lab { font-size: 12.5px; color: var(--muted); }
.compare .arrow { font-size: 22px; color: var(--muted); }
.steps { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; margin-bottom: 18px; }
.step { background: var(--surface-1); border: 1px solid var(--border); border-radius: 14px; padding: 16px 18px; }
.step .n { display: inline-flex; width: 28px; height: 28px; border-radius: 50%; align-items: center;
           justify-content: center; font-weight: 750; font-size: 14px; background: var(--surface-2);
           color: var(--ice); border: 1px solid rgba(91,184,255,0.4); margin-bottom: 8px; }
.step p { color: var(--ink-2); margin: 0; font-size: 14px; }
.go { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
.go a { display: block; background: var(--surface-1); border: 1px solid var(--border); border-radius: 14px;
        padding: 18px 20px; color: var(--ink); transition: border-color .15s, transform .15s; }
.go a:hover { border-color: var(--ice); transform: translateY(-2px); text-decoration: none; }
.go a h3 { font-size: 17px; margin-bottom: 6px; }
.go a p { color: var(--ink-2); margin: 0 0 10px; font-size: 14px; }
.go a .go-more { color: var(--ice); font-size: 14px; font-weight: 600; }
.who { display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px; }
.who p { color: var(--ink-2); margin: 0; font-size: 14px; }
.section-title { font-size: 13px; font-weight: 700; color: var(--muted); text-transform: uppercase;
                 letter-spacing: 0.12em; margin: 30px 0 12px; }

/* Shot detail */
.shot-head { display: grid; grid-template-columns: 1fr 1.15fr; gap: 24px; align-items: start; }
.shot-head h1 { font-size: 30px; margin: 0 0 4px; letter-spacing: -0.02em; }
.shot-head .meta { color: var(--ink-2); margin-bottom: 14px; }
.two { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }

/* How it works: feature list and validation */
.flegend { display: flex; gap: 18px; flex-wrap: wrap; font-size: 13px; color: var(--ink-2); margin-bottom: 10px; }
.flegend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 6px; vertical-align: -1px; }
.frow { display: grid; grid-template-columns: minmax(200px, 1.1fr) 130px 1.4fr; gap: 16px; align-items: center;
        padding: 9px 0; border-bottom: 1px solid var(--grid); }
.fname { font-weight: 600; }
.fhint { font-size: 12.5px; color: var(--muted); }
.feff { font-size: 13px; font-weight: 600; }
.feff.pos { color: var(--up); } .feff.neg { color: var(--down); } .feff.zero { color: var(--muted); }
.fbarline { display: flex; align-items: center; gap: 9px; }
.ftrack { display: flex; gap: 2px; height: 12px; min-width: 10px; }
.seg { border-radius: 3px; min-width: 4px; }
.fcount { font-size: 13px; font-variant-numeric: tabular-nums; color: var(--ink-2); min-width: 28px; }
.vrow { display: grid; grid-template-columns: 210px minmax(0, 1fr) 280px; gap: 16px; align-items: center;
        padding: 10px 0; border-bottom: 1px solid var(--grid); }
.vnote { font-size: 13px; color: var(--ink-2); }
.legend-inline { display: flex; gap: 18px; flex-wrap: wrap; font-size: 13px; color: var(--ink-2); margin: 0 0 8px; }
.legend-inline i { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 6px; vertical-align: -1px; }

/* Goals page */
.g-panel-head { display: flex; gap: 12px; align-items: baseline; flex-wrap: wrap; }
.g-panel-head h2 { margin: 0; }
.g-scenarios { display: flex; gap: 8px; flex-wrap: wrap; margin: 12px 0 4px; }
.g-btn { padding: 7px 14px; border-radius: 999px; border: 1px solid var(--border);
         font-size: 14px; color: var(--ink-2); background: var(--plane); }
.g-btn:hover { border-color: var(--ice); color: var(--ink); text-decoration: none; }
.g-btn.on { background: var(--ice); border-color: var(--ice); color: #06101e; font-weight: 650; }
.g-banner { margin: 12px 0 0; padding: 9px 14px; border-radius: 9px; font-size: 14px;
            background: rgba(242,193,78,0.12); border: 1px solid rgba(242,193,78,0.3); }
.g-groups { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 10px 28px; margin: 12px 0; }
.g-group { display: flex; justify-content: space-between; align-items: center; gap: 12px;
           padding: 8px 0; border-bottom: 1px solid var(--grid); }
.g-group .muted { font-size: 12.5px; }
.g-seg { display: inline-flex; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; flex: none; }
.g-seg input { position: absolute; opacity: 0; pointer-events: none; }
.g-seg span { display: block; padding: 4px 10px; font-size: 12.5px; cursor: pointer; color: var(--ink-2); }
.g-seg label + label span { border-left: 1px solid var(--border); }
.g-seg input:checked + span { background: var(--ice); color: #06101e; font-weight: 650; }
.g-seg input:focus-visible + span { outline: 2px solid var(--ice); }
.g-search { display: flex; gap: 10px; align-items: center; margin: 4px 0 14px; flex-wrap: wrap; }
.g-search input { flex: 1; min-width: 220px; max-width: 420px; }
.g-tabs { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; margin-bottom: 12px; }
.g-tabs a { padding: 7px 14px; border-radius: 9px; color: var(--ink-2); font-size: 14px; }
.g-tabs a:hover { background: var(--surface-1); text-decoration: none; }
.g-tabs a.on { background: var(--surface-2); color: var(--ink); font-weight: 650; box-shadow: inset 0 -2px 0 var(--ice); }
.g-tabs .muted { margin-left: 10px; font-size: 13.5px; }
.g-table td { vertical-align: middle; }
.g-name { font-weight: 650; font-size: 15px; color: var(--ink); }
.g-xg { display: flex; align-items: center; gap: 12px; white-space: nowrap; }
.g-delta { font-size: 16px; font-weight: 700; }
.g-delta.up { color: var(--up); } .g-delta.down { color: var(--down); } .g-delta.flat { color: var(--muted); }
.g-when, .g-rank { white-space: nowrap; }
.g-split { font-size: 12px; white-space: nowrap; }
.watch { white-space: nowrap; font-size: 13.5px; color: var(--ink-2); padding: 5px 10px;
         border: 1px solid var(--border); border-radius: 8px; }
.watch:hover { color: var(--ink); border-color: var(--ice); text-decoration: none; }

@media (max-width: 900px) {
  main { padding: 16px; } header { padding: 10px 16px; }
  .hero, .shot-head, .two, .steps, .go, .who { grid-template-columns: 1fr; }
  .hero h1 { font-size: 32px; }
  .frow, .vrow { grid-template-columns: 1fr; gap: 4px; }
  th, td { padding: 8px 6px; }
  .hide-sm { display: none; }
  .brand .tag { display: none; }
}
`;

/** A puck seen from a low angle: the logo mark. */
const PUCK = `<svg width="30" height="22" viewBox="0 0 30 22" aria-hidden="true">
  <ellipse cx="15" cy="14" rx="13" ry="6" fill="#1d2f4b"/>
  <rect x="2" y="8" width="26" height="6" fill="#1d2f4b"/>
  <ellipse cx="15" cy="8" rx="13" ry="6" fill="#2b4468" stroke="#5bb8ff" stroke-width="1.5"/>
</svg>`;

const NAV = [
  ["/", "Home"],
  ["/goals", "Goals"],
  ["/shots", "Shot explorer"],
  ["/how", "How it works"],
] as const;

export function page(title: string, active: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · xG+ Commentary</title><style>${CSS}</style></head><body>
<header>
  <a class="brand" href="/">${PUCK}<span class="word">xG<b>+</b> Commentary</span>
    <span class="tag">Shot quality, as the broadcast saw it</span></a>
  <nav>${NAV.map(([h, l]) => `<a href="${h}" class="${active === h ? "on" : ""}">${l}</a>`).join("")}</nav>
</header>
<main>${body}</main>
<footer>Shot locations and baseline xG from <a href="https://moneypuck.com" target="_blank" rel="noreferrer">MoneyPuck.com</a>.
  Commentary from NHL full-game broadcasts. Shot tracking used to check our results by
  All Three Zones (Corey Sznajder). A student project by hockey_xg_ai.</footer>
</body></html>`;
}

/** The standard page opening: a small label, a plain-language title, and what to do here. */
export function intro(eyebrow: string, title: string, paras: string[], howto?: string[]): string {
  return `<section class="intro">
    <div class="eyebrow">${esc(eyebrow)}</div>
    <h1>${esc(title)}</h1>
    ${paras.map((p) => `<p>${p}</p>`).join("")}
    ${howto?.length ? `<div class="howto">${howto.map((h) => `<span>${h}</span>`).join("")}</div>` : ""}
  </section>`;
}
