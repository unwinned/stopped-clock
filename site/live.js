// Live prices, straight from the visitor's browser to CoinMarketCap's keyless
// public API. No key and no server of ours in between.
//
// The page works without this: the bundled table is enough to read old dates.
// The live calls add the days since the table was built, and the price right now.

import { KEYLESS_BASE, errorOf, historicalUrl, latestUrl, readHistorical, readLatest } from "./lib/cmc.js";

async function call(url, receipts) {
  const started = Date.now();
  const receipt = { at: new Date(started).toISOString(), url, status: 0, credits: null, points: 0, ms: 0 };
  receipts.push(receipt);
  try {
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    const body = await response.json().catch(() => null);
    receipt.status = response.status;
    receipt.credits = body?.status?.credit_count ?? null;
    const error = errorOf(body);
    if (!response.ok || error) {
      receipt.error = error?.message || response.statusText;
      return null;
    }
    return body;
  } catch (error) {
    receipt.error = error.message; // offline, blocked, or the browser refused the request
    return null;
  } finally {
    receipt.ms = Date.now() - started;
  }
}

/**
 * Bring the price table up to date.
 * @returns {Promise<{ history: object, receipts: object[], live: boolean }>}
 */
export async function refresh(history) {
  const receipts = [];
  const ids = history.coins.map((coin) => coin.id);
  const byId = new Map(history.coins.map((coin) => [coin.id, coin]));
  const days = [...history.days];
  const prices = new Map(history.coins.map((coin) => [coin.id, [...coin.prices]]));
  let live = false;

  // Daily snapshots the bundled table does not have yet.
  const lastDay = Date.parse(`${days.at(-1)}T00:00:00Z`);
  if (Date.now() - lastDay > 86400000) {
    const body = await call(historicalUrl(KEYLESS_BASE, ids, lastDay, Date.now()), receipts);
    if (body) {
      const rows = readHistorical(body);
      receipts.at(-1).points = rows.length;
      for (const day of [...new Set(rows.map((row) => row.day))].sort()) {
        if (days.includes(day)) continue;
        days.push(day);
        for (const column of prices.values()) column.push(null);
      }
      for (const { id, day, price } of rows) prices.get(id)[days.indexOf(day)] = price;
      live = true;
    }
  }

  let latest = history.latest ?? null;
  const body = await call(latestUrl(KEYLESS_BASE, ids), receipts);
  if (body) {
    const now = {};
    for (const { id, price } of readLatest(body)) if (byId.has(id)) now[byId.get(id).symbol] = price;
    receipts.at(-1).points = Object.keys(now).length;
    latest = { at: body.status.timestamp, prices: now };
    live = true;
  }

  return {
    live,
    receipts,
    history: { ...history, days, latest, coins: history.coins.map((coin) => ({ ...coin, prices: prices.get(coin.id) })) },
  };
}
