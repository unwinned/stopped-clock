// Read the date off a text, from the command line.
//
//   npm run date -- "BTC 68,000, ETH 2,000, SOL 85, XRP 1.40"
//   cat post.txt | npm run date

import { readFile } from "node:fs/promises";
import { text as readStdin } from "node:stream/consumers";
import { daysBetween, fitDate, prepare, verdict } from "../site/lib/fit.js";
import { parseClaims } from "../site/lib/parse.js";

const root = new URL("../", import.meta.url);
const readJson = async (path) => JSON.parse(await readFile(new URL(path, root), "utf8"));
const [coins, history] = await Promise.all([readJson("site/data/coins.json"), readJson("site/data/prices.json")]);

const text = process.argv.slice(2).join(" ") || (await readStdin(process.stdin));
const claims = parseClaims(text, coins);
const fit = fitDate(prepare(history), claims);
if (!fit) {
  console.error(`Found ${Object.keys(claims).length} coin prices. At least three are needed to read a date.`);
  process.exit(1);
}

const percent = (ratio) => `${(ratio * 100).toFixed(1)}%`;
const kind = verdict(fit);
console.log(kind === "none" ? `No day on record fits (closest: ${fit.day}, typical miss ${percent(fit.miss)}).` : `${fit.day}  (${kind} match)`);
console.log(`80% interval  ${fit.interval.from} .. ${fit.interval.to}`);
console.log(`typical miss  ${percent(fit.miss)} across ${fit.coins.filter((coin) => coin.actual).length} coins`);
console.log(`days ago      ${daysBetween(fit.day, new Date().toISOString().slice(0, 10))}`);
if (fit.atEdge) console.log(`note          best day is in the first week of the table (from ${history.days[0]}): the prices may be older`);
