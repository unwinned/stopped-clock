// Date fitting: given a set of claimed prices, find the day in CoinMarketCap
// history on which the market looked like that.
//
// Runs unchanged in Node (scripts, tests) and in the browser (the site).

/**
 * @typedef {{ id: number, symbol: string, name: string, prices: (number|null)[] }} Coin
 * @typedef {{ days: string[], coins: Coin[] }} History
 * @typedef {{ days: string[], symbols: string[], logs: Float64Array[] }} Prepared
 */

/** Share of the claimed coins that must have a price on a day for it to count. */
const MIN_COVERAGE = 0.6;
const MIN_COINS = 3;

/**
 * Turn the price table into log prices once, so every fit is plain subtraction.
 * @param {History} history
 * @returns {Prepared}
 */
export function prepare(history) {
  return {
    days: history.days,
    symbols: history.coins.map((coin) => coin.symbol),
    logs: history.coins.map((coin) =>
      Float64Array.from(coin.prices, (price) => (price && price > 0 ? Math.log(price) : Number.NaN)),
    ),
  };
}

/** Small seeded generator, so the same input always gives the same interval. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Median of the first `count` values of `scratch`. Sorts that part in place. */
function medianOf(scratch, count) {
  for (let i = 1; i < count; i += 1) {
    const value = scratch[i];
    let j = i - 1;
    while (j >= 0 && scratch[j] > value) {
      scratch[j + 1] = scratch[j];
      j -= 1;
    }
    scratch[j + 1] = value;
  }
  const mid = count >> 1;
  return count % 2 ? scratch[mid] : (scratch[mid - 1] + scratch[mid]) / 2;
}

/**
 * Score every day: the median absolute log error between the claim and that
 * day's prices. Days where too few of the claimed coins traded get NaN.
 * `rows` are per-coin error rows, `pick` says which rows to use (repeats allowed).
 */
function scoreDays(rows, pick, dayCount, minCoins, out) {
  const scratch = new Float64Array(pick.length);
  let best = -1;
  let bestScore = 0;
  for (let day = 0; day < dayCount; day += 1) {
    let count = 0;
    for (let i = 0; i < pick.length; i += 1) {
      const error = rows[pick[i]][day];
      if (error === error) {
        scratch[count] = error;
        count += 1;
      }
    }
    const score = count >= minCoins ? medianOf(scratch, count) : Number.NaN;
    if (out) out[day] = score;
    if (score === score && (best < 0 || score < bestScore)) {
      best = day;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Find the day a set of prices belongs to.
 *
 * @param {Prepared} prepared
 * @param {Record<string, number>} claim  symbol -> claimed USD price
 * @param {{ resamples?: number, seed?: number }} [options]
 * @returns {null | {
 *   index: number, day: string,
 *   miss: number,                 // typical relative error on the best day, 0.04 = 4%
 *   interval: { from: string, to: string, fromIndex: number, toIndex: number },
 *   curve: Float64Array,          // miss for every day (NaN where not scored)
 *   atEdge: boolean,              // best day is in the first week we have: the truth may be older
 *   coins: { symbol: string, claimed: number, actual: number|null, error: number|null }[],
 * }}
 */
export function fitDate(prepared, claim, options = {}) {
  const { resamples = 200, seed = 1 } = options;
  const dayCount = prepared.days.length;

  const used = [];
  const rows = [];
  prepared.symbols.forEach((symbol, at) => {
    const claimed = claim[symbol];
    if (!(claimed > 0) || !Number.isFinite(claimed)) return;
    const logClaim = Math.log(claimed);
    const logs = prepared.logs[at];
    const row = new Float64Array(dayCount);
    for (let day = 0; day < dayCount; day += 1) row[day] = Math.abs(logClaim - logs[day]);
    used.push({ symbol, at, claimed });
    rows.push(row);
  });
  if (used.length < MIN_COINS) return null;

  const minCoins = Math.max(MIN_COINS, Math.ceil(used.length * MIN_COVERAGE));
  const everyRow = used.map((_, i) => i);
  const logCurve = new Float64Array(dayCount);
  const index = scoreDays(rows, everyRow, dayCount, minCoins, logCurve);
  if (index < 0) return null;

  // Bootstrap over coins: how far does the best day move if the claim had been
  // a slightly different basket? The middle 80% of those days is the interval.
  const random = mulberry32(seed);
  const hits = [];
  const pick = new Array(used.length);
  for (let round = 0; round < resamples; round += 1) {
    for (let i = 0; i < pick.length; i += 1) pick[i] = Math.floor(random() * used.length);
    const hit = scoreDays(rows, pick, dayCount, minCoins, null);
    if (hit >= 0) hits.push(hit);
  }
  hits.sort((a, b) => a - b);
  const fromIndex = hits.length ? Math.min(index, hits[Math.floor(hits.length * 0.1)]) : index;
  const toIndex = hits.length ? Math.max(index, hits[Math.ceil(hits.length * 0.9) - 1]) : index;

  const firstScored = logCurve.findIndex((score) => score === score);
  return {
    index,
    day: prepared.days[index],
    miss: Math.expm1(logCurve[index]),
    interval: { from: prepared.days[fromIndex], to: prepared.days[toIndex], fromIndex, toIndex },
    curve: logCurve.map((score) => Math.expm1(score)),
    // Within the first week the curve is usually still falling toward the edge.
    atEdge: index - firstScored < 7,
    coins: used.map(({ symbol, at, claimed }) => {
      const log = prepared.logs[at][index];
      const actual = log === log ? Math.exp(log) : null;
      return { symbol, claimed, actual, error: actual ? claimed / actual - 1 : null };
    }),
  };
}

/**
 * Plain-words reading of a fit.
 *  sharp: the prices sit on one day
 *  loose: they sit around one period, but not on a day
 *  none:  no day in the record looks like this
 * @param {{ miss: number }} fit
 * @returns {"sharp" | "loose" | "none"}
 */
export function verdict(fit) {
  if (fit.miss <= 0.05) return "sharp";
  if (fit.miss <= 0.15) return "loose";
  return "none";
}

/** Whole days from one ISO day to another. */
export function daysBetween(from, to) {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
}
