# Stopped Clock

**What day is it inside your AI?**

Ask a language model what thirty coins cost and it answers from memory. Those thirty numbers only ever existed
together on one day. Stopped Clock finds that day in CoinMarketCap's price history.

It does two things with the same method:

1. **A leaderboard of AI models.** Every model gets the same question, with no tools. The site shows the day each
   model's prices belong to, next to the cutoff the model states and the day it was released.
2. **A date reader for any text.** Paste a post, a chat answer or a market update. If it quotes at least three coin
   prices, the page tells you which day those prices are from, or that no such day ever existed.

Built for the *Build with CMC: API Hackathon*, track **Data and Visualisation**.

**Live:** [stopped-clock.vercel.app](https://stopped-clock.vercel.app) · **Demo video:** [youtu.be/6xynlGKJwrU](https://youtu.be/6xynlGKJwrU)

## How the date is read

1. **Prices in.** Up to thirty coins, one number each.
2. **Every day is scored.** For each day in CoinMarketCap's daily history, take the absolute log difference between
   each claimed price and that day's price, and keep the median across coins. That median is the day's *typical miss*.
3. **The best day wins.** The 80% interval is where the best day lands when the basket of coins is resampled 200 times.
4. **A verdict in plain words.** Under 5% typical miss the prices sit on one day. From 5% to 15% they point at a
   period. Above that, no day on record looks like them.

The whole method is `site/lib/fit.js`, about 150 lines with no dependencies. The same file runs in Node and in the
browser. On real CoinMarketCap data, twenty coins with a 7% error on every price are dated within 3 days (median);
with three coins the method does not work, which is why three is the minimum and the interval is always shown.

### What it does not say

- A model's memory is a blend of many days. The date is the single day that explains its answers best, not proof
  that the model saw that day's prices.
- The date is not the training cutoff. It is the market the model carries around, which can be older.
- Daily prices are CoinMarketCap's 00:00 UTC snapshots, so a date is good to the day, not the hour.
- The price table covers one year, December 2025 to December 2026: what CoinMarketCap's free plans serve. A model
  whose prices are older lands in the first week of the table and is marked "older than this table". With a plan
  that has deeper history, `HISTORY_START=2021-01-01 npm run collect` widens the table and the same build dates them.

## CoinMarketCap API endpoints used

| Endpoint | What for |
| --- | --- |
| `GET /v3/cryptocurrency/quotes/historical` | The price table: daily USD prices for 30 coins. Keyed (`npm run collect`, a year on Basic), keyless from the visitor's browser for the days since the table was built, and keyless again for every per-coin receipt link. |
| `GET /v3/cryptocurrency/quotes/latest` | Prices right now, for the "gap to today's price" figure and the "prices right now" example. Called keyless from the browser on every visit. |
| `GET /v1/cryptocurrency/map` | Used once to resolve the CoinMarketCap ids in `site/data/coins.json`, so every request is by id and not by ticker. |

Base URLs: `https://pro-api.coinmarketcap.com` with the `X-CMC_PRO_API_KEY` header, and
`https://pro-api.coinmarketcap.com/public-api` with no key.

### Evidence of real API calls

- **Code:** `site/lib/cmc.js` builds the requests and reads the responses. `scripts/collect.js` (Node) and
  `site/live.js` (browser) are the two callers.
- **Response:** `docs/sample-response.json` is a trimmed real response from the last collector run, with the request
  URL and the API's own `status` block (timestamp, credit count).
- **Receipts:** `site/data/receipts.json` lists every request of the last collector run: time, URL, HTTP status,
  credits and number of prices returned. The site shows this table, adds the requests your own browser just made,
  and links every row of every coin table to the one request that returns that coin on that day.

## What the API made possible, and where it got in the way

**Made possible**

- One request returns a year of daily prices for twenty coins (7,300 prices for 73 credits). The whole table for
  thirty coins is two requests per year of history.
- The keyless public API answers browsers directly (`access-control-allow-origin: *`). That is why the site has no
  backend and still shows live data: the visitor's browser asks CoinMarketCap itself.
- Stable ids. Toncoin was renamed and now answers as `GRAM`, but id `11419` kept working without any change here.

**Got in the way**

- `status.error_code` is the number `0` on `quotes/historical` and the string `"0"` on `quotes/latest` (v3).
  `error_message` is `null` on one and `""` on the other. A truthiness check that works on the first breaks on the second.
- `quote` is an object keyed by currency (`quote.USD.price`) on `quotes/historical` and a list
  (`quote[0].price`, with `symbol: "USD"`) on `quotes/latest` v3.
- The historical price guide shows `data` as an array; the live `quotes/historical` response is an object keyed by id.
- `time_start` is exclusive and `time_end` is inclusive. We only found out by counting rows.
- The keyless limit answers `429` with error code `1022`, which is not in the documented error table. Successful
  responses carry no rate-limit headers, so there is no way to see the limit coming. In our runs it was reached
  after about six requests and cleared 15 to 25 minutes later.
- `quotes/historical` works keyless, but it is not on the published list of keyless routes, so we could not tell
  whether that is a promise or an accident.
- The 12-month history limit on keyless and Basic is reported with a clear message that names the earliest allowed
  date. That one is done right.

## Run it

Needs Node 22 or newer.

```bash
npm install
cp .env.example .env        # then fill in the keys you have

npm run collect             # CoinMarketCap -> site/data/prices.json (keyless works: 12 months)
npm run ask                 # models -> data/answers/*.json
npm run build               # answers + prices -> site/data/results.json
npm run serve               # http://localhost:4173
npm test
```

Read a date from the command line:

```bash
npm run date -- "Bitcoin at 68,000, ETH 2,000, SOL 85, XRP 1.40, DOGE 0.095, LINK 8.8"
```

Keys, all optional, all read from `.env` and never written anywhere else:

| Variable | Without it |
| --- | --- |
| `CMC_API_KEY` | The collector uses the keyless public API. Both get 12 months of history unless `HISTORY_START` is set on a plan that allows more. |
| `ANTHROPIC_API_KEY` | Claude models are skipped. |
| `OPENROUTER_API_KEY` | Models from other vendors (`models.json`) are skipped. |

The site itself needs no key and no server: `site/` is static files.

## How models are asked

`scripts/ask.js` sends every model the same single message: no system prompt, no tools, default settings. The exact
prompt is the `PROMPT` constant in that file. Each model is asked three times; `scripts/build.js` takes the median
price per coin and reads the date off that. Every raw answer is kept in `data/answers/`.

Release dates and published knowledge cutoffs come from OpenRouter's public model list.

## Layout

```
site/            the static site
  lib/fit.js     the date fit (shared by site, scripts and tests)
  lib/parse.js   coin prices out of free text
  lib/cmc.js     CoinMarketCap requests and response readers
  live.js        keyless calls from the browser
  data/          coins, price table, results, receipts
scripts/         collect, ask, build, date
data/answers/    raw model answers
test/            node --test
```

## License

MIT. Price data belongs to CoinMarketCap and is used here through their API. Fonts: Geist, SIL Open Font License.
