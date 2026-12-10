/**
 * The xG dashboard, on its own port so the Flask ops dashboard at :5057 stays what it is.
 *
 *   npm run dash        -> http://127.0.0.1:5058
 *
 * Server-rendered: every page is one SQL query and some HTML, which keeps it honest about what
 * is actually in the database and means it works with JavaScript off.
 *
 * Pages, in the order a first-time visitor should meet them:
 *   /        Home: what xG is, what it misses, what we add, and where to go next
 *   /goals   Every goal re-ranked by what the commentators said
 *   /shots   Every shot, MoneyPuck's chance next to ours
 *   /shot/…  One shot: the clip, the commentary, and what moved the number
 *   /how     How the number is made, and how we checked it
 */

import { serve } from "@hono/node-server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Hono, type Context, type Next } from "hono";
import { timingSafeEqual } from "node:crypto";
import { assertSchema, loadEnv, query, REPO_ROOT } from "./db.ts";
import { esc, intro, page } from "./views/layout.ts";
import { deltaBar, featureTable, reliabilityChart, type RelBin } from "./views/charts.ts";
import { chips } from "./views/chips.ts";
import { COEFF_VERSION, FITTED, HELD_AT_ZERO, logit, sigmoid, WEIGHTS } from "./coefficients.ts";
import { featureDef, FEATURES } from "./vocabulary.ts";
import type { ScoredFeature } from "./coefficients.ts";
import { fetchGoals, GROUPS, liveCodes, refineGoals, usableFeatures, type RefinedGoal } from "./goals.ts";
import { featureLabel } from "./views/labels.ts";
import { gameLabel, type GameInfo } from "./views/gameLabel.ts";

/**
 * A shared secret, required only when the dashboard listens beyond this machine.
 *
 * The pages show the caption text the project keeps to itself, so binding to anything other than
 * localhost without a gate would publish it. Checked in constant time, and accepted either as a
 * header or as ?key= so a link can be opened on a phone.
 */
function gate(token: string) {
  const expected = Buffer.from(token);
  const ok = (given: string | undefined) => {
    if (!given) return false;
    const got = Buffer.from(given);
    return got.length === expected.length && timingSafeEqual(got, expected);
  };
  return async (c: Context, next: Next) => {
    const url = new URL(c.req.url);
    if (ok(c.req.header("x-dash-key") ?? undefined) || ok(url.searchParams.get("key") ?? undefined)) {
      return next();
    }
    return c.text("Not authorised. Append ?key=... or send an X-Dash-Key header.", 401);
  };
}

loadEnv();  // the key has to be known before the routes are registered, see below
const app = new Hono();

// Registered before every route: Hono runs middleware in declaration order, so a guard added
// after the routes guards nothing.
const DASH_KEY = process.env.XG_DASH_KEY ?? "";
if (DASH_KEY) app.use("*", gate(DASH_KEY));


/**
 * The moment, embedded.
 *
 * A watch-page link carries the time in `t=`, but YouTube only acts on it when the page loads
 * fresh: if that video is already open the player keeps its own position and the link appears to
 * do nothing. The embed player takes `start=` and always honours it, so the detail page plays
 * the moment itself rather than relying on a link that may be ignored.
 *
 * youtube-nocookie.com is the same player without the tracking cookies, which suits a project
 * that keeps its YouTube data to itself.
 */
const clip = (videoId: string, atSec: number, label: string): string => {
  const start = Math.max(Math.trunc(atSec) - 5, 0); // 5 s early, for the build-up
  return `<div class="clip"><iframe
      src="https://www.youtube-nocookie.com/embed/${esc(videoId)}?start=${start}&rel=0"
      title="${esc(label)}" loading="lazy" allowfullscreen
      allow="accelerometer; clipboard-write; encrypted-media; picture-in-picture"></iframe></div>`;
};

const fmtN = (n: number) => n.toLocaleString("en");

/** Rows per page. The corpus is a couple of thousand shots, so the list has to page. */
const PAGE = 200;

/** "1-200 of 2,009", with previous/next that keep the current filters. */
const pager = (path: string, params: URLSearchParams, page: number, total: number): string => {
  const from = total === 0 ? 0 : page * PAGE + 1;
  const to = Math.min((page + 1) * PAGE, total);
  const link = (p: number, label: string, on: boolean) => {
    if (!on) return `<span class="muted">${label}</span>`;
    const q = new URLSearchParams(params);
    q.set("page", String(p));
    return `<a href="${path}?${q}">${label}</a>`;
  };
  return `<span class="muted at">${fmtN(from)}–${fmtN(to)} of ${fmtN(total)}</span>
    ${link(page - 1, "‹ prev", page > 0)} ${link(page + 1, "next ›", to < total)}`;
};

const pct = (n: number | null | undefined, d = 1) =>
  n === null || n === undefined ? "–" : `${(n * 100).toFixed(d)}%`;
const signedPts = (n: number | null | undefined) =>
  n === null || n === undefined ? "–" : `${n >= 0 ? "+" : "−"}${(Math.abs(n) * 100).toFixed(1)}`;
const fmt = (n: number) => n.toLocaleString("en-US");

const ordinal = (n: number) => {
  const s = ["th", "st", "nd", "rd"], v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
};
const periodName = (p: number | null) =>
  p === null ? "" : p <= 3 ? `${ordinal(p)} period` : p === 4 ? "OT" : `${p - 3}OT`;
const resultPill = (result: string) =>
  result === "GOAL" ? `<span class="pill goal">GOAL</span>`
    : `<span class="pill">${result === "MISS" ? "Missed net" : "Saved"}</span>`;

/** What MoneyPuck recorded about a shot: the inputs its xG is built from. */
interface MpRow {
  mp_type: string | null; mp_dist: number | null; mp_angle: number | null;
  mp_x: number | null; mp_y: number | null; mp_off_wing: boolean | null;
  mp_hand: string | null; mp_goalie: string | null; mp_on_goal: boolean | null;
  mp_rebound: boolean | null; mp_empty: boolean | null;
  mp_last_event: string | null; mp_tsle: number | null;
  mp_home_sk: number | null; mp_away_sk: number | null; mp_is_home: boolean | null;
}

/** How the NHL feed names the event a shot followed, in words a reader does not have to decode. */
const LAST_EVENT: Record<string, string> = {
  FAC: "a faceoff", HIT: "a hit", GIVE: "a giveaway", TAKE: "a takeaway",
  BLOCK: "a blocked shot", SHOT: "a shot", MISS: "a missed shot", GOAL: "a goal",
  PENL: "a penalty", STOP: "a stoppage", DELPEN: "a delayed penalty",
};

/**
 * The recorded row, above the commentary it is meant to be read against.
 *
 * Every field here is something the annotator is explicitly told not to report (see
 * ALREADY_IN_MODEL), so showing them is what lets a reader check that a tag earned its
 * adjustment rather than restating the location. Rendered only when the shot matched a
 * MoneyPuck row; the join is LEFT, so that is not guaranteed.
 */
function mpFacts(r: MpRow): string {
  if (r.mp_dist === null && r.mp_angle === null && r.mp_x === null) return "";
  const item = (k: string, v: string, off = false) =>
    `<div><div class="k">${k}</div><div class="v${off ? " off" : ""}">${v}</div></div>`;
  const parts: string[] = [];
  if (r.mp_dist !== null) parts.push(item("Distance", `${r.mp_dist.toFixed(1)} ft`));
  // Sign is which side of the ice, not a magnitude, so show it as a direction instead.
  if (r.mp_angle !== null) {
    const a = Math.abs(r.mp_angle).toFixed(1);
    parts.push(item("Angle", `${a}°${r.mp_angle === 0 ? "" : r.mp_angle > 0 ? " L" : " R"}`));
  }
  if (r.mp_x !== null && r.mp_y !== null) parts.push(item("Location", `x ${r.mp_x}, y ${r.mp_y}`));
  if (r.mp_type) parts.push(item("Recorded type", esc(r.mp_type)));
  if (r.mp_hand) parts.push(item("Shoots", r.mp_hand === "L" ? "Left" : "Right"));
  if (r.mp_off_wing !== null) {
    parts.push(item("Wing", r.mp_off_wing ? "Off wing" : "Strong side", !!r.mp_off_wing));
  }
  // Strength from the shooting team's point of view, which is the way it is talked about.
  if (r.mp_home_sk !== null && r.mp_away_sk !== null && r.mp_is_home !== null) {
    const us = r.mp_is_home ? r.mp_home_sk : r.mp_away_sk;
    const them = r.mp_is_home ? r.mp_away_sk : r.mp_home_sk;
    parts.push(item("Strength", `${us}v${them}`, us !== them));
  }
  if (r.mp_goalie) parts.push(item("Goalie", esc(r.mp_goalie)));
  if (r.mp_last_event) {
    const ev = LAST_EVENT[r.mp_last_event] ?? esc(r.mp_last_event.toLowerCase());
    parts.push(item("Came after", `${ev}${r.mp_tsle === null ? "" : `, ${r.mp_tsle}s`}`));
  }
  const flags = [
    r.mp_rebound ? "rebound" : null,
    r.mp_empty ? "empty net" : null,
    r.mp_on_goal === false ? "did not reach the net" : null,
  ].filter(Boolean);
  if (flags.length) parts.push(item("Also recorded", flags.join(" · "), true));

  return `
  <div class="card" style="margin-top:8px">
    <h2>What the data already recorded</h2>
    <p class="lede small">MoneyPuck's chance is built from these. The annotator is told to ignore
       every one of them, so anything the commentary is credited for below has to be something
       this row does not contain.</p>
    <div class="facts">${parts.join("")}</div>
  </div>`;
}

