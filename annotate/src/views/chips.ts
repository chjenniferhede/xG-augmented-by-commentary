/**
 * Feature tags: what the commentary noticed about a shot, in plain words.
 *
 * Each tag says whether it raised or lowered the chance (colour plus an arrow, so it never rests
 * on colour alone) and whether it was said before the shot or on the replay. The quote it came
 * from is on hover.
 */

import { esc } from "./layout.ts";
import { featureLabel } from "./labels.ts";
import { WEIGHTS, type ScoredFeature } from "../coefficients.ts";

export const chip = (f: ScoredFeature): string => {
  const w = WEIGHTS[f.code] ?? 0;
  const cls = w > 0 ? "up" : w < 0 ? "down" : "";
  const arrow = w > 0 ? "↑ " : w < 0 ? "↓ " : "";
  const when = f.source === "pre" ? "before the shot" : "on the replay";
  return `<span class="tag ${cls}${f.source === "post" ? " replay" : ""}" title="“${esc(f.quote)}” (said ${when})">${arrow}${esc(featureLabel(f.code))}<i>${f.source === "pre" ? "before" : "replay"}</i></span>`;
};

/**
 * Tags for one shot. Only tags that move the number are shown by default; `only` limits them to
 * one window. Returns "" when there is nothing to show.
 */
export const chips = (features: ScoredFeature[] | null, only?: "pre" | "post", all = false): string => {
  const list = (features ?? [])
    .filter((f) => !only || f.source === only)
    .filter((f) => all || (WEIGHTS[f.code] ?? 0) !== 0);
  // Dedupe: the same code said twice in one window reads as one tag.
  const seen = new Set<string>();
  const uniq = list.filter((f) => {
    const k = `${f.code}|${f.source}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  // Before-the-shot tags first: they are the ones that could not have known the result.
  return [...uniq.filter((f) => f.source === "pre"), ...uniq.filter((f) => f.source !== "pre")].map(chip).join("");
};
