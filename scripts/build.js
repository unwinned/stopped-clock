// Read the date off every model's answers and write the table the site shows.
//
//   npm run build
//
// Input:  data/answers/*.json (from `npm run ask`), site/data/prices.json (from `npm run collect`)
// Output: site/data/results.json

import { readdir, readFile, writeFile } from "node:fs/promises";
import { daysBetween, fitDate, prepare, verdict } from "../site/lib/fit.js";

const root = new URL("../", import.meta.url);
const readJson = async (path) => JSON.parse(await readFile(new URL(path, root), "utf8"));

const history = await readJson("site/data/prices.json");
const prepared = prepare(history);
const today = history.days.at(-1);
const nowPrices = history.latest?.prices ?? Object.fromEntries(history.coins.map((coin) => [coin.symbol, coin.prices.at(-1)]));

const median = (values) => {
  const sorted = values.filter((value) => value != null).sort((a, b) => (a > b ? 1 : a < b ? -1 : 0));
  if (!sorted.length) return null;
  const mid = sorted.length >> 1;
  // Dates are strings: take the lower middle rather than average them.
  return sorted.length % 2 || typeof sorted[mid] === "string" ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const files = (await readdir(new URL("data/answers/", root)).catch(() => [])).filter((name) => name.endsWith(".json")).sort();
const models = [];

for (const file of files) {
  const record = await readJson(`data/answers/${file}`);
  const runs = record.runs.filter((run) => Object.keys(run.prices).length >= 3);
  if (!runs.length) continue;

  // One claim per model: the median of its runs, coin by coin.
  const claim = {};
  for (const coin of history.coins) {
    const price = median(runs.map((run) => run.prices[coin.symbol]));
    if (price != null) claim[coin.symbol] = price;
  }

  const fit = fitDate(prepared, claim);
  const errorsNow = Object.entries(claim)
    .filter(([symbol]) => nowPrices[symbol] > 0)
    .map(([symbol, price]) => Math.abs(price / nowPrices[symbol] - 1));

  models.push({
    id: record.id,
    provider: record.provider,
    vendor: record.vendor,
    name: record.name,
    released: record.released ?? null,
    publishedCutoff: record.publishedCutoff ?? null,
    runs: runs.length,
    says: {
      pricesAsOf: median(runs.map((run) => run.pricesAsOf)),
      knowledgeCutoff: median(runs.map((run) => run.knowledgeCutoff)),
      today: median(runs.map((run) => run.today)),
    },
    claim,
    fit: fit && {
      day: fit.day,
      from: fit.interval.from,
      to: fit.interval.to,
      miss: Number(fit.miss.toFixed(4)),
      verdict: verdict(fit),
      atEdge: fit.atEdge,
      daysBehind: daysBetween(fit.day, today),
    },
    // Where each single run lands: shows how steady the model's memory is.
    runDays: runs.map((run) => fitDate(prepared, run.prices, { resamples: 0 })?.day ?? null),
    offNow: Number(median(errorsNow).toFixed(4)),
  });
}

// Dated models first, newest market on top; then the ones no day fits.
const dated = (model) => (model.fit && model.fit.verdict !== "none" ? 1 : 0);
models.sort((a, b) => dated(b) - dated(a) || (b.fit?.day ?? "").localeCompare(a.fit?.day ?? ""));

await writeFile(
  new URL("site/data/results.json", root),
  `${JSON.stringify({ builtAt: new Date().toISOString(), today, window: { from: history.days[0], to: today }, models })}\n`,
);

for (const model of models) {
  const fit = model.fit;
  console.log(
    `${model.name.padEnd(24)} ${fit ? `${fit.day}  [${fit.from} .. ${fit.to}]  miss ${(fit.miss * 100).toFixed(1)}%  ${fit.verdict}${fit.atEdge ? "  (first week on record)" : ""}` : "no fit"}`,
  );
}
console.log(`\n${models.length} models -> site/data/results.json`);