interface ListRow {
  game_id: string; event_id: string; shooter: string | null; result: string; period: number;
  clock: string; team: string | null; x_goal: number; xg_adjusted_pre: number;
  xg_adjusted_full: number; delta_pre: number; delta_full: number; relevance: number;
  summary: string | null; features: ScoredFeature[] | null; youtube_url: string;
  outcome_leaked: boolean; video_id: string; video_time: string;
  seq_pos?: number; seq_len?: number; seq_span?: number;
}

/** Every game in the warehouse, keyed by id, for readable names. */
async function gameMap(): Promise<Map<string, GameInfo>> {
  const rows = await query<GameInfo>(
    `SELECT game_id::text AS game_id, to_char(game_date, 'YYYY-MM-DD') AS game_date,
            away_team, home_team, away_goals, home_goals
       FROM games ORDER BY game_date, game_id`,
  );
  return new Map(rows.map((g) => [g.game_id, g]));
}

/**
 * Label runs of shots that happen within a few seconds of each other.
 *
 * Hockey produces genuine scrambles -- a shot, a rebound, another rebound, all inside two
 * seconds -- and their video links are then nearly identical. Without a marker those rows read
 * as duplicated data. This is gaps-and-islands over video_sec: a gap longer than SEQ_GAP starts
 * a new sequence, and each row learns its position in its own.
 */
const SEQ_GAP = 6;
const SEQ_CTE = `
  WITH marked AS (
    SELECT game_id, event_id, video_sec,
           CASE WHEN video_sec - LAG(video_sec) OVER w > ${SEQ_GAP}
                  OR LAG(video_sec) OVER w IS NULL THEN 1 ELSE 0 END AS starts
      FROM shot_commentary_split
    WINDOW w AS (PARTITION BY game_id ORDER BY video_sec)
  ), grouped AS (
    SELECT game_id, event_id, video_sec,
           SUM(starts) OVER (PARTITION BY game_id ORDER BY video_sec
                             ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS grp
      FROM marked
  ), seq AS (
    SELECT game_id, event_id,
           ROW_NUMBER() OVER (PARTITION BY game_id, grp ORDER BY video_sec) AS seq_pos,
           COUNT(*)    OVER (PARTITION BY game_id, grp) AS seq_len,
           (MAX(video_sec) OVER (PARTITION BY game_id, grp)
            - MIN(video_sec) OVER (PARTITION BY game_id, grp)) AS seq_span
      FROM grouped
  )`;

/** "2nd of 3 shots in 2s" -- so a repeated timestamp reads as a scramble, not a glitch. */
const seqBadge = (pos: number, len: number, span: number): string => {
  if (!len || len < 2) return "";
  const nth = ["", "1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th"][pos] ?? `${pos}th`;
  return `<span class="seq" title="A scramble: ${len} shots within ${Math.round(span)} seconds, so their video links all land in nearly the same moment.">${nth} of ${len} in ${Math.round(span)}s</span>`;
};

/**
 * Codes that can actually move a number. Needed because calibration applies a global intercept
 * to every row, so "delta is non-zero" would count all of them -- what we want to report is
 * "the commentary moved this shot".
 */
const WEIGHTED_CODES = Object.entries(WEIGHTS).filter(([, w]) => w !== 0).map(([c]) => c);
const MOVED = `EXISTS (SELECT 1 FROM jsonb_array_elements(c.features) f
                        WHERE f->>'code' = ANY($1))`;

/**
 * The outside check: commentary-style details (screens, passes, breakaways) taken from All Three
 * Zones' hand tracking and fit against real outcomes on held-out games. Only the summary CSVs in
 * results/ are read -- they are the committed, shareable output; the shot-level A3Z data is not
 * in the repo. Missing files just hide the section.
 */
interface EvalRow { group: string; model: string; shots: number; actual: number; predicted: number; logloss: number }
function readA3zEval(): { rows: EvalRow[]; inApp: ReadonlySet<string> } | null {
  try {
    const dir = join(REPO_ROOT, "results", "a3z_fit_2024_no_constant");
    const lines = readFileSync(join(dir, "evaluation.csv"), "utf8").trim().split("\n").slice(1);
    const rows = lines.map((l) => {
      const [group, model, shots, actual, predicted, logloss] = l.split(",");
      return { group: group!, model: model!, shots: Number(shots), actual: Number(actual),
               predicted: Number(predicted), logloss: Number(logloss) };
    });
    // Show every detail the app has a fitted weight for. weights.csv's used_in_app column was written
    // when odd_man_rush was fit-only, so it is stale; coefficients.ts is the source of truth.
    return { rows, inApp: FITTED };
  } catch {
    return null;
  }
}
const evalOf = (rows: EvalRow[], group: string, model: string) =>
  rows.find((r) => r.group === group && r.model === model);

// ---------------------------------------------------------------------------------------------
// Home

