import { curveChart, fill, fmtAgo, fmtDay, fmtMonths, fmtPct, fmtPrice, fmtSigned, h, hideTip, showTip, time, timeTicks } from "./charts.js";
import { receiptUrl } from "./lib/cmc.js";
import { daysBetween, fitDate, prepare, verdict } from "./lib/fit.js";
import { parseClaims } from "./lib/parse.js";
import { refresh } from "./live.js";

const load = (name) => fetch(`data/${name}.json`).then((response) => (response.ok ? response.json() : null)).catch(() => null);
const [coins, bundled, results, collected] = await Promise.all(["coins", "prices", "results", "receipts"].map(load));

const $ = (selector) => document.querySelector(selector);
const today = () => new Date().toISOString().slice(0, 10);
const median = (values) => {
  const sorted = values.filter((value) => value != null && value === value).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

let history = bundled;
let prepared = prepare(history);
let liveCalls = [];
const models = results?.models ?? [];
const state = {
  vendor: "All",
  model: new URLSearchParams(location.search).get("model"),
};

const VERDICT = {
  sharp: { icon: "●", label: "Sharp match" },
  loose: { icon: "◐", label: "Loose match" },
  none: { icon: "○", label: "No match" },
};

/** "2026-06" means some day that month: use the middle. */
const asDay = (date) => (date ? (date.length === 7 ? `${date}-15` : date) : null);
const statedCutoff = (model) => asDay(model.publishedCutoff ?? model.says.knowledgeCutoff);
const hasDate = (model) => model.fit && model.fit.verdict !== "none";
const shown = () => models.filter((model) => state.vendor === "All" || model.vendor === state.vendor);
const nowPrices = () => history.latest?.prices ?? Object.fromEntries(history.coins.map((coin) => [coin.symbol, coin.prices.at(-1)]));

// ---------------------------------------------------------------- headline numbers

function renderStats() {
  const list = shown();
  const dated = list.filter(hasDate);
  const start = history.days[0];
  // No day in the table fits, and the model itself puts its prices before the table starts.
  const older = list.filter((model) => !hasDate(model) && asDay(model.says.pricesAsOf) && asDay(model.says.pricesAsOf) < start);
  const stated = median(list.map((model) => asDay(model.says.pricesAsOf)).filter(Boolean).map(time));
  const now = nowPrices();
  const off = list.map((model) =>
    median(Object.entries(model.claim).filter(([symbol]) => now[symbol] > 0).map(([symbol, price]) => Math.abs(price / now[symbol] - 1))),
  );

  const tile = (value, unit, label, hero) =>
    h("div", { class: hero ? "stat hero-stat" : "stat" }, h("div", { class: "value" }, value ?? "–", unit && h("small", null, unit)), h("div", { class: "label" }, label));

  $("#stats").replaceChildren(
    tile(`${older.length}`, `of ${list.length}`, `Models that remember a market older than this table, which starts on ${fmtDay(start)}`, true),
    tile(stated == null ? null : new Date(stated).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }), null, "Median date the models give for their own prices"),
    tile(`${dated.length}`, `of ${list.length}`, "Models whose prices sit on a readable day"),
    tile(median(off) == null ? null : (median(off) * 100).toFixed(0), "%", "Typical gap between a remembered price and the price right now"),
  );
}

// ---------------------------------------------------------------- the board

function renderFilters() {
  const vendors = [...new Set(models.map((model) => model.vendor))].sort();
  const box = $("#filters");
  box.hidden = vendors.length < 2;
  box.replaceChildren(
    ...["All", ...vendors].map((vendor) =>
      h("button", {
        type: "button",
        class: vendor === state.vendor ? "chip on" : "chip",
        "aria-pressed": String(vendor === state.vendor),
        onclick: () => {
          state.vendor = vendor;
          renderFilters();
          renderStats();
          renderBoard();
        },
      }, vendor),
    ),
  );
}

