import assert from "node:assert/strict";
import { test } from "node:test";
import { daysBetween, fitDate, prepare, verdict } from "../site/lib/fit.js";

// A made-up market: twelve coins on seeded random walks over 400 days.
function market() {
  let seed = 42;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const days = Array.from({ length: 400 }, (_, i) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10));
  const coins = Array.from({ length: 12 }, (_, c) => {
    let price = 10 ** (c % 5);
    const prices = days.map(() => {
      price *= Math.exp((random() - 0.5) * 0.08);
      return price;
    });
    return { id: c, symbol: `C${c}`, name: `Coin ${c}`, prices };
  });
  return { days, coins, random };
}

test("finds the day a noisy, rounded set of prices came from", () => {
  const { days, coins, random } = market();
  const prepared = prepare({ days, coins });
  for (const target of [20, 150, 250, 380]) {
    const claim = {};
    for (const coin of coins) {
      const noisy = coin.prices[target] * Math.exp((random() - 0.5) * 0.06);
      claim[coin.symbol] = Number(noisy.toPrecision(2));
    }
    const fit = fitDate(prepared, claim);
    assert.ok(Math.abs(fit.index - target) <= 5, `day ${target} was read as ${fit.index}`);
    assert.ok(fit.interval.fromIndex <= fit.index && fit.index <= fit.interval.toIndex);
    assert.notEqual(verdict(fit), "none");
  }
});

test("says so when no day looks like the claim", () => {
  const { days, coins, random } = market();
  const claim = {};
  for (const coin of coins) claim[coin.symbol] = coin.prices[100] * Math.exp((random() - 0.5) * 4);
  assert.equal(verdict(fitDate(prepare({ days, coins }), claim)), "none");
});

test("skips days before a coin existed and flags a match on the first day", () => {
  const { days, coins } = market();
  coins[0].prices = coins[0].prices.map((price, i) => (i < 200 ? null : price));
  const prepared = prepare({ days, coins });

  const early = Object.fromEntries(coins.slice(1).map((coin) => [coin.symbol, coin.prices[50]]));
  assert.equal(fitDate(prepared, early).index, 50);

  const first = Object.fromEntries(coins.slice(1).map((coin) => [coin.symbol, coin.prices[0]]));
  assert.equal(fitDate(prepared, first).atEdge, true);
});

test("needs at least three known coins", () => {
  const { days, coins } = market();
  assert.equal(fitDate(prepare({ days, coins }), { C0: 1, C1: 10, NOPE: 5 }), null);
});

test("counts days between two dates", () => {
  assert.equal(daysBetween("2026-02-14", "2026-12-05"), 294);
});