app.get("/", async (c) => {
  const [agg] = await query<{ n: number; goals: number; moved: number; games: number; playoff: number }>(
    `SELECT COUNT(*)::int AS n,
            COUNT(*) FILTER (WHERE s.goal)::int AS goals,
            COUNT(*) FILTER (WHERE ${MOVED})::int AS moved,
            COUNT(DISTINCT c.game_id)::int AS games,
            COUNT(DISTINCT c.game_id) FILTER (WHERE substr(c.game_id::text, 5, 2) = '03')::int AS playoff
       FROM commentary_xg c JOIN shot_commentary_split s USING (game_id, event_id)`,
    [WEIGHTED_CODES],
  );
  const n = agg?.n ?? 0;

  // A worked example: the goal the commentary lifted most from a modest starting chance.
  const goals = await fetchGoals();
  const ours = refineGoals(goals);
  const example = [...ours.goals]
    .filter((r) => r.featureShift > 0 && r.xgBase < 0.25)
    .sort((a, b) => (b.xgRefined - b.xgBase) - (a.xgRefined - a.xgBase))[0];
  const games = await gameMap();

  const exampleCard = example ? (() => {
    const g = example.goal;
    const gi = games.get(String(g.game_id));
    const tags = liveCodes(example)
      .map((l) => `<span class="tag ${l.applied > 0 ? "up" : "down"}">${l.applied > 0 ? "↑" : "↓"} ${esc(featureLabel(l.code))}</span>`)
      .join("");
    return `<div class="example">
      <div class="k">Example</div>
      <h3 style="font-size:20px;margin:6px 0 2px">${esc(g.shooter ?? "Goal")}</h3>
      <div class="muted small">${gi ? esc(gameLabel(gi)) : ""}</div>
      <div class="compare">
        <div><div class="n base">${pct(example.xgBase, 0)}</div><div class="lab">MoneyPuck</div></div>
        <div class="arrow">→</div>
        <div><div class="n up">${pct(example.xgRefined, 0)}</div><div class="lab">With commentary</div></div>
      </div>
      <div style="margin-bottom:12px">${tags}</div>
      <a href="/shot/${g.game_id}/${g.event_id}">▶ Watch the goal and read the call</a>
    </div>`;
  })() : "";

  const a3z = readA3zEval();
  const found = a3z ? (() => {
    const pick = (code: string, label: string) => {
      const mp = evalOf(a3z.rows, code, "xg_moneypuck");
      return mp ? `<div class="tile"><div class="k">${label}</div>
        <div class="v">${pct(mp.predicted, 0)} <span class="muted" style="font-size:18px">vs</span> ${pct(mp.actual, 0)}</div>
        <div class="sub">MoneyPuck's chance vs. how often they actually went in (${fmt(mp.shots)} shots)</div></div>` : "";
    };
    const mp = evalOf(a3z.rows, "all shots", "xg_moneypuck");
    const adj = evalOf(a3z.rows, "all shots", "xg_adjusted");
    const better = mp && adj ? ((mp.logloss - adj.logloss) / mp.logloss) * 100 : 0;
    return `<div class="section-title">What we found</div>
      <p class="lede">We checked the idea against ${mp ? fmt(mp.shots) : "thousands of"} shots that
        All Three Zones tracked by hand, from games our model never saw. Location-only xG
        <strong>underrates</strong> the plays commentators talk about most, and when those details are
        known, adding them makes the predictions more accurate:</p>
      <div class="tiles">
        ${pick("screen_opponent", "Screened goalie")}
        ${pick("cross_ice_pass", "Cross-ice pass")}
        ${pick("breakaway", "Breakaway")}
        <div class="tile"><div class="k">Adding those details</div>
          <div class="v" style="color:var(--up)">${better.toFixed(0)}% less error</div>
          <div class="sub">than MoneyPuck alone, on games held back for testing (log loss)</div></div>
      </div>`;
  })() : "";

  const body = `
  <section class="hero">
    <div>
      <div class="intro" style="margin:0"><div class="eyebrow">Expected goals, with context</div></div>
      <h1>Not every shot from the same spot is the <em>same chance</em>.</h1>
      <p><strong>Expected goals (xG)</strong> is how teams, media and analysts rate a scoring chance:
         the probability a shot goes in, based mostly on where it was taken from.
         It can't see what the broadcast sees: a goalie screened by traffic, a cross-ice pass
         that pulls him out of position, a player alone on a breakaway.</p>
      <p>We use AI to read the play-by-play commentary for each shot, pick out those details,
         and adjust the chance up or down.</p>
      <div class="cta">
        <a class="primary" href="/goals">Explore the goals</a>
        <a class="secondary" href="/how">How it works</a>
      </div>
    </div>
    ${exampleCard}
  </section>

  <div class="tiles">
    <div class="tile"><div class="k">NHL games</div><div class="v">${agg?.games ?? 0}</div>
      <div class="sub">${agg?.playoff ?? 0} playoff, ${(agg?.games ?? 0) - (agg?.playoff ?? 0)} regular season</div></div>
    <div class="tile"><div class="k">Shots analysed</div><div class="v">${fmt(n)}</div>
      <div class="sub">each matched to the broadcast</div></div>
    <div class="tile"><div class="k">Goals</div><div class="v">${fmt(agg?.goals ?? 0)}</div>
      <div class="sub">with video you can watch here</div></div>
    <div class="tile"><div class="k">Changed by the commentary</div><div class="v">${fmt(agg?.moved ?? 0)}</div>
      <div class="sub">${n ? Math.round(((agg?.moved ?? 0) / n) * 100) : 0}% of shots had a detail worth adjusting for</div></div>
  </div>

  <div class="section-title">How it works, in three steps</div>
  <div class="steps">
    <div class="step"><div class="n">1</div><h3>Start with MoneyPuck</h3>
      <p>A public xG model. It knows the shot's location, type and game situation.</p></div>
    <div class="step"><div class="n">2</div><h3>Listen to the call</h3>
      <p>We line up each shot with what the broadcasters said, and AI tags what they describe:
         screens, passes, breakaways, a goalie caught out.</p></div>
    <div class="step"><div class="n">3</div><h3>Adjust the chance</h3>
      <p>Each tag nudges the chance up or down by a set amount. Every change can be traced back
         to the exact words that caused it.</p></div>
  </div>

  ${found}

  <div class="section-title">Who it's for</div>
  <div class="card who">
    <div><h3>Coaches and analysts</h3><p>Find the dangerous chances your xG report scored as routine, and
      the "good" chances that were really low percentage.</p></div>
    <div><h3>Broadcasters and media</h3><p>Explain why a goal was likely, in the same words the
      commentators used, with the clip one click away.</p></div>
    <div><h3>Scouts and front offices</h3><p>Credit the passes and screens that create chances, which
      location-only numbers miss.</p></div>
  </div>

  <div class="section-title">Start here</div>
  <div class="go">
    <a href="/goals"><h3>Goals</h3><p>All ${fmt(agg?.goals ?? 0)} goals, ranked by how good a chance each one really was.
      Try what-if scenarios.</p><span class="go-more">Open Goals →</span></a>
    <a href="/shots"><h3>Shot explorer</h3><p>Every shot, MoneyPuck's chance next to ours. Sort by the
      biggest changes and watch the clips.</p><span class="go-more">Open the explorer →</span></a>
    <a href="/how"><h3>How it works</h3><p>What the commentary can tell us, how much each detail counts,
      and how we checked it.</p><span class="go-more">Read more →</span></a>
  </div>`;
  return c.html(page("Home", "/", body));
});

// ---------------------------------------------------------------------------------------------
// Shot explorer

app.get("/shots", async (c) => {
  const sort = c.req.query("sort") ?? "change";
  const game = c.req.query("game") ?? "";
  const show = c.req.query("show") ?? "changed";
  const search = (c.req.query("q") ?? "").trim();
  const pre = show === "pre";
  const dcol = pre ? "c.delta_pre" : "c.delta_full";
  const order =
    { change: `abs(${dcol}) DESC`, up: `${dcol} DESC`, down: `${dcol} ASC`,
      xg: "c.x_goal DESC", time: "c.game_id, s.video_sec" }[sort] ?? `abs(${dcol}) DESC`;

  const pageNo = Math.max(0, Number(c.req.query("page") ?? 0) | 0);
  const where: string[] = [];
  const params: unknown[] = [];
  if (game) { params.push(game); where.push(`c.game_id::text = $${params.length}`); }
  if (show === "changed" || pre) {
    params.push(WEIGHTED_CODES);
    where.push(`EXISTS (SELECT 1 FROM jsonb_array_elements(c.features) f
                         WHERE f->>'code' = ANY($${params.length})${pre ? " AND f->>'source' = 'pre'" : ""})`);
  }
  if (show === "goals") where.push("s.goal");
  if (search) {
    // Same matching as the Goals search: part of the shooter's name, the team, or the game id.
    params.push(`%${search.replace(/[\\%_]/g, "\\$&")}%`);
    where.push(`concat_ws(' ', s.shooter, s.team, c.game_id::text) ILIKE $${params.length}`);
  }

  const rows = await query<ListRow>(
    `${SEQ_CTE}
     SELECT c.game_id, c.event_id, s.shooter, s.result, s.period, s.clock, s.team,
            c.x_goal, c.xg_adjusted_pre, c.xg_adjusted_full, c.delta_pre, c.delta_full,
            c.relevance, c.summary, c.features, c.youtube_url, c.outcome_leaked,
            c.video_id, s.video_time,
            q.seq_pos, q.seq_len, q.seq_span
       FROM commentary_xg c
       JOIN shot_commentary_split s USING (game_id, event_id)
       JOIN seq q USING (game_id, event_id)
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY ${order} LIMIT 300`,
    params,
  );
  const games = await gameMap();
  const delta = (r: ListRow) => (pre ? r.delta_pre : r.delta_full);
  const after = (r: ListRow) => (pre ? r.xg_adjusted_pre : r.xg_adjusted_full);
  const maxDelta = Math.max(...rows.map((r) => Math.abs(delta(r))), 0.01);
  const opt = (v: string, l: string, cur: string) => `<option value="${v}"${v === cur ? " selected" : ""}>${l}</option>`;

  const body = `
  ${intro("Shot explorer", "Every shot, MoneyPuck’s chance next to ours",
    [`Each row is one shot. <strong>MoneyPuck</strong> is the standard chance of scoring, from the shot's location and type.
      <strong>With commentary</strong> is that chance after we account for what the broadcasters described.
      Most shots barely move; the interesting ones are where the commentary noticed something the location missed.`],
    [`<span><b style="color:var(--up)">Blue</b> = the commentary made it a better chance</span>`,
     `<span><b style="color:var(--down)">Red</b> = a worse chance</span>`,
     `<span>Hover a tag to see the exact words</span>`,
     `<span>Click a name to watch the clip</span>`])}

  <form class="filters" method="get">
    <select name="show" aria-label="Which shots" onchange="this.form.submit()">
      ${opt("changed", "Shots the commentary changed", show)}
      ${opt("goals", "Goals only", show)}
      ${opt("all", "All shots", show)}
      ${opt("pre", "Changed by what was said before the shot", show)}
    </select>
    <select name="game" aria-label="Game" onchange="this.form.submit()"><option value="">All games</option>
      ${[...games.values()].map((g) => opt(g.game_id, esc(gameLabel(g)), game)).join("")}
    </select>
    <select name="sort" aria-label="Sort" onchange="this.form.submit()">
      ${opt("change", "Biggest change", sort)}${opt("up", "Most raised", sort)}${opt("down", "Most lowered", sort)}
      ${opt("xg", "Best chance (MoneyPuck)", sort)}${opt("time", "In game order", sort)}
    </select>
    <input type="search" name="q" value="${esc(search)}" placeholder="Search a player or team" aria-label="Search shots">
    <button type="submit">Search</button>
    ${search ? `<a href="/shots?${new URLSearchParams({ show, game, sort }).toString()}">Clear</a>` : ""}
    <span class="muted small">${rows.length === 300 ? "Top 300" : rows.length} shot${rows.length === 1 ? "" : "s"}</span>
  </form>
  ${pre ? `<p class="g-banner" style="margin-bottom:14px">Showing only what was said <strong>before</strong> the puck was shot.
     That talk can't know the result, so it's the fairest test, but commentators describe much more on the replay.</p>` : ""}

  <div class="card">
  ${rows.length === 0 ? `<p class="empty">No shots match these filters.</p>` : `
  <table>
    <thead><tr>
      <th>Shot</th>
      <th class="num">MoneyPuck</th>
      <th class="num">With commentary</th>
      <th>Change</th>
      <th class="hide-sm">What the commentary noticed</th><th></th>
    </tr></thead>
    <tbody>
    ${rows.map((r) => {
      const gi = games.get(String(r.game_id));
      const d = delta(r);
      return `<tr>
      <td><a href="/shot/${r.game_id}/${r.event_id}" class="g-name">${esc(r.shooter ?? "Unknown")}</a> ${resultPill(r.result)}
          <div class="muted small" style="white-space:nowrap" title="${gi ? esc(gameLabel(gi)) : ""}">${esc(r.team ?? "")} · ${periodName(r.period)}, ${esc(r.clock)}</div>
          <div class="muted small">${gi?.away_team ? `${esc(gi.away_team)} @ ${esc(gi.home_team)}` : ""}
            ${seqBadge(r.seq_pos ?? 0, r.seq_len ?? 0, r.seq_span ?? 0)}</div></td>
      <td class="num">${pct(r.x_goal)}</td>
      <td class="num"><strong>${pct(after(r))}</strong></td>
      <td><div class="g-xg">${deltaBar(d, maxDelta)}<span class="g-delta ${Math.abs(d) < 0.0005 ? "flat" : d > 0 ? "up" : "down"}" style="font-size:14px">${signedPts(d)}</span></div></td>
      <td class="hide-sm"><div class="small" style="color:var(--ink-2)">${esc(r.summary ?? "")}</div>
          <div>${chips(r.features, pre ? "pre" : undefined)}</div></td>
      <td><a href="/shot/${r.game_id}/${r.event_id}" class="watch">▶ Watch</a></td>
    </tr>`;
    }).join("")}
    </tbody>
  </table>`}
  </div>
  <p class="muted small">Changes are in percentage points: 4.0% → 9.0% is +5.0.</p>`;
  return c.html(page("Shot explorer", "/shots", body));
});

