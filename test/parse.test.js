import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseClaims } from "../site/lib/parse.js";

const coins = JSON.parse(readFileSync(new URL("../site/data/coins.json", import.meta.url), "utf8"));
const parse = (text) => parseClaims(text, coins);

test("reads a market update written as prose", () => {
  const text =
    "Bitcoin is trading at $92,139.33 (-1.4% in 24h), Ethereum sits near 3.1k and SOL changes hands at $138. " +
    "Bitcoin Cash: $560, Shiba Inu 0.0000085.";
  assert.deepEqual(parse(text), { BTC: 92139.33, ETH: 3100, SOL: 138, BCH: 560, SHIB: 0.0000085 });
});

test("reads a JSON answer from a model", () => {
  assert.deepEqual(parse('{"prices": {"BTC": 68000, "XRP": 1.40, "DOGE": 0.095, "SHIB": 8e-6}}'), {
    BTC: 68000,
    XRP: 1.4,
    DOGE: 0.095,
    SHIB: 0.000008,
  });
});

test("does not take percentages, time spans or another coin's price", () => {
  assert.deepEqual(parse("BTC is up 4% over 24h. ETH and SOL rallied; SOL now $140."), { SOL: 140 });
});

test("treats tickers as case sensitive and names as not", () => {
  assert.deepEqual(parse("I am near 100 dots. The link is 5."), {});
  assert.deepEqual(parse("polkadot 4.2, $LINK 15, GRAM 1.6"), { DOT: 4.2, LINK: 15, TON: 1.6 });
});

test("keeps the first priced mention of a coin", () => {
  assert.deepEqual(parse("BTC 90000. Later BTC 95000."), { BTC: 90000 });
});