function renderBoard() {
  const list = shown();
  const board = $("#board");
  if (!list.length) {
    board.replaceChildren(h("p", { class: "empty" }, "No model answers yet. Run `npm run ask` and `npm run build`."));
    return;
  }

  const marks = list.flatMap((model) => [model.fit?.from, model.fit?.day, model.released, statedCutoff(model)]).filter(Boolean).map(time);
  const t1 = time(today());
  const t0 = Math.min(...marks, t1 - 200 * 86400000) - 25 * 86400000;
  const x = (day) => `${(((time(day) - t0) / (t1 - t0)) * 100).toFixed(2)}%`;
  const ticks = timeTicks(t0, t1);
  const place = (at) => ((at - t0) / (t1 - t0)) * 100;
  const gridlines = () => ticks.map((tick) => h("i", { class: "tick", style: { left: `${place(tick.at).toFixed(2)}%` } }));

  const header = h("div", { class: "row header", role: "row" },
    h("div", { role: "columnheader" }, "Model"),
    h("div", { class: "track axis", role: "columnheader", "aria-label": "Timeline" },
      // Labels that would run into "today" or off the left edge are dropped; their gridlines stay.
      ...ticks.filter((tick) => place(tick.at) > 3 && place(tick.at) < 90).map((tick) => h("span", { class: tick.major ? "major" : null, style: { left: `${place(tick.at).toFixed(2)}%` } }, tick.label)),
      h("span", { class: "now", style: { left: "100%" } }, "today"),
    ),
    h("div", { class: "num", role: "columnheader" }, "Market date"),
    h("div", { class: "num", role: "columnheader" }, "Age at release"),
    h("div", { class: "num", role: "columnheader" }, "Typical miss"),
  );

  const rows = list.map((model) => {
    const fit = model.fit;
    const dated = hasDate(model);
    const cutoff = statedCutoff(model);
    const age = dated && model.released ? daysBetween(fit.day, model.released) : null;

    const track = h("div", { class: "track", role: "cell" }, ...gridlines());
    if (dated && model.released) {
      const [a, b] = [fit.day, model.released].sort();
      track.append(h("i", { class: "link", style: { left: x(a), width: `calc(${x(b)} - ${x(a)})` } }));
    }
    if (dated) track.append(h("i", { class: "band", style: { left: x(fit.from), width: `calc(${x(fit.to)} - ${x(fit.from)})` } }));
    if (cutoff) track.append(h("i", { class: "cutoff", style: { left: x(cutoff) } }));
    if (model.released) track.append(h("i", { class: "release", style: { left: x(model.released) } }));
    if (dated) track.append(h("i", { class: "dot", style: { left: x(fit.day) } }));
    else track.append(h("span", { class: "nofit" }, fit?.atEdge ? `older than this table (${fmtDay(history.days[0])})` : "no day on record fits"));

    const describe = (event) =>
      showTip(event,
        h("strong", null, dated ? fmtDay(fit.day) : "No day fits"),
        h("span", null, dated ? `${model.name}: the day its prices belong to` : `${model.name}: closest day misses by ${fit ? fmtPct(fit.miss) : "?"}`),
        dated && h("span", null, `80% interval ${fmtDay(fit.from)} to ${fmtDay(fit.to)}`),
        cutoff && h("span", null, `${model.publishedCutoff ? "Published" : "States"} cutoff ${model.publishedCutoff ?? model.says.knowledgeCutoff}`),
        model.released && h("span", null, `Released ${fmtDay(model.released)}${age == null ? "" : `, ${fmtMonths(age)} after its market`}`),
      );

    return h("div", {
        class: `row${model.id === state.model ? " on" : ""}`,
        role: "row",
        tabindex: "0",
        "aria-selected": String(model.id === state.model),
        onclick: () => select(model.id, true),
        onkeydown: (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            select(model.id, true);
          }
        },
        onpointermove: describe,
        onpointerleave: hideTip,
      },
      h("div", { class: "who", role: "cell" }, h("b", null, model.name), h("span", null, model.vendor)),
      track,
      h("div", { class: "num", role: "cell" }, dated ? fmtDay(fit.day) : "–"),
      h("div", { class: "num", role: "cell" }, age == null ? "–" : fmtMonths(age)),
      h("div", { class: "num", role: "cell" }, fit ? fmtPct(fit.miss) : "–", fit && h("i", { class: `mark ${fit.verdict}`, title: VERDICT[fit.verdict].label }, VERDICT[fit.verdict].icon)),
    );
  });

  board.replaceChildren(header, ...rows);
}