// The old addresses still work.
app.get("/pre", (c) => c.redirect("/shots?show=pre"));
app.get("/summary", (c) => c.redirect("/how"));

// ---------------------------------------------------------------------------------------------
// One shot

app.get("/shot/:game/:event", async (c) => {
  const rows = await query<ListRow & {
    explanation: string | null; commentary_pre: string | null; commentary_post: string | null;
    model: string | null; provider: string | null; coeff_version: string | null; video_sec: number;
    video_id: string;
    attribution_confidence: number | null; commentary_quality: string | null;
    leak_note: string | null; video_time: string;
    // The row as MoneyPuck recorded it. Shown on the page because every one of these is a thing
    // the annotator is told not to re-report, so it is also the reader's check on what the
    // commentary is being credited for.
    mp_type: string | null; mp_dist: number | null; mp_angle: number | null;
    mp_x: number | null; mp_y: number | null; mp_off_wing: boolean | null;
    mp_hand: string | null; mp_goalie: string | null; mp_on_goal: boolean | null;
    mp_rebound: boolean | null; mp_empty: boolean | null;
    mp_last_event: string | null; mp_tsle: number | null;
    mp_home_sk: number | null; mp_away_sk: number | null; mp_is_home: boolean | null;
  }>(
    `SELECT c.*, s.shooter, s.result, s.period, s.clock, s.team, s.video_time, s.video_sec,
            sh.shot_type AS mp_type, sh.shot_distance AS mp_dist, sh.shot_angle AS mp_angle,
            sh.x_cord_adjusted AS mp_x, sh.y_cord_adjusted AS mp_y,
            sh.off_wing AS mp_off_wing, sh.shooter_left_right AS mp_hand,
            sh.goalie_name_for_shot AS mp_goalie, sh.shot_was_on_goal AS mp_on_goal,
            sh.shot_rebound AS mp_rebound, sh.shot_on_empty_net AS mp_empty,
            sh.last_event_category AS mp_last_event, sh.time_since_last_event AS mp_tsle,
            sh.home_skaters_on_ice AS mp_home_sk, sh.away_skaters_on_ice AS mp_away_sk,
            sh.is_home_team AS mp_is_home
       FROM commentary_xg c JOIN shot_commentary_split s USING (game_id, event_id)
       LEFT JOIN shots sh USING (game_id, event_id)
      WHERE c.game_id = $1 AND c.event_id = $2`,
    [c.req.param("game"), c.req.param("event")],
  );
  const r = rows[0];
  if (!r) return c.html(page("Not found", "", `<p class="empty">We don't have that shot. <a href="/shots">Back to the explorer</a></p>`), 404);
  const gi = (await gameMap()).get(String(r.game_id));

  /*
   * For a goal, the number shown here is the goals model's, so that clicking a row on /goals
   * does not change the figure. They are not the same quantity: refineGoals holds the total of
   * all 214 goals at MoneyPuck's, so a goal's refined chance depends on the whole set and comes
   * out of a rebalance fitted across goals alone (alpha ~= -0.35). The stored xg_adjusted_full
   * balances across all 3022 shots instead (alpha_full, since 0007), and goals are the subset the
   * commentary raises most, so within the goals it still totals above the baseline. Neither is
   * wrong; they answer different questions. The goals page is what a reader arrives from, so its
   * figure is the one shown here and the stored one moves into the details.
   */
  const goalsRes = r.result === "GOAL" ? refineGoals(await fetchGoals()) : undefined;
  const refined = goalsRes?.goals.find((g) =>
    String(g.goal.game_id) === String(r.game_id) && String(g.goal.event_id) === String(r.event_id));
  const xgShown = refined ? refined.xgRefined : r.xg_adjusted_full;

  // The other shots in the same scramble, so a near-identical timestamp is explained in place.
  const neighbours = await query<{
    game_id: string; event_id: string; shooter: string | null; result: string; video_sec: number;
  }>(
    `SELECT game_id, event_id, shooter, result, video_sec FROM shot_commentary_split
      WHERE game_id = $1 AND abs(video_sec - $2) <= ${SEQ_GAP} ORDER BY video_sec`,
    [r.game_id, r.video_sec],
  );

  // Highlight the exact words each tag was drawn from.
  const highlight = (text: string | null, source: "pre" | "post") => {
    if (!text) return `<span class="muted">Nothing was said in this window.</span>`;
    let out = esc(text);
    for (const f of (r.features ?? []).filter((x) => x.source === source)) {
      const q = esc(f.quote);
      if (q.length > 6 && out.includes(q)) out = out.split(q).join(`<mark title="${esc(featureLabel(f.code))}">${q}</mark>`);
    }
    return out;
  };

  const d = xgShown - r.x_goal;
  const tags = chips(r.features);
  const quality: Record<string, string> = {
    clear: "Clearly about this shot", noisy: "About this shot, mixed with other talk",
    unrelated: "Mostly about something else", absent: "No commentary found",
  };

  const body = `
  <p class="small" style="margin:0 0 14px"><a href="/shots">← Shot explorer</a> · <a href="/goals">Goals</a></p>
  <div class="shot-head">
    <div>
      <div class="intro" style="margin:0 0 4px"><div class="eyebrow">${gi ? esc(gameLabel(gi)) : `Game ${esc(r.game_id)}`}</div></div>
      <h1>${esc(r.shooter ?? "Unknown shooter")} ${resultPill(r.result)}</h1>
      <div class="meta">${esc(r.team ?? "")} · ${periodName(r.period)}, ${esc(r.clock)}</div>
      <div class="card" style="margin-bottom:14px">
        <div class="compare" style="margin-top:0">
          <div><div class="n base">${pct(r.x_goal)}</div><div class="lab">MoneyPuck chance</div></div>
          <div class="arrow">→</div>
          <div><div class="n ${Math.abs(d) < 0.0005 ? "base" : d > 0 ? "up" : "down"}">${pct(xgShown)}</div>
               <div class="lab">With commentary</div></div>
          <div><div class="g-delta ${Math.abs(d) < 0.0005 ? "flat" : d > 0 ? "up" : "down"}">${signedPts(d)} pts</div>
               <div class="lab">&nbsp;</div></div>
        </div>
        ${r.summary ? `<p style="margin:0 0 10px">${esc(r.summary)}</p>` : ""}
        <h3>What the commentary noticed</h3>
        ${tags ? `<div>${tags}</div><p class="muted small" style="margin:6px 0 0">Hover a tag for the exact words.
           “before” = said before the shot; “replay” = said afterwards.</p>`
          : `<p class="muted" style="margin:0">Nothing a location-based model misses, so the chance stays close to MoneyPuck's.</p>`}
      </div>
      ${neighbours.length > 1 ? `<p class="muted small">Part of a scramble: ${neighbours.length} shots within
         ${Math.round((neighbours[neighbours.length - 1]!.video_sec) - (neighbours[0]!.video_sec))} seconds.
         ${neighbours.map((x) => x.event_id === r.event_id
            ? `<strong style="color:var(--ink)">${esc(x.shooter ?? "?")}</strong>`
            : `<a href="/shot/${x.game_id}/${x.event_id}">${esc(x.shooter ?? "?")}</a>`
          ).join(" → ")}</p>` : ""}
    </div>
    <div>
      ${clip(r.video_id, r.video_sec, `${r.shooter ?? "shot"} at ${r.video_time}`)}
      <p class="muted small">Starts 5 seconds before the shot.
         <a href="${esc(r.youtube_url)}" target="_blank" rel="noreferrer">Open on YouTube ↗</a></p>
    </div>
  </div>

  ${mpFacts(r)}

  <div class="two" style="margin-top:8px">
    <div class="card"><h2>Before the shot</h2>
      <p class="lede small">What the broadcasters said in the seconds leading up to it. Highlighted words produced a tag.</p>
      <div class="quote pre">${highlight(r.commentary_pre, "pre")}</div></div>
    <div class="card"><h2>On the replay</h2>
      <p class="lede small">What they said afterwards. We use their description of the play, not whether it went in.</p>
      <div class="quote post">${highlight(r.commentary_post, "post")}</div></div>
  </div>

  <details class="more card">
    <summary>Technical details</summary>
    <table class="small">
      ${refined ? `
      <tr><td class="muted">How this number is normalised</td><td>Against all ${fmt(goalsRes!.goals.length)} goals,
        so their total stays at MoneyPuck's. This goal's own features move it by
        ${signedPts(sigmoid(logit(refined.xgBase) + refined.featureShift) - refined.xgBase)} pts; sharing the
        fixed total moves every goal by a further ${signedPts(sigmoid(logit(refined.xgBase) + refined.rebalance) - refined.xgBase)} pts.</td></tr>
      <tr><td class="muted">Same shot, normalised across all shots instead</td><td>${pct(r.xg_adjusted_full)}
        (${signedPts(r.delta_full)} pts) — the stored figure, shown on the shot explorer. Both numbers hold a
        total; they just hold a different one. That one balances across every shot, and goals are the shots
        the commentary raises most, so inside the goals alone it sits above the baseline.</td></tr>` : ""}
      <tr><td class="muted">Chance using only what was said before the shot</td><td>${pct(r.xg_adjusted_pre)} (${signedPts(r.delta_pre)} pts)</td></tr>
      <tr><td class="muted">How well the commentary matched this shot</td><td>${esc(quality[r.commentary_quality ?? ""] ?? r.commentary_quality ?? "–")}
        (relevance ${r.relevance?.toFixed(2) ?? "–"})</td></tr>
      ${r.outcome_leaked ? `<tr><td class="muted">Note</td><td>The talk before the shot already gave the result away: ${esc(r.leak_note ?? "")}</td></tr>` : ""}
      <tr><td class="muted">Calculation</td><td><code>${esc(r.explanation ?? "")}</code></td></tr>
      <tr><td class="muted">Tagging model · weights</td><td>${esc(r.provider ?? "")}/${esc(r.model ?? "")} · ${esc(r.coeff_version ?? "")}</td></tr>
      <tr><td class="muted">Video time</td><td>${esc(r.video_time)}</td></tr>
    </table>
  </details>`;
  return c.html(page(r.shooter ?? "Shot", "", body));
});

/**
 * Goals only: every goal re-ranked by what the commentary says about the chance, with the total
 * held at MoneyPuck's. The arithmetic lives in goals.ts and is the same code `make goals` runs;
 * this page only reads options from the URL, so a scenario is a shareable link and the page
 * works without JavaScript (the one inline handler just saves clicking Apply).
 */
const SCALES = [
  { v: 0, label: "Off" }, { v: 0.5, label: "Half" }, { v: 1, label: "Normal" }, { v: 2, label: "Double" },
] as const;

/** Examples shown under each group so "Deflections and blocks" means something to an outsider. */
const GROUP_EXAMPLES: Record<string, string> = {
  A: "screened goalie, traffic in front",
  B: "tipped or deflected shots, partly blocked shots",
  C: "goalie out of position, goalie set and square",
  D: "cross-ice pass, back-door play, one-timer",
  E: "wide open in the slot, quick release, shooter under pressure",
  F: "breakaway, rebound scramble",
};

interface Scenario { name: string; blurb: string; params: Record<string, string> }
const SCENARIOS: Scenario[] = [
  { name: "Our model", blurb: "Pre-shot and replay commentary; goalie state on the replay ignored.", params: {} },
  { name: "Before the shot only", blurb: "Ignore the replay, as in our earlier approach.", params: { replay: "off" } },
  { name: "Count goalie on replay", blurb: "Also count “goalie out of position” said on the replay.", params: { finish: "keep" } },
  { name: "Without passing", blurb: "Passes before the shot count for nothing.", params: { gD: "0" } },
  { name: "Without screens", blurb: "Screens and traffic count for nothing.", params: { gA: "0" } },
  { name: "Budget per game", blurb: "Each game keeps its own total, so goals only compete with goals from the same broadcast.", params: { budget: "game" } },
];

const SORTS = [
  { v: "rise", label: "Biggest rise" },
  { v: "fall", label: "Biggest fall" },
  { v: "long", label: "Long-shot goals" },
  { v: "best", label: "Best chances" },
] as const;

/** MoneyPuck's number and ours on one shared 0-to-max scale, so the move is the picture. */
function dumbbell(base: number, refined: number, max: number, width = 180, height = 22): string {
  const x = (p: number) => 6 + (Math.min(p, max) / max) * (width - 12);
  const up = refined >= base;
  const colour = up ? "var(--up)" : "var(--down)";
  return `<svg class="bar" width="${width}" height="${height}" role="img"
      aria-label="MoneyPuck ${(base * 100).toFixed(1)}%, refined ${(refined * 100).toFixed(1)}%">
    <line x1="6" y1="${height / 2}" x2="${width - 6}" y2="${height / 2}" stroke="var(--grid)" stroke-width="2"/>
    <line x1="${x(base).toFixed(1)}" y1="${height / 2}" x2="${x(refined).toFixed(1)}" y2="${height / 2}"
          stroke="${colour}" stroke-width="3" stroke-linecap="round"/>
    <circle cx="${x(base).toFixed(1)}" cy="${height / 2}" r="5" fill="var(--surface-1)" stroke="var(--muted)" stroke-width="2"/>
    <circle cx="${x(refined).toFixed(1)}" cy="${height / 2}" r="6" fill="${colour}"/></svg>`;
}

app.get("/goals", async (c) => {
  const qp = (k: string) => c.req.query(k) ?? "";
  const replay = qp("replay") !== "off";
  const dropFinish = qp("finish") !== "keep";
  const perGame = qp("budget") === "game";
  const groupScale: Record<string, number> = {};
  for (const g of GROUPS) {
    const raw = qp(`g${g.key}`);
    const v = Number(raw);
    if (raw !== "" && SCALES.some((s) => s.v === v) && v !== 1) groupScale[g.key] = v;
  }
  const sort = SORTS.some((s) => s.v === qp("sort")) ? qp("sort") : "rise";
  const search = qp("q").trim();
  const gameFilter = qp("game").trim();

  const all = await fetchGoals();
  // Names for the game menu. Only games that have goals are listed, oldest first.
  const goalsPerGame = new Map<string, number>();
  for (const g of all) goalsPerGame.set(String(g.game_id), (goalsPerGame.get(String(g.game_id)) ?? 0) + 1);
  const gameInfo = await query<GameInfo>(
    `SELECT game_id::text AS game_id, to_char(game_date, 'YYYY-MM-DD') AS game_date,
            away_team, home_team, away_goals, home_goals
       FROM games WHERE game_id::text = ANY($1) ORDER BY game_date, game_id`,
    [[...goalsPerGame.keys()]],
  );
  const game = goalsPerGame.has(gameFilter) ? gameFilter : "";
  const res = refineGoals(all, {
    useReplay: replay, dropReplayFinish: dropFinish, budget: perGame ? "game" : "pooled",
    ...(Object.keys(groupScale).length ? { groupScale } : {}),
  });
  const ours = refineGoals(all); // "Our model", for comparison when a scenario is active

  // Ranks are over all goals, so the search hides rows but never changes the numbers.
  const rankOf = (key: (r: RefinedGoal) => number) => {
    const m = new Map<RefinedGoal, number>();
    [...res.goals].sort((a, b) => key(b) - key(a)).forEach((r, i) => m.set(r, i + 1));
    return m;
  };
  const rankBase = rankOf((r) => r.xgBase);
  const rankRef = rankOf((r) => r.xgRefined);

  const LONG_SHOT = 0.05;
  const change = (r: RefinedGoal) => r.xgRefined - r.xgBase;
  const fromFeatures = (r: RefinedGoal) => sigmoid(logit(r.xgBase) + r.featureShift) - r.xgBase;
  const orders: Record<string, (a: RefinedGoal, b: RefinedGoal) => number> = {
    rise: (a, b) => change(b) - change(a),
    fall: (a, b) => change(a) - change(b),
    long: (a, b) => change(b) - change(a),
    best: (a, b) => b.xgRefined - a.xgRefined,
  };
  const needle = search.toLowerCase();
  const rows = res.goals
    .filter((r) => sort !== "long" || r.xgBase < LONG_SHOT)
    .filter((r) => !game || String(r.goal.game_id) === game)
    .filter((r) => !needle ||
      `${r.goal.shooter ?? ""} ${r.goal.team ?? ""} ${r.goal.game_id}`.toLowerCase().includes(needle))
    .sort(orders[sort]!);

  const movedBy = (x: typeof res) => x.goals.filter((r) => r.featureShift !== 0).length;
  const longShots = res.goals.filter((r) => r.xgBase < LONG_SHOT);
  const longUp = longShots.filter((r) => r.xgRefined > r.xgBase).length;
  const nGames = new Set(all.map((g) => g.game_id)).size;
  const scaleMax = Math.min(1, Math.ceil(Math.max(...res.goals.map((r) => Math.max(r.xgBase, r.xgRefined)), 0.1) * 10) / 10);

  // Which scenario is on: a preset if the settings match one exactly, otherwise "Custom".
  const current: Record<string, string> = {};
  if (!replay) current.replay = "off";
  if (!dropFinish) current.finish = "keep";
  if (perGame) current.budget = "game";
  for (const [k, v] of Object.entries(groupScale)) current[`g${k}`] = String(v);
  const same = (a: Record<string, string>, b: Record<string, string>) =>
    Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v);
  const active = SCENARIOS.find((s) => same(s.params, current));

  const href = (params: Record<string, string>) => {
    const u = new URLSearchParams(params);
    if (sort !== "rise") u.set("sort", sort);
    if (game) u.set("game", game);
    if (search) u.set("q", search);
    const s = u.toString();
    return `/goals${s ? `?${s}` : ""}`;
  };
  const sortHref = (v: string) => {
    const u = new URLSearchParams(current);
    if (v !== "rise") u.set("sort", v);
    if (game) u.set("game", game);
    if (search) u.set("q", search);
    const s = u.toString();
    return `/goals${s ? `?${s}` : ""}`;
  };
  const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${esc(value)}">`;
  const tile = (k: string, v: string, sub: string) =>
    `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div><div class="sub">${sub}</div></div>`;

  const why = (r: RefinedGoal) => {
    const used = usableFeatures(r.goal.features, { useReplay: replay, dropReplayFinish: dropFinish });
    const live = liveCodes(r);
    const shown = used.filter((f) => live.some((l) => l.code === f.code && l.source === f.source));
    if (!shown.length) return `<span class="muted small">Nothing that changes the chance</span>`;
    return shown.map((f) => {
      const c = live.find((l) => l.code === f.code && l.source === f.source)!;
      const up = c.applied > 0;
      return `<span class="tag ${up ? "up" : "down"}" title="“${esc(f.quote)}” — said ${f.source === "pre" ? "before the shot" : "on the replay"}">${up ? "↑" : "↓"} ${esc(featureLabel(f.code))}${f.source === "pre" ? ` <i>before shot</i>` : ""}</span>`;
    }).join("");
  };

  const body = `
  ${intro("Goals", "Which goals were the best chances?",
    [`MoneyPuck gives every goal a chance of scoring based on where it was shot from. We adjust each one
      using what the broadcasters described: a pass, a screen or a breakaway makes it a better chance.
      The ${perGame
         ? `<strong>total stays fixed within each game</strong>, so when one goal goes up, the others from that game give up a little.`
         : `<strong>total stays fixed at ${res.totalBase.toFixed(1)} expected goals</strong>, so when one goal goes up, the others give up a little.`}
      The commentary decides which goals were really the better chances.`],
    [`<span><b>Grey dot</b> = MoneyPuck</span>`,
     `<span><b style="color:var(--up)">Blue dot</b> = better chance after the commentary</span>`,
     `<span><b style="color:var(--down)">Red dot</b> = worse</span>`,
     `<span>Rank: 1st = best chance of all ${res.goals.length} goals</span>`])}

  <div class="tiles">
    ${tile("Goals", String(res.goals.length), `from ${nGames} games`)}
    ${tile("Expected goals", res.totalRefined.toFixed(1), "same total before and after")}
    ${tile("Moved by the commentary", String(movedBy(res)), `of ${res.goals.length} goals`)}
    ${tile("Long-shot goals raised", `${longUp} of ${longShots.length}`,
           "goals MoneyPuck gave under a 5% chance")}
  </div>

  <form method="get" class="card g-panel">
    <div class="g-panel-head">
      <h2>Try a scenario</h2>
      <span class="muted">${active ? esc(active.blurb) : "Custom settings."}</span>
    </div>
    <div class="g-scenarios">
      ${SCENARIOS.map((s) => `<a class="g-btn${s === active ? " on" : ""}" href="${href(s.params)}">${esc(s.name)}</a>`).join("")}
    </div>
    ${active === SCENARIOS[0] ? "" : `<p class="g-banner">In this scenario the commentary moves
      <strong>${movedBy(res)}</strong> goals (our model: ${movedBy(ours)}).
      <a href="${href({})}">Back to our model</a></p>`}
    <details${!active && Object.keys(groupScale).length ? " open" : ""}>
      <summary>Fine-tune: how much each kind of detail counts</summary>
      <div class="g-groups">
        ${GROUPS.map((g) => `<div class="g-group">
          <div><strong>${esc(g.label)}</strong><div class="muted">e.g. ${esc(GROUP_EXAMPLES[g.key] ?? "")}</div></div>
          <div class="g-seg">${SCALES.map((s) => `<label><input type="radio" name="g${g.key}" value="${s.v}"
              ${(groupScale[g.key] ?? 1) === s.v ? "checked" : ""} onchange="this.form.submit()"><span>${s.label}</span></label>`).join("")}</div>
        </div>`).join("")}
      </div>
      <p class="muted">Replay commentary:
        <label><input type="radio" name="replay" value="on" ${replay ? "checked" : ""} onchange="this.form.submit()"> use</label>
        <label><input type="radio" name="replay" value="off" ${replay ? "" : "checked"} onchange="this.form.submit()"> ignore</label>
        &nbsp;·&nbsp; Goalie state said on the replay:
        <label><input type="radio" name="finish" value="drop" ${dropFinish ? "checked" : ""} onchange="this.form.submit()"> ignore</label>
        <label><input type="radio" name="finish" value="keep" ${dropFinish ? "" : "checked"} onchange="this.form.submit()"> count</label>
        &nbsp;·&nbsp; Total held fixed:
        <label><input type="radio" name="budget" value="pooled" ${perGame ? "" : "checked"} onchange="this.form.submit()"> across all goals</label>
        <label><input type="radio" name="budget" value="game" ${perGame ? "checked" : ""} onchange="this.form.submit()"> within each game</label>
        <noscript><button type="submit">Apply</button></noscript></p>
    </details>
    ${sort !== "rise" ? hidden("sort", sort) : ""}${game ? hidden("game", game) : ""}${search ? hidden("q", search) : ""}
  </form>

  <form method="get" class="g-search">
    ${Object.entries(current).map(([k, v]) => hidden(k, v)).join("")}
    ${sort !== "rise" ? hidden("sort", sort) : ""}
    <select name="game" aria-label="Filter by game" onchange="this.form.submit()">
      <option value="">All games (${nGames})</option>
      ${gameInfo.map((gi) => `<option value="${esc(gi.game_id)}"${gi.game_id === game ? " selected" : ""}>
        ${esc(gameLabel(gi))} · ${goalsPerGame.get(gi.game_id) ?? 0} goals</option>`).join("")}
    </select>
    <input type="search" name="q" value="${esc(search)}" placeholder="Search a player or team" aria-label="Search goals">
    <button type="submit">Search</button>
    ${search || game ? `<a href="${sortHref(sort).replace(/([?&])(q|game)=[^&]*/g, "").replace(/\?&/, "?").replace(/[?&]$/, "")}">Clear</a>` : ""}
  </form>

  <nav class="g-tabs">
    ${SORTS.map((s) => `<a href="${sortHref(s.v)}" class="${s.v === sort ? "on" : ""}">${s.label}</a>`).join("")}
    <span class="muted">${rows.length} goal${rows.length === 1 ? "" : "s"}${sort === "long" ? " MoneyPuck gave under a 5% chance" : ""}</span>
  </nav>

  <div class="card">
  ${rows.length === 0 ? `<p class="empty">No goals match${search ? ` “${esc(search)}”` : ""}.</p>` : `
  <table class="g-table">
    <thead><tr><th>Goal</th>
      <th title="Grey dot: MoneyPuck. Coloured dot: after the commentary.">Chance of scoring</th>
      <th class="num">Change</th>
      <th class="num" title="Rank among all ${res.goals.length} goals by chance of scoring, 1st = best chance">Rank</th>
      <th class="hide-sm">Why it moved</th><th></th></tr></thead>
    <tbody>
    ${rows.map((r) => {
      const g = r.goal;
      const d = change(r);
      return `<tr>
      <td><a href="/shot/${g.game_id}/${g.event_id}" class="g-name">${esc(g.shooter ?? "unknown")}</a>
          <div class="muted g-when" title="Game ${esc(g.game_id)}">${esc(g.team ?? "")} · ${periodName(g.period)}, ${esc(g.clock ?? "")}</div></td>
      <td><div class="g-xg">${dumbbell(r.xgBase, r.xgRefined, scaleMax)}
          <span>${pct(r.xgBase)} <span class="muted">→</span> <strong>${pct(r.xgRefined)}</strong></span></div></td>
      <td class="num"><span class="g-delta ${Math.abs(d) < 0.0005 ? "flat" : d > 0 ? "up" : "down"}">${Math.abs(d) < 0.0005 ? "0.0" : signedPts(d)}</span>
          <div class="muted g-split" title="From this goal's own commentary, and from the small amount every goal ${perGame ? "in the game " : ""}gives up to keep the total fixed">
            ${r.featureShift !== 0 ? `commentary ${signedPts(fromFeatures(r))} · shared ${signedPts(d - fromFeatures(r))}` : "shared only"}</div></td>
      <td class="num g-rank">${ordinal(rankBase.get(r)!)} → <strong>${ordinal(rankRef.get(r)!)}</strong></td>
      <td class="hide-sm">${why(r)}</td>
      <td><a href="/shot/${g.game_id}/${g.event_id}" class="watch">▶ Watch</a></td>
    </tr>`;
    }).join("")}
    </tbody></table>`}
  </div>
  <details class="more card">
    <summary>About these numbers</summary>
    <p class="small">Changes are in percentage points. Five tags (screens, cross-ice passes, passes into the slot,
       breakaways, rebound scrambles) use weights fitted on All Three Zones' hand-tracked data; three more
       were measured but are held at 0 for now; the rest are hand-set starting values (weights ${COEFF_VERSION}). See <a href="/how">How it works</a>. This page shows how the commentary <em>re-orders</em> goals; whether the new
       order is better needs an outside reference. Reproduce with <code>make goals</code>.</p>
  </details>`;
  return c.html(page("Goals", "/goals", body));
});

