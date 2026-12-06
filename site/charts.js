// DOM helpers, formatters and the one real chart on the page: how well every
// day in the record matches a set of prices.

const SVG = "http://www.w3.org/2000/svg";

/** Build an element. Text goes in through text nodes, never through innerHTML. */
function build(node, attrs, children) {
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value == null || value === false) continue;
    if (key === "class") node.setAttribute("class", value);
    else if (key === "style" && typeof value === "object") Object.assign(node.style, value);
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}
export const h = (tag, attrs, ...children) => build(document.createElement(tag), attrs, children);
/** Replace a node's content, skipping the nulls and falses that conditional children leave behind. */
export const fill = (node, ...children) => node.replaceChildren(...children.flat(Infinity).filter((child) => child != null && child !== false));
export const s = (tag, attrs, ...children) => build(document.createElementNS(SVG, tag), attrs, children);

const DAY_FORMAT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const MONTH_FORMAT = new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" });

export const time = (day) => Date.parse(`${day.length === 7 ? `${day}-15` : day}T00:00:00Z`);
export const fmtDay = (day) => DAY_FORMAT.format(time(day));
export const fmtPct = (ratio, digits = 1) => `${(ratio * 100).toFixed(digits)}%`;
export const fmtSigned = (ratio) => `${ratio > 0 ? "+" : ratio < 0 ? "−" : ""}${Math.abs(ratio * 100).toFixed(Math.abs(ratio) < 0.1 ? 1 : 0)}%`;
export const fmtMonths = (days) => `${(days / 30.44).toFixed(1)} mo`;
export function fmtPrice(price) {
  if (price == null) return "–";
  if (price >= 1000) return `$${price.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  if (price >= 1) return `$${price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `$${Number(price.toPrecision(3))}`;
}
export function fmtAgo(days) {
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 60) return `${days} days ago`;
  return `${(days / 30.44).toFixed(1)} months ago`;
}

/** Year and quarter boundaries between two times, for axis ticks. */
export function timeTicks(from, to) {
  const ticks = [];
  const start = new Date(from);
  const spanDays = (to - from) / 86400000;
  const step = spanDays > 900 ? 6 : spanDays > 420 ? 3 : 1; // months between ticks
  for (let d = new Date(Date.UTC(start.getUTCFullYear(), 0, 1)); d.getTime() <= to; d.setUTCMonth(d.getUTCMonth() + step)) {
    if (d.getTime() < from) continue;
    const january = d.getUTCMonth() === 0;
    ticks.push({ at: d.getTime(), major: january, label: january ? String(d.getUTCFullYear()) : MONTH_FORMAT.format(d) });
  }
  return ticks;
}

/** One shared tooltip for the whole page. */
const tip = h("div", { class: "tip", role: "status", hidden: true });
document.body.append(tip);
export function showTip(event, ...content) {
  fill(tip, content);
  tip.hidden = false;
  const box = tip.getBoundingClientRect();
  const x = Math.min(window.innerWidth - box.width - 12, Math.max(12, event.clientX + 14));
  const y = event.clientY + 18 + box.height > window.innerHeight ? event.clientY - box.height - 12 : event.clientY + 18;
  tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}
export function hideTip() {
  tip.hidden = true;
}

/**
 * Line chart: typical miss for every day on record. The valley is the answer.
 * Redraws itself when its container changes width.
 *
 * @param {HTMLElement} container
 * @param {{ days: string[], curve: ArrayLike<number>, index: number, interval: { fromIndex: number, toIndex: number } }} fit
 */
