import { test } from "node:test";
import assert from "node:assert/strict";
import { chips } from "./chips.ts";
import type { ScoredFeature } from "../coefficients.ts";

const f = (code: string, source: "pre" | "post"): ScoredFeature =>
  ({ code, confidence: 0.8, source, quote: "some words" });

test("tags use plain names, not the model's codes", () => {
  const html = chips([f("screen_opponent", "pre")]);
  assert.ok(html.includes("Screened goalie"));
  assert.ok(!html.includes("screen_opponent"));
});

test("before-the-shot tags come first, and each says when it was said", () => {
  const html = chips([f("screen_opponent", "post"), f("shooter_pressured", "pre")]);
  assert.ok(html.indexOf("Shooter under pressure") < html.indexOf("Screened goalie"), "pre-shot must come first");
  assert.ok(html.includes("<i>before</i>"));
  assert.ok(html.includes("<i>replay</i>"));
});

test("filtering to one source drops the other source", () => {
  const html = chips([f("backdoor", "post"), f("shooter_pressured", "pre")], "pre");
  assert.ok(html.includes("Shooter under pressure"));
  assert.ok(!html.includes("Back-door play"));
});

test("no features renders nothing at all", () => {
  assert.equal(chips([]), "");
  assert.equal(chips(null), "");
  assert.equal(chips([f("backdoor", "post")], "pre"), "");
});

test("direction is shown by arrow and class, not colour alone", () => {
  const up = chips([f("backdoor", "pre")]);
  assert.ok(up.includes('class="tag up') && up.includes("↑"));
  const down = chips([f("fanned_or_weak", "pre")]);
  assert.ok(down.includes('class="tag down') && down.includes("↓"));
});

test("tags that never move the number are hidden unless asked for", () => {
  assert.equal(chips([f("shot_type_correction", "pre")]), "");
  const all = chips([f("shot_type_correction", "pre")], undefined, true);
  assert.ok(all.includes("Shot type correction"));
  assert.ok(!all.includes("↑") && !all.includes("↓"));
});

test("the same tag said twice in one window shows once", () => {
  const html = chips([f("backdoor", "post"), f("backdoor", "post")]);
  assert.equal(html.split("Back-door play").length - 1, 1);
});

test("quotes are escaped into the tooltip, not injected", () => {
  const evil: ScoredFeature = { code: "backdoor", confidence: 1, source: "pre", quote: '"><script>x' };
  const html = chips([evil], "pre");
  assert.ok(!html.includes("<script>"), "must not emit raw markup from model output");
  assert.ok(html.includes("&lt;script&gt;"));
});