// ---------------------------------------------------------------------------------------------
// How it works

/** MoneyPuck's chance, the real goal rate, and ours, on one 0-to-max line per tag. */
function checkStrip(mp: number, actual: number, adj: number, max: number, width = 640, height = 26): string {
  const x = (p: number) => 8 + (Math.min(p, max) / max) * (width - 16);
  const y = height / 2;
  return `<svg width="100%" viewBox="0 0 ${width} ${height}" role="img"
      aria-label="MoneyPuck ${pct(mp)}, actual ${pct(actual)}, with the detail ${pct(adj)}">
    <line x1="8" y1="${y}" x2="${width - 8}" y2="${y}" stroke="var(--grid)" stroke-width="2"/>
    <line x1="${x(mp).toFixed(1)}" y1="${y}" x2="${x(adj).toFixed(1)}" y2="${y}" stroke="var(--up)" stroke-width="3" stroke-linecap="round" opacity="0.5"/>
    <g><title>MoneyPuck: ${pct(mp)}</title><circle cx="${x(mp).toFixed(1)}" cy="${y}" r="5.5" fill="var(--surface-1)" stroke="var(--muted)" stroke-width="2"/></g>
    <g><title>With the detail: ${pct(adj)}</title><circle cx="${x(adj).toFixed(1)}" cy="${y}" r="6" fill="var(--up)" stroke="var(--surface-1)" stroke-width="2"/></g>
    <g><title>Actually went in: ${pct(actual)}</title><rect x="${(x(actual) - 1.5).toFixed(1)}" y="3" width="3" height="${height - 6}" rx="1.5" fill="var(--ink)"/></g>
  </svg>`;
}