function select(id, scroll) {
  state.model = id;
  const url = new URL(location.href);
  url.searchParams.set("model", id);
  window.history.replaceState(null, "", url);
  renderBoard();
  renderModel();
  if (scroll) $("#reading").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

// ---------------------------------------------------------------- one reading: date, curve, coin table

/**
 * @param {HTMLElement} box
 * @param {{ kicker: string, claim: Record<string, number>, fit: ReturnType<typeof fitDate>, facts?: [string, string][], empty?: string }} reading
 */
function renderReading(box, { kicker, claim, fit, facts = [], empty }) {
  if (!fit) {
    fill(box, h("p", { class: "kicker" }, kicker), h("p", { class: "empty" }, empty ?? "At least three coin prices are needed to read a date."));
    return;
  }
  const kind = verdict(fit);
  const count = fit.coins.filter((coin) => coin.actual).length;
  const ago = daysBetween(fit.day, today());

  let sentence;
  if (kind === "none") {
    sentence = `The closest day on record is ${fmtDay(fit.day)}, and even there the typical miss is ${fmtPct(fit.miss)}. These numbers never existed together.`;
    if (fit.atEdge) sentence = `The best match is in the first week of this table (${fmtDay(fit.day)}) with a typical miss of ${fmtPct(fit.miss)}. The prices are probably older than the table.`;
  } else {
    sentence = `${kind === "sharp" ? "These prices sit on one day" : "These prices point at a period around this day"}: ${fmtAgo(ago)}. 80% interval ${fmtDay(fit.interval.from)} to ${fmtDay(fit.interval.to)}. Typical miss ${fmtPct(fit.miss)} across ${count} coins.`;
  }

  const chart = h("div", { class: "chart" });
  const byId = new Map(coins.map((coin) => [coin.symbol, coin]));
  const worst = Math.max(0.1, ...fit.coins.map((coin) => Math.min(0.5, Math.abs(coin.error ?? 0))));

  const table = h("table", { class: "coins" },
    h("thead", null, h("tr", null,
      h("th", null, "Coin"),
      h("th", { class: "num" }, "Claimed"),
      h("th", { class: "num" }, "CoinMarketCap"),
      h("th", null, "Difference"),
      h("th", { class: "num" }, "Receipt"),
    )),
    h("tbody", null, fit.coins.map((coin) => {
      const share = coin.error == null ? 0 : (Math.min(0.5, Math.abs(coin.error)) / worst) * 50;
      return h("tr", null,
        h("td", null, h("b", null, coin.symbol), h("span", { class: "dim" }, byId.get(coin.symbol)?.name ?? "")),
        h("td", { class: "num" }, fmtPrice(coin.claimed)),
        h("td", { class: "num" }, fmtPrice(coin.actual)),
        h("td", null, coin.error == null ? h("span", { class: "dim" }, "not listed that day") : h("div", { class: "diff" },
          h("div", { class: "bar" }, h("i", { class: coin.error >= 0 ? "over" : "under", style: { width: `${share.toFixed(1)}%` } })),
          h("span", null, fmtSigned(coin.error)),
        )),
        h("td", { class: "num" }, h("a", { href: receiptUrl(byId.get(coin.symbol).id, fit.day), target: "_blank", rel: "noopener" }, "API call")),
      );
    })),
  );

  fill(box,
    h("p", { class: "kicker" }, kicker),
    h("div", { class: "answer" },
      h("div", { class: "date" }, kind === "none" ? "No day fits" : fmtDay(fit.day)),
      h("span", { class: `verdict ${kind}` }, h("i", null, VERDICT[kind].icon), VERDICT[kind].label),
    ),
    h("p", { class: "sentence" }, sentence),
    facts.length ? h("dl", { class: "facts" }, facts.map(([name, value]) => h("div", null, h("dt", null, name), h("dd", null, value)))) : null,
    h("h3", null, "How well every day on record matches"),
    h("p", { class: "hint" }, "Typical miss between the claimed prices and CoinMarketCap's prices, day by day. Lower is closer. The shaded band is the 80% interval."),
    chart,
    h("h3", null, `Coin by coin on ${fmtDay(fit.day)}`),
    h("p", { class: "hint keyline" }, h("i", { class: "sw over" }), "claimed higher", h("i", { class: "sw under" }), "claimed lower than CoinMarketCap that day"),
    h("div", { class: "scroll" }, table),
  );
  curveChart(chart, { days: history.days, curve: fit.curve, index: fit.index, interval: fit.interval });
}

function renderModel() {
  const model = models.find((entry) => entry.id === state.model);
  if (!model) {
    $("#reading").replaceChildren();
    return;
  }
  renderReading($("#reading"), {
    kicker: `${model.name} · ${model.vendor}`,
    claim: model.claim,
    fit: fitDate(prepared, model.claim),
    facts: [
      ["It says its prices are from", model.says.pricesAsOf ?? "not stated"],
      [model.publishedCutoff ? "Published knowledge cutoff" : "It says its cutoff is", model.publishedCutoff ?? model.says.knowledgeCutoff ?? "not stated"],
      ["It guesses today is", model.says.today ?? "not stated"],
      ["Released", model.released ? fmtDay(model.released) : "unknown"],
      ["Runs", `${model.runs}${model.runDays?.length > 1 ? ` (each lands on ${[...new Set(model.runDays.filter(Boolean).map(fmtDay))].join(", ")})` : ""}`],
    ],
  });
}

// ---------------------------------------------------------------- date any text

const textBox = $("#text");

function renderText() {
  const claims = parseClaims(textBox.value, coins);
  const found = Object.entries(claims);
  $("#found").textContent = found.length
    ? `Found ${found.length} ${found.length === 1 ? "price" : "prices"}: ${found.map(([symbol, price]) => `${symbol} ${fmtPrice(price)}`).join(", ")}`
    : textBox.value.trim() ? "No coin prices found in this text yet." : "";
  renderReading($("#tool-reading"), {
    kicker: "Your text",
    claim: claims,
    fit: found.length >= 3 ? fitDate(prepared, claims) : null,
    empty: found.length ? "Found fewer than three coin prices. Three is the minimum to read a date." : "Paste a text with coin prices, or pick an example.",
  });
}

function samples() {
  const at = Math.max(0, history.days.length - 41);
  const price = (symbol) => {
    const value = history.coins.find((coin) => coin.symbol === symbol)?.prices[at];
    return value == null ? null : fmtPrice(Number(value.toPrecision(3)));
  };
  const line = (pairs) => pairs.filter(([, symbol]) => price(symbol)).map(([name, symbol]) => `${name} at ${price(symbol)}`).join(", ");
  const update =
    `Morning update. ${line([["Bitcoin", "BTC"], ["Ethereum", "ETH"], ["Solana", "SOL"], ["BNB", "BNB"]])}. ` +
    `Among the majors, ${line([["XRP", "XRP"], ["Dogecoin", "DOGE"], ["Cardano", "ADA"], ["Chainlink", "LINK"], ["Avalanche", "AVAX"]])}. ` +
    `Elsewhere ${line([["Litecoin", "LTC"], ["Polkadot", "DOT"], ["Stellar", "XLM"], ["Uniswap", "UNI"], ["Hedera", "HBAR"]])}.`;
  const model = models.find((entry) => entry.id === state.model) ?? models.find(hasDate) ?? models[0];
  const now = history.latest?.prices;

  return [
    ["A market update", update],
    model && [`${model.name}'s answer`, JSON.stringify({ prices: model.claim }, null, 1)],
    now && ["Prices right now", Object.entries(now).slice(0, 14).map(([symbol, value]) => `${symbol} ${fmtPrice(value)}`).join(", ")],
    ["Made-up numbers", "BTC $150,000, ETH $900, SOL $400, XRP $0.20, DOGE $1.10, ADA $3.00, LINK $2.00, LTC $300, AVAX $95"],
  ].filter(Boolean);
}

function renderSamples() {
  $("#samples").replaceChildren(
    ...samples().map(([label, text]) =>
      h("button", { type: "button", class: "chip", onclick: () => { textBox.value = text; renderText(); } }, label),
    ),
  );
}

let typing = 0;
textBox.addEventListener("input", () => {
  clearTimeout(typing);
  typing = setTimeout(renderText, 180);
});

// ---------------------------------------------------------------- receipts

function renderCalls() {
  const table = (title, calls) =>
    h("div", { class: "scroll" },
      h("table", { class: "calls-table" },
        h("caption", null, title),
        h("thead", null, h("tr", null, h("th", null, "When (UTC)"), h("th", null, "Request"), h("th", { class: "num" }, "Status"), h("th", { class: "num" }, "Credits"), h("th", { class: "num" }, "Prices"))),
        h("tbody", null, calls.map((call) => {
          const shownUrl = call.url.replace(/^https:\/\/pro-api\.coinmarketcap\.com/, "");
          const keyless = call.url.includes("/public-api/");
          return h("tr", null,
            h("td", null, call.at.slice(0, 19).replace("T", " ")),
            h("td", { class: "url" }, keyless ? h("a", { href: call.url, target: "_blank", rel: "noopener" }, shownUrl) : shownUrl),
            h("td", { class: "num" }, call.status || "failed", call.error && h("span", { class: "dim" }, ` ${call.error}`)),
            h("td", { class: "num" }, call.credits ?? "–"),
            h("td", { class: "num" }, call.points ?? "–"),
          );
        })),
      ),
    );

  fill($("#calls"),
    collected?.calls?.length ? table(`Collected for this page${collected.keyed ? " with an API key" : " through the keyless public API"}`, collected.calls) : null,
    liveCalls.length ? table("From your browser, just now, through the keyless public API", liveCalls) : null,
  );
}

function renderLive(result) {
  const chip = $("#live");
  const label = chip.querySelector("b");
  if (result?.live) {
    chip.className = "live on";
    label.textContent = `Live from CoinMarketCap · ${(history.latest?.at ?? new Date().toISOString()).slice(11, 16)} UTC`;
  } else {
    const failed = result?.receipts.find((receipt) => receipt.error);
    chip.className = "live off";
    label.textContent = `Price table of ${fmtDay(history.days.at(-1))}`;
    chip.title = failed ? `Live request did not go through: ${failed.status || ""} ${failed.error}` : chip.title;
  }
}

// ---------------------------------------------------------------- start

$("#models-note").textContent = models.length
  ? `Each model got the same question with no tools: what do these ${history.coins.length} coins cost? The dot is the day its answers belong to. Pick a row to see why.` +
    (models.some((model) => model.provider === "preview")
      ? " Preliminary: these rows come from a one-run trial with a short history window. The full run over every vendor replaces them."
      : "")
  : "";
if (!models.some((model) => model.id === state.model)) state.model = (models.find(hasDate) ?? models[0])?.id ?? null;

renderFilters();
renderStats();
renderBoard();
renderModel();
renderSamples();
textBox.value = samples()[0][1];
renderText();
renderCalls();

// Then bring the table up to date from the visitor's own browser.
refresh(history).then((result) => {
  history = result.history;
  prepared = prepare(history);
  liveCalls = result.receipts;
  renderLive(result);
  renderStats();
  renderBoard();
  renderModel();
  renderSamples();
  renderText();
  renderCalls();
});