export function curveChart(container, fit) {
  const HEIGHT = 220;
  const pad = { left: 44, right: 16, top: 30, bottom: 28 };

  function draw() {
    const width = Math.max(320, container.clientWidth);
    const innerW = width - pad.left - pad.right;
    const innerH = HEIGHT - pad.top - pad.bottom;

    // Only the stretch of days that could be scored.
    const scored = [];
    for (let i = 0; i < fit.curve.length; i += 1) if (Number.isFinite(fit.curve[i])) scored.push(i);
    const first = scored[0];
    const last = scored.at(-1);
    const t0 = time(fit.days[first]);
    const t1 = time(fit.days[last]);
    const cap = 1; // a miss of 100% or more reads the same: nowhere near
    const x = (i) => pad.left + ((time(fit.days[i]) - t0) / (t1 - t0 || 1)) * innerW;
    const y = (miss) => pad.top + innerH - (Math.min(miss, cap) / cap) * innerH;

    const svg = s("svg", { width, height: HEIGHT, viewBox: `0 0 ${width} ${HEIGHT}`, role: "img" });
    svg.append(s("title", null, `Typical miss by day. Best day ${fmtDay(fit.days[fit.index])}, ${fmtPct(fit.curve[fit.index])}.`));

    for (const level of [0, 0.25, 0.5, 0.75, 1]) {
      svg.append(
        s("line", { class: level ? "grid" : "axis", x1: pad.left, x2: width - pad.right, y1: y(level), y2: y(level) }),
        s("text", { class: "tick", x: pad.left - 8, y: y(level) + 4, "text-anchor": "end" }, level === 1 ? "100%+" : fmtPct(level, 0)),
      );
    }
    for (const tick of timeTicks(t0, t1)) {
      const tx = pad.left + ((tick.at - t0) / (t1 - t0 || 1)) * innerW;
      svg.append(
        s("line", { class: "grid", x1: tx, x2: tx, y1: pad.top, y2: pad.top + innerH }),
        s("text", { class: tick.major ? "tick strong" : "tick", x: tx, y: HEIGHT - 8, "text-anchor": "middle" }, tick.label),
      );
    }

    // The interval: where the best day lands when the basket is resampled.
    const bandFrom = x(Math.max(first, fit.interval.fromIndex));
    const bandTo = x(Math.min(last, fit.interval.toIndex));
    svg.append(s("rect", { class: "band", x: bandFrom - 1, width: Math.max(2, bandTo - bandFrom + 2), y: pad.top, height: innerH }));

    const line = scored.map((i, n) => `${n ? "L" : "M"}${x(i).toFixed(1)},${y(fit.curve[i]).toFixed(1)}`).join("");
    svg.append(
      s("path", { class: "area", d: `${line}L${x(last).toFixed(1)},${y(0)}L${x(first).toFixed(1)},${y(0)}Z` }),
      s("path", { class: "line", d: line }),
    );

    // The best day, labelled directly. Flip the label where it would leave the plot.
    const bx = x(fit.index);
    const by = y(fit.curve[fit.index]);
    const flip = bx > width - 190;
    svg.append(
      s("line", { class: "pin", x1: bx, x2: bx, y1: pad.top - 10, y2: by }),
      s("circle", { class: "dot", cx: bx, cy: by, r: 5 }),
      s("text", { class: "label", x: bx + (flip ? -8 : 8), y: pad.top - 12, "text-anchor": flip ? "end" : "start" },
        `${fmtDay(fit.days[fit.index])} · ${fmtPct(fit.curve[fit.index])} miss`),
    );

    // Hover: a hairline that snaps to the nearest day.
    const cross = s("line", { class: "cross", y1: pad.top, y2: pad.top + innerH, visibility: "hidden" });
    const marker = s("circle", { class: "dot small", r: 4, visibility: "hidden" });
    const hit = s("rect", { x: pad.left, y: pad.top, width: innerW, height: innerH, fill: "transparent" });
    hit.addEventListener("pointermove", (event) => {
      const px = event.clientX - svg.getBoundingClientRect().left;
      const target = t0 + ((px - pad.left) / innerW) * (t1 - t0);
      let nearest = first;
      for (const i of scored) if (Math.abs(time(fit.days[i]) - target) < Math.abs(time(fit.days[nearest]) - target)) nearest = i;
      const cx = x(nearest);
      cross.setAttribute("x1", cx);
      cross.setAttribute("x2", cx);
      cross.setAttribute("visibility", "visible");
      marker.setAttribute("cx", cx);
      marker.setAttribute("cy", y(fit.curve[nearest]));
      marker.setAttribute("visibility", "visible");
      showTip(event, h("strong", null, `${fmtPct(fit.curve[nearest])} typical miss`), h("span", null, fmtDay(fit.days[nearest])));
    });
    hit.addEventListener("pointerleave", () => {
      cross.setAttribute("visibility", "hidden");
      marker.setAttribute("visibility", "hidden");
      hideTip();
    });
    svg.append(cross, marker, hit);
    container.replaceChildren(svg);
  }

  draw();
  container.resizeObserver?.disconnect();
  let lastWidth = container.clientWidth;
  container.resizeObserver = new ResizeObserver(() => {
    if (container.clientWidth !== lastWidth) {
      lastWidth = container.clientWidth;
      draw();
    }
  });
  container.resizeObserver.observe(container);
}