app.get("/how", async (c) => {
  const [agg] = await query<{ n: number; moved: number; moved_pre: number; games: number; playoff: number }>(
    `SELECT COUNT(*)::int AS n,
            COUNT(DISTINCT c.game_id)::int AS games,
            COUNT(DISTINCT c.game_id) FILTER (WHERE substr(c.game_id::text, 5, 2) = '03')::int AS playoff,
            COUNT(*) FILTER (WHERE ${MOVED})::int AS moved,
            COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(c.features) f
                   WHERE f->>'source' = 'pre' AND f->>'code' = ANY($1)))::int AS moved_pre
       FROM commentary_xg c`,
    [WEIGHTED_CODES],
  );
  const freq = await query<{ code: string; pre: number; post: number; n: number }>(
    `SELECT f->>'code' AS code,
            COUNT(*) FILTER (WHERE f->>'source' = 'pre')::int  AS pre,
            COUNT(*) FILTER (WHERE f->>'source' = 'post')::int AS post,
            COUNT(*)::int AS n
       FROM commentary_xg c, jsonb_array_elements(c.features) f
      GROUP BY 1 ORDER BY n DESC, code`,
  );
  const featTotal = freq.reduce((a, f) => a + f.n, 0);
  const preTotal = freq.reduce((a, f) => a + f.pre, 0);
  const [cal] = await query<{
    n_shots: number; brier_base: number; brier_adj: number;
    logloss_base: number; logloss_adj: number; reliability: RelBin[] | null;
  }>(`SELECT * FROM calibrations ORDER BY created_at DESC LIMIT 1`);
  const n = agg?.n ?? 0;

  // The outside check, from the committed A3Z summaries.
  const a3z = readA3zEval();
  const check = a3z ? (() => {
    const groups = [...new Set(a3z.rows.map((r) => r.group))].filter((g) => g !== "all shots" && a3z.inApp.has(g));
    const max = Math.min(1, Math.ceil(Math.max(...a3z.rows.filter((r) => groups.includes(r.group))
      .flatMap((r) => [r.actual, r.predicted])) * 10) / 10);
    const mpAll = evalOf(a3z.rows, "all shots", "xg_moneypuck");
    const adjAll = evalOf(a3z.rows, "all shots", "xg_adjusted");
    const rows = groups.map((g) => {
      const mp = evalOf(a3z.rows, g, "xg_moneypuck")!;
      const adj = evalOf(a3z.rows, g, "xg_adjusted")!;
      const gap = mp.actual - mp.predicted;
      const left = Math.abs(adj.predicted - mp.actual);
      const pts = Math.round(Math.abs(gap) * 100);
      const note = Math.abs(gap) < 0.015
        ? "MoneyPuck is already about right"
        : `MoneyPuck ${gap > 0 ? "under" : "over"}rates these by ${pts} pt${pts === 1 ? "" : "s"}${
            left < Math.abs(gap) / 2 ? "; adding the detail closes most of the gap"
              : left < Math.abs(gap) ? "; adding the detail closes some of it"
              : `; we overshoot here, on only ${fmt(mp.shots)} test shots`}`;
      return `<div class="vrow">
        <div><div class="fname">${esc(featureLabel(g))}</div><div class="fhint">${fmt(mp.shots)} test shots</div></div>
        <div>${checkStrip(mp.predicted, mp.actual, adj.predicted, max)}</div>
        <div class="vnote">${note}</div></div>`;
    }).join("");
    return `<div class="card">
      <h2>Does it work? Checking against hand-tracked data</h2>
      <p class="lede">All Three Zones tracks details like screens and passes by hand for every shot.
        We used that data to measure how much each detail really changes the odds, fitting on most games
        and testing on ${mpAll ? fmt(mpAll.shots) : ""} shots from games held back. For each detail below: how often those
        shots actually went in, what MoneyPuck predicted, and what we predict once the detail is known.</p>
      <div class="legend-inline">
        <span><i style="background:transparent;border:2px solid var(--muted)"></i>MoneyPuck</span>
        <span><i style="background:var(--up)"></i>With the detail</span>
        <span><i style="background:var(--ink);border-radius:1px;width:3px"></i>Actually went in</span>
        <span class="muted">Scale 0 to ${pct(max, 0)}</span>
      </div>
      ${rows}
      ${mpAll && adjAll ? `<p style="margin:14px 0 0">Across all test shots, prediction error (log loss) falls from
        <strong>${mpAll.logloss.toFixed(3)}</strong> with MoneyPuck alone to <strong style="color:var(--up)">${adjAll.logloss.toFixed(3)}</strong>
        with the details added. Lower is better.</p>` : ""}
      <p class="muted small" style="margin:8px 0 0">The app uses these fitted weights, except three it holds at 0: one-timers and passes from behind the net
        (the fit found no clear effect) and tips by a teammate (on hold while we fix how tips are matched). The details here
        come from human trackers, not from our AI reading the commentary: it shows the details are worth adding, and how well
        the AI picks them up from commentary is the next thing to measure.
        Fit by our team on 2024-25 data. Shot tracking by All Three Zones (Corey Sznajder), shared with us privately.</p>
    </div>`;
  })() : "";

  const metricRow = (label: string, base: number, adj: number) =>
    `<tr><td>${label}</td><td class="num">${base.toFixed(4)}</td><td class="num">${adj.toFixed(4)}</td>
      <td style="color:${adj < base ? "var(--good)" : "var(--crit)"}">${adj < base ? "better" : "worse"} by ${Math.abs(adj - base).toFixed(5)}</td></tr>`;

  const body = `
  ${intro("How it works", "How the commentary changes the number",
    [`Standard expected-goals models see where a shot came from, but not what happened around it.
      Broadcasters describe exactly those things, live and on the replay. We turn what they say into
      a small set of tags and use each tag to nudge the chance of scoring up or down.`])}

  <div class="steps">
    <div class="step"><div class="n">1</div><h3>Baseline: MoneyPuck xG</h3>
      <p>Every shot starts with MoneyPuck's public expected-goals number, built from location, shot type
         and game situation. We don't replace it; we adjust it.</p></div>
    <div class="step"><div class="n">2</div><h3>Line up the broadcast</h3>
      <p>We match each shot to the moment in the full-game broadcast and take the commentary just before
         it and during the replay. A scoreboard check rejects clips that are out of sync.</p></div>
    <div class="step"><div class="n">3</div><h3>Tag and adjust</h3>
      <p>An AI model reads the commentary and tags what it describes, quoting the words it used.
         Each tag moves the chance by a set amount, scaled down when the AI is unsure or the talk
         is about something else.</p></div>
  </div>

  <div class="tiles">
    <div class="tile"><div class="k">Tags found</div><div class="v">${fmt(featTotal)}</div>
      <div class="sub">across ${fmt(n)} shots</div></div>
    <div class="tile"><div class="k">Shots the commentary changed</div><div class="v">${fmt(agg?.moved ?? 0)}</div>
      <div class="sub">${n ? Math.round(((agg?.moved ?? 0) / n) * 100) : 0}% of shots</div></div>
    <div class="tile"><div class="k">Said on the replay</div><div class="v">${featTotal ? Math.round(((featTotal - preTotal) / featTotal) * 100) : 0}%</div>
      <div class="sub">of tags; commentators describe the play after it happens</div></div>
  </div>

  ${check}

  <div class="card">
    <h2>What the commentary can tell us</h2>
    <p class="lede">Every tag the AI can use, what it does to the chance of scoring ("measured" means the
      size was fitted on hand-tracked data; "our estimate" means we set it), and how often the
      commentators said it in our ${agg ? fmt(n) : ""} shots. ${FEATURES.length - freq.length > 0
        ? `${FEATURES.length - freq.length} rarer tags (a broken stick, a puck off an official) haven't come up yet.` : ""}</p>
    ${featureTable(
      freq.map((f) => ({
        label: featureLabel(f.code),
        hint: f.code === "other" ? "something else that changes the chance, described in the AI's quote"
          // Prompt hints can carry instructions for the AI after " -- "; the page shows only the description.
          : (featureDef(f.code)?.hint ?? "").split(" -- ")[0]!.replace(/\s*\(.*?\)\s*/g, " ").trim(),
        weight: WEIGHTS[f.code] ?? 0,
        fitted: FITTED.has(f.code),
        ...(HELD_AT_ZERO[f.code] ? { held: HELD_AT_ZERO[f.code] } : {}),
        pre: f.pre,
        post: f.post,
      })),
      Math.max(...freq.map((f) => f.n), 1),
    )}
  </div>

  <div class="card">
    <h2>What to keep in mind</h2>
    <ul style="margin:0;padding-left:20px;color:var(--ink-2)">
      <li><strong style="color:var(--ink)">Replay talk knows the result.</strong> We use what commentators say about
        the play (the pass, the screen), never whether it went in.</li>
      <li><strong style="color:var(--ink)">Commentary isn't always about the shot.</strong> When the broadcasters are
        talking about something else, the adjustment is scaled down or skipped.</li>
      <li><strong style="color:var(--ink)">Five tags use fitted weights; the rest are still our starting guesses.</strong>
        All Three Zones tracks screens, passes, one-timers, breakaways, tips and rebounds, so those were measured.
        One-timers and passes from behind the net showed no clear effect, so they count for 0. Tags like
        "goalie out of position" aren't tracked, so their weights are still set by hand.</li>
      <li><strong style="color:var(--ink)">A fitted weight is on top of MoneyPuck.</strong> Rebound scrambles come out
        negative: they do lead to goals, but MoneyPuck already gives rebounds credit, so adding more would double-count.</li>
      <li><strong style="color:var(--ink)">Tips by a teammate are on hold.</strong> On a tip, the two datasets often credit
        different players, so many tips didn't match up and the fitted weight may reflect that rather than hockey. It counts
        for 0 until the matching is fixed.</li>
      <li><strong style="color:var(--ink)">A sample, not a season.</strong> ${agg?.games ?? 0} games, ${agg?.playoff ?? 0} of them playoffs, so
        rare tags have only a handful of examples.</li>
    </ul>
  </div>

  <details class="more card">
    <summary>Technical details</summary>
    <p class="small">Each tag adds a weight in log-odds to MoneyPuck's xG: <code>p = sigmoid(logit(xG) + Σ weight × confidence × relevance)</code>,
      capped at ±2. A calibration step then holds the total expected goals to MoneyPuck's, so the
      commentary moves expected goals between shots rather than adding them. Weights version ${COEFF_VERSION}.</p>
    ${cal ? `<table class="small" style="max-width:640px"><thead><tr><th>Score on our ${fmt(cal.n_shots)} shots (before-the-shot tags only)</th>
        <th class="num">MoneyPuck</th><th class="num">Adjusted</th><th></th></tr></thead>
      <tbody>${metricRow("Brier score", cal.brier_base, cal.brier_adj)}${metricRow("Log loss", cal.logloss_base, cal.logloss_adj)}</tbody></table>
      <p class="muted small">Few shots have a tag from before the shot (${fmt(agg?.moved_pre ?? 0)}), so on our own sample the
        difference is too small to call.</p>
      ${cal.reliability ? `<div style="max-width:440px;margin-top:12px">${reliabilityChart([], cal.reliability, 0.3)}</div>` : ""}` : ""}
  </details>

  <div class="card">
    <h2>Data sources</h2>
    <ul style="margin:0;padding-left:20px;color:var(--ink-2)" class="small">
      <li><strong style="color:var(--ink)">MoneyPuck.com</strong>: shot locations and the baseline xG.</li>
      <li><strong style="color:var(--ink)">NHL full-game broadcasts</strong>: the commentary, as captions, and the clips embedded here.</li>
      <li><strong style="color:var(--ink)">NHL API</strong>: schedules, scores and the scoreboard check.</li>
      <li><strong style="color:var(--ink)">All Three Zones (Corey Sznajder)</strong>: hand-tracked shot data used only to check and fit the weights. Not redistributed.</li>
    </ul>
  </div>`;
  return c.html(page("How it works", "/how", body));
});

// Only bind a port when this file is what node was asked to run, so importing the app (a test,
// another entry point) does not start a server as a side effect.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await assertSchema();
  const port = Number(process.env.XG_DASH_PORT ?? 5058);
  // 127.0.0.1 keeps it on this machine; 0.0.0.0 opens it to the network.
  const hostname = process.env.XG_DASH_HOST ?? "127.0.0.1";
  const token = DASH_KEY;

  if (hostname !== "127.0.0.1" && hostname !== "localhost" && !token) {
    console.error(
      `Refusing to listen on ${hostname} without XG_DASH_KEY.\n` +
        "These pages show the broadcast captions, which this project keeps private.\n" +
        "Set a key:  XG_DASH_KEY=$(openssl rand -hex 16) XG_DASH_HOST=0.0.0.0 npm run dash",
    );
    process.exit(1);
  }
  serve({ fetch: app.fetch, port, hostname });
  const shown = hostname === "0.0.0.0" ? "<this machine's address>" : hostname;
  console.log(
    `Commentary-xG dashboard on http://${shown}:${port}` + (token ? `?key=${token}` : ""),
  );
}

export default app;
