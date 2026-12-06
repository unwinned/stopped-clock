// Pull "coin, price" pairs out of free text: a post, a chat answer, a JSON blob.

/**
 * @typedef {{ symbol: string, name: string, aliases?: string[] }} CoinName
 */

const NUMBER = /\$?\s?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:e-?\d+)?)\s?([kKmM])?/g;
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where each coin is mentioned. Longest names win, so "Bitcoin Cash" is not "Bitcoin". */
function findMentions(text, coins) {
  const names = [];
  for (const coin of coins) {
    for (const alias of new Set([coin.symbol, coin.name, ...(coin.aliases ?? [])])) {
      // Tickers are matched exactly as written: "DOT", "LINK" and "NEAR" are also words.
      const ticker = /^[A-Z0-9]+$/.test(alias);
      names.push({ symbol: coin.symbol, pattern: (ticker ? "\\$?" : "") + escape(alias), flags: ticker ? "g" : "gi" });
    }
  }
  names.sort((a, b) => b.pattern.length - a.pattern.length);

  const mentions = [];
  for (const { symbol, pattern, flags } of names) {
    const regex = new RegExp(`(?<![A-Za-z0-9])${pattern}(?![A-Za-z0-9])`, flags);
    for (const match of text.matchAll(regex)) {
      const start = match.index;
      const end = start + match[0].length;
      if (!mentions.some((m) => start < m.end && end > m.start)) mentions.push({ symbol, start, end });
    }
  }
  return mentions.sort((a, b) => a.start - b.start);
}

/** First price-looking number in `text`, or null. Skips percentages and "24h". */
function firstPrice(text) {
  for (const match of text.matchAll(NUMBER)) {
    const [raw, digits, suffix] = match;
    const after = text.slice(match.index + raw.length);
    if (/^\s?%/.test(after)) continue;
    if (/^[A-Za-z]/.test(after) && !/^(?:USD|usd)/.test(after)) continue;
    let value = Number(digits.replace(/,/g, ""));
    if (suffix === "k" || suffix === "K") value *= 1e3;
    if (suffix === "m" || suffix === "M") value *= 1e6;
    if (value > 0 && Number.isFinite(value)) return value;
  }
  return null;
}

/**
 * @param {string} text
 * @param {CoinName[]} coins
 * @returns {Record<string, number>} symbol -> price; the first priced mention of a coin wins
 */
export function parseClaims(text, coins) {
  const mentions = findMentions(text, coins);
  /** @type {Record<string, number>} */
  const claims = {};
  mentions.forEach((mention, i) => {
    if (mention.symbol in claims) return;
    // The price has to come before the next coin is named, and close by.
    const stop = Math.min(mentions[i + 1]?.start ?? text.length, mention.end + 60);
    const value = firstPrice(text.slice(mention.end, stop));
    if (value !== null) claims[mention.symbol] = value;
  });
  return claims;
}
