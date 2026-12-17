// The arithmetic of the owner's own indicators: each ingredient as a rank from 0 to 1, then a weighted average.

export const known = (value) => typeof value === "number" && Number.isFinite(value);

// the values an ingredient is ranked against, in order
export function reference(values) {
  return Float64Array.from(values.filter(known)).sort();
}

// how many values in sorted are below limit, or up to and including it
function count(sorted, limit, including) {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sorted[middle] < limit || (including && sorted[middle] === limit)) low = middle + 1;
    else high = middle;
  }
  return low;
}

// 1 is best: of the places with a different value, the share this one beats. Places with the same value are
// left out, so the best always gets 1 and the worst 0, even where most places are alike. Null stays null.
export function rank(value, sorted, better) {
  if (!known(value) || !sorted.length) return null;
  const below = count(sorted, value, false);
  const above = sorted.length - count(sorted, value, true);
  const place = below + above ? below / (below + above) : 0.5;
  return better === "lower" ? 1 - place : place;
}

// parts: [{ rank, weight }]. One missing ingredient leaves the whole without a score.
export function average(parts) {
  if (!parts.length || parts.some((p) => p.rank === null)) return null;
  const weights = parts.reduce((sum, p) => sum + p.weight, 0);
  return parts.reduce((sum, p) => sum + p.rank * p.weight, 0) / weights;
}

export const WEIGHTS = [1, 2, 3, 4, 5];  // consecutive: the slider steps through them

// a saved indicator as the site can use it, or null; maps the site no longer has are left out
export function clean(indicator, layers) {
  if (!indicator || typeof indicator.id !== "string" || !Array.isArray(indicator.parts)) return null;
  return {
    id: indicator.id,
    name: String(indicator.name ?? "").trim() || "Indicator",
    parts: indicator.parts.filter((p) => p && layers.has(p.layer)).map((p) => ({
      layer: p.layer,
      better: p.better === "lower" ? "lower" : "higher",
      weight: WEIGHTS.includes(p.weight) ? p.weight : 3,
    })),
  };
}

// the direction a map is usually wanted in; the owner can turn it
export function usualDirection({ id, unit }) {
  return unit === "min" || /^(omi_|flood_|rentals|street_unlit|residents_per_street|energy_share_f_g|air_station_)/.test(id)
    ? "lower" : "higher";
}
