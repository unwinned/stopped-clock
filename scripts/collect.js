// Collect daily USD prices for the coin list from the CoinMarketCap API and
// write the table the fit runs on.
//
//   npm run collect
//
// With CMC_API_KEY set it uses the keyed API, without it the keyless public API.
// Both Basic and keyless serve 12 months; a plan with deeper history can go
// back further with HISTORY_START=2021-01-01.
// New days are merged into the table already on disk, so a short refresh never
// throws away history that a deeper run collected earlier.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { KEYED_BASE, KEYLESS_BASE, errorOf, historicalUrl, latestUrl, readHistorical, readLatest } from "../site/lib/cmc.js";

const KEY = process.env.CMC_API_KEY || "";
const BASE = KEY ? KEYED_BASE : KEYLESS_BASE;

const DAY = 86400000;
const WINDOW_DAYS = 365; // days per request
const IDS_PER_CALL = 20;
const PAUSE_MS = 1500; // well under every plan's per-minute limit

const root = new URL("../", import.meta.url);
const readJson = async (path) => JSON.parse(await readFile(new URL(path, root), "utf8"));
const writeJson = (path, value) => writeFile(new URL(path, root), `${JSON.stringify(value)}\n`);
const isoDay = (time) => new Date(time).toISOString().slice(0, 10);

/** One line per request: what was asked, what came back. Shown on the site. */
const receipts = [];

async function call(url) {
  const started = Date.now();
  const response = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "stopped-clock/0.1", ...(KEY && { "X-CMC_PRO_API_KEY": KEY }) },
  });
  const body = await response.json().catch(() => null);
  receipts.push({
    at: new Date(started).toISOString(),
    url, // the key travels in a header, never in the URL
    status: response.status,
    credits: body?.status?.credit_count ?? null,
    ms: Date.now() - started,
  });
  const error = errorOf(body);
  if (!response.ok || error) {
    throw new Error(`CoinMarketCap answered ${response.status} (code ${error?.code ?? "-"}): ${error?.message || response.statusText}\n  ${url}`);
  }
  await sleep(PAUSE_MS);
  return body;
}

const coins = await readJson("site/data/coins.json");
const now = Date.now();
// Basic and keyless refuse anything older than 12 months, so stay a day inside it.
const start = process.env.HISTORY_START ? Date.parse(process.env.HISTORY_START) : now - 364 * DAY;
if (Number.isNaN(start)) throw new Error("HISTORY_START must be a date like 2021-01-01");

/** @type {Map<string, Map<number, number>>} day -> coin id -> price */
const table = new Map();
let sample = null;

for (let from = start; from < now; from += WINDOW_DAYS * DAY) {
  const to = Math.min(from + WINDOW_DAYS * DAY, now);
  for (let i = 0; i < coins.length; i += IDS_PER_CALL) {
    const ids = coins.slice(i, i + IDS_PER_CALL).map((coin) => coin.id);
    const body = await call(historicalUrl(BASE, ids, from, to));
    const rows = readHistorical(body);
    for (const { id, day, price } of rows) {
      if (!table.has(day)) table.set(day, new Map());
      table.get(day).set(id, price);
    }
    receipts.at(-1).points = rows.length;
    console.log(`${isoDay(from)} .. ${isoDay(to)}  ${ids.length} coins  ${rows.length} points  ${receipts.at(-1).credits} credits`);
    if (!sample) {
      const [id, coin] = Object.entries(body.data)[0];
      sample = { request: receipts.at(-1).url, status: body.status, data: { [id]: { ...coin, quotes: coin.quotes.slice(0, 2) } } };
    }
  }
}

// Merge with what is already on disk.
const previous = await readJson("site/data/prices.json").catch(() => null);
if (previous) {
  previous.days.forEach((day, at) => {
    if (table.has(day)) return;
    const row = new Map();
    for (const coin of previous.coins) if (coin.prices[at] != null) row.set(coin.id, coin.prices[at]);
    table.set(day, row);
  });
}

// Prices right now. The history is the expensive part, so a failure here only warns.
let latest = previous?.latest ?? null;
try {
  const body = await call(latestUrl(BASE, coins.map((coin) => coin.id)));
  const prices = {};
  for (const { id, price } of readLatest(body)) prices[coins.find((coin) => coin.id === id).symbol] = price;
  receipts.at(-1).points = Object.keys(prices).length;
  latest = { at: body.status.timestamp, prices };
} catch (error) {
  console.warn(`Latest prices not refreshed: ${error.message}`);
}

const days = [...table.keys()].sort();
await mkdir(new URL("site/data/", root), { recursive: true });
await writeJson("site/data/prices.json", {
  source: `CoinMarketCap API ${new URL(receipts[0].url).pathname}, interval=daily, convert=USD`,
  fetchedAt: new Date(now).toISOString(),
  days,
  latest,
  coins: coins.map((coin) => ({
    id: coin.id,
    symbol: coin.symbol,
    name: coin.name,
    prices: days.map((day) => table.get(day).get(coin.id) ?? null),
  })),
});
await writeJson("site/data/receipts.json", { base: BASE, keyed: Boolean(KEY), calls: receipts });
await writeFile(new URL("docs/sample-response.json", root), `${JSON.stringify(sample, null, 2)}\n`);

const credits = receipts.reduce((sum, receipt) => sum + (receipt.credits ?? 0), 0);
console.log(`\n${days.length} days (${days[0]} .. ${days.at(-1)}), ${coins.length} coins, ${receipts.length} requests, ${credits} credits`);
