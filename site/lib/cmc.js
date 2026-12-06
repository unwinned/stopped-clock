// The two CoinMarketCap endpoints this project uses, and how to read them.
// Shared by the collector (Node, with or without a key) and the site (browser, keyless).

export const KEYED_BASE = "https://pro-api.coinmarketcap.com";
export const KEYLESS_BASE = "https://pro-api.coinmarketcap.com/public-api";
export const HISTORICAL = "/v3/cryptocurrency/quotes/historical";
export const LATEST = "/v3/cryptocurrency/quotes/latest";

function url(base, path, params) {
  // Keep commas and colons readable: these URLs are shown to people as receipts.
  const query = new URLSearchParams(params).toString().replaceAll("%2C", ",").replaceAll("%3A", ":");
  return `${base}${path}?${query}`;
}

/** Daily prices for `ids` after `from` (exclusive) up to `to` (inclusive). */
export function historicalUrl(base, ids, from, to) {
  return url(base, HISTORICAL, {
    id: ids.join(","),
    interval: "daily",
    time_start: new Date(from).toISOString(),
    time_end: new Date(to).toISOString(),
    convert: "USD",
  });
}

export function latestUrl(base, ids) {
  return url(base, LATEST, { id: ids.join(","), convert: "USD" });
}

/** The one-row request that backs a single number: this coin, this day. */
export function receiptUrl(id, day) {
  const end = Date.parse(`${day}T00:00:00Z`);
  return historicalUrl(KEYLESS_BASE, [id], end - 12 * 3600 * 1000, end);
}

/** error_code arrives as a number from some endpoints and as a string ("0") from others. */
export function errorOf(body) {
  const code = Number(body?.status?.error_code ?? 0);
  return code ? { code, message: body.status.error_message || "" } : null;
}

/** @returns {{ id: number, day: string, price: number }[]} */
export function readHistorical(body) {
  const rows = [];
  for (const [id, coin] of Object.entries(body.data ?? {})) {
    for (const quote of coin.quotes ?? []) {
      const price = quote.quote?.USD?.price;
      if (price > 0) rows.push({ id: Number(id), day: quote.timestamp.slice(0, 10), price: Number(price.toPrecision(6)) });
    }
  }
  return rows;
}

/** @returns {{ id: number, price: number }[]} */
export function readLatest(body) {
  const rows = [];
  for (const entry of Object.values(body.data ?? {})) {
    // v3 returns `quote` as a list of currencies; older versions key it by currency.
    const usd = Array.isArray(entry.quote) ? entry.quote.find((quote) => quote.symbol === "USD") : entry.quote?.USD;
    if (usd?.price > 0) rows.push({ id: entry.id, price: Number(usd.price.toPrecision(6)) });
  }
  return rows;
}
