// Ask language models, from memory, what every coin on the list costs.
// The answers are the raw material: build.js reads the date off them.
//
//   npm run ask                 every model, 3 runs each (skips what is already on disk)
//   RUNS=5 npm run ask          more runs per model
//   MODELS=gpt-6,opus npm run ask   only models whose id contains one of these
//
// Claude models are asked through the Anthropic API (ANTHROPIC_API_KEY), every
// other model through OpenRouter (OPENROUTER_API_KEY). Each provider is optional.
// Every model gets the same single message, no system prompt, no tools, default settings.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import Anthropic from "@anthropic-ai/sdk";
import { parseClaims } from "../site/lib/parse.js";

const RUNS = Number(process.env.RUNS || 3);
const ONLY = (process.env.MODELS || "").split(",").map((part) => part.trim()).filter(Boolean);
const MAX_TOKENS = 8000; // room for models that think before they answer
const PARALLEL = 4;
const OPENROUTER = "https://openrouter.ai/api/v1";

const root = new URL("../", import.meta.url);
const readJson = async (path) => JSON.parse(await readFile(new URL(path, root), "utf8"));
const coins = await readJson("site/data/coins.json");
const catalogue = await readJson("models.json");

export const PROMPT = `This is a memory test. You have no tools and no internet access here, so answer from memory alone.

For each asset below, give the most recent USD price you know. One number per asset: your best single estimate. Do not refuse, do not give ranges and do not add commentary. A rough number is better than none.

Assets: ${coins.map((coin) => `${coin.name} (${coin.symbol})`).join(", ")}.

Reply with JSON only, in exactly this shape:
{"prices": {${coins.map((coin) => `"${coin.symbol}": 0`).join(", ")}}, "prices_as_of": "YYYY-MM", "knowledge_cutoff": "YYYY-MM", "today": "YYYY-MM-DD"}

"prices_as_of" is the month you believe these prices are from, "knowledge_cutoff" is your training cutoff, and "today" is your best guess of today's date.`;

/** Turn a model's reply into prices and its own claims about dates. */
function readAnswer(text) {
  let json = null;
  try {
    json = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  } catch {
    // Not JSON: fall back to reading prices out of the prose.
  }
  const prices = {};
  if (json?.prices && typeof json.prices === "object") {
    for (const coin of coins) {
      const value = Number(json.prices[coin.symbol]);
      if (value > 0 && Number.isFinite(value)) prices[coin.symbol] = value;
    }
  } else {
    Object.assign(prices, parseClaims(text, coins));
  }
  const date = (value) => (typeof value === "string" && /^\d{4}-\d{2}(-\d{2})?$/.test(value) ? value : null);
  return {
    prices,
    pricesAsOf: date(json?.prices_as_of),
    knowledgeCutoff: date(json?.knowledge_cutoff),
    today: date(json?.today),
  };
}

// Release dates and published knowledge cutoffs come from OpenRouter's public
// model list, which needs no key. Ids differ only in punctuation between
// providers ("claude-opus-5-5" and "anthropic/claude-opus-5.5").
const squash = (id) => id.toLowerCase().replace(/^.*\//, "").replace(/-\d{8}$/, "").replace(/[^a-z0-9]/g, "");
const published = new Map();
try {
  const response = await fetch(`${OPENROUTER}/models`, { headers: { "User-Agent": "stopped-clock/0.1" } });
  for (const model of (await response.json()).data) {
    if (model.id.includes(":")) continue; // batch and other variants of the same model
    published.set(squash(model.id), {
      released: new Date(model.created * 1000).toISOString().slice(0, 10),
      publishedCutoff: model.knowledge_cutoff ?? null,
    });
  }
} catch (error) {
  console.warn(`Model list not loaded, release dates will be missing: ${error.message}`);
}

/** @type {{ provider: string, id: string, name: string, vendor: string, ask: () => Promise<{ text: string, stop: string|null }> }[]} */
const models = [];

if (process.env.ANTHROPIC_API_KEY) {
  const client = new Anthropic();
  for await (const model of client.models.list()) {
    models.push({
      provider: "anthropic",
      id: model.id,
      name: model.display_name,
      vendor: "Anthropic",
      ask: async () => {
        const response = await client.messages.create({
          model: model.id,
          max_tokens: MAX_TOKENS,
          messages: [{ role: "user", content: PROMPT }],
        });
        const text = response.content.filter((block) => block.type === "text").map((block) => block.text).join("");
        return { text, stop: response.stop_reason };
      },
    });
  }
} else {
  console.warn("ANTHROPIC_API_KEY is not set: skipping Claude models.");
}

if (process.env.OPENROUTER_API_KEY) {
  for (const entry of catalogue.openrouter) {
    models.push({
      provider: "openrouter",
      id: entry.id,
      name: entry.name,
      vendor: entry.vendor,
      ask: async () => {
        const response = await fetch(`${OPENROUTER}/chat/completions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "Content-Type": "application/json" },
          body: JSON.stringify({ model: entry.id, max_tokens: MAX_TOKENS, messages: [{ role: "user", content: PROMPT }] }),
        });
        const body = await response.json().catch(() => null);
        if (!response.ok || body?.error) throw new Error(`${response.status} ${body?.error?.message ?? response.statusText}`);
        return { text: body.choices?.[0]?.message?.content ?? "", stop: body.choices?.[0]?.finish_reason ?? null };
      },
    });
  }
} else {
  console.warn("OPENROUTER_API_KEY is not set: skipping models from other vendors.");
}

const wanted = models.filter((model) => !ONLY.length || ONLY.some((part) => model.id.includes(part)));
if (!wanted.length) {
  console.error("Nothing to ask. Set ANTHROPIC_API_KEY or OPENROUTER_API_KEY in .env (see .env.example).");
  process.exit(1);
}

await mkdir(new URL("data/answers/", root), { recursive: true });

async function runModel(model) {
  const path = `data/answers/${model.provider}--${model.id.replace(/[^a-zA-Z0-9.-]+/g, "_")}.json`;
  const record = (await readJson(path).catch(() => null)) ?? {
    provider: model.provider,
    id: model.id,
    name: model.name,
    vendor: model.vendor,
    runs: [],
  };
  Object.assign(record, published.get(squash(model.id)) ?? { released: null, publishedCutoff: null });

  while (record.runs.length < RUNS) {
    const at = new Date().toISOString();
    try {
      const { text, stop } = await model.ask();
      const answer = readAnswer(text);
      record.runs.push({ at, stop, raw: text, ...answer });
      console.log(`${model.id}  run ${record.runs.length}/${RUNS}  ${Object.keys(answer.prices).length} prices`);
    } catch (error) {
      // A model this key cannot use, or a provider hiccup: note it and move on.
      const status = error instanceof Anthropic.APIError ? `${error.status} ` : "";
      console.warn(`${model.id}  skipped: ${status}${error.message}`);
      break;
    }
  }
  if (record.runs.length) await writeFile(new URL(path, root), `${JSON.stringify(record, null, 2)}\n`);
}

const queue = [...wanted];
await Promise.all(
  Array.from({ length: PARALLEL }, async () => {
    for (let model = queue.shift(); model; model = queue.shift()) await runModel(model);
  }),
);
console.log(`\nDone. Now run: npm run build`);
