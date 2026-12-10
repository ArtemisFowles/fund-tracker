// Small SVG time-series chart: stacked areas and/or lines on one y-axis,
// with a crosshair tooltip. No dependencies.

const NS = "http://www.w3.org/2000/svg";

function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}

function niceStep(range, target) {
  const raw = range / Math.max(1, target);
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  for (const m of [1, 2, 2.5, 5, 10]) if (raw <= m * mag) return m * mag;
  return 10 * mag;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function fmtDate(iso, long = false) {
  const [y, m, d] = iso.split("-").map(Number);
  return long ? `${d} ${MONTHS[m - 1]} ${y}` : `${MONTHS[m - 1]} ${String(y).slice(2)}`;
}

function dateTicks(dates, width) {
  // Pick month/quarter/year boundaries so labels never crowd.
  const n = dates.length;
  const maxTicks = Math.max(2, Math.floor(width / 80));
  const spanDays = n > 1 ? (Date.parse(dates[n - 1]) - Date.parse(dates[0])) / 864e5 + 1 : 1;
  const stepMonths = [1, 2, 3, 6, 12, 24].find(s => spanDays / (s * 30.4) <= maxTicks) || 24;
  const ticks = [];
  for (let i = 0; i < n; i++) {
    const [y, m, d] = dates[i].split("-").map(Number);
    const prev = i > 0 ? dates[i - 1].split("-").map(Number) : null;
    const newMonth = !prev || prev[1] !== m;
    if (i > 0 && newMonth && (stepMonths >= 12 ? m === 1 && y % (stepMonths / 12) === 0 : (m - 1) % stepMonths === 0)) {
      ticks.push({ i, label: stepMonths >= 12 ? String(y) : fmtDate(dates[i]) });
    }
  }
  if (spanDays <= 45) {
    // short ranges: weekly ticks (the axis is daily when the range is this short)
    ticks.length = 0;
    const every = spanDays <= 20 ? 3 : 7;
    for (let i = 0; i < n; i += every) ticks.push({ i, label: fmtDate(dates[i], true).replace(/ \d{4}$/, "") });
  }
  return ticks;
}

/**
 * opts = {
 *   dates: ["YYYY-MM-DD", ...],
 *   series: [{ name, color, values, type: "area"|"line", dash }],   // areas stack in order
 *   yFormat: v => string, tipFormat: v => string,
 *   tooltipExtra: i => [{name, value, color?, dash?}],  // rows after a separator
 *   yFromZero: bool, emptyText
 * }
 */
export function renderTimeChart(container, opts) {
  container.textContent = "";
  const width = container.clientWidth || 600;
  const height = container.clientHeight || 300;
  const m = { top: 8, right: 12, bottom: 24, left: 64 };
  const w = width - m.left - m.right;
  const h = height - m.top - m.bottom;
  const svg = el("svg", { viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": opts.ariaLabel || "chart" }, container);

  const { dates, series } = opts;
  const n = dates.length;
  if (!n || !series.length) {
    el("text", { x: width / 2, y: height / 2, "text-anchor": "middle", class: "empty" }, svg).textContent =
      opts.emptyText || "Nothing selected";
    return;
  }

  // Stack the areas.
  const areas = series.filter(s => s.type === "area");
  const lines = series.filter(s => s.type !== "area");
  const stacked = [];
  const base = new Array(n).fill(0);
  for (const s of areas) {
    const lo = base.slice();
    const hi = s.values.map((v, i) => (base[i] += v || 0));
    stacked.push({ s, lo, hi: hi.slice() });
  }

  let yMin = Infinity, yMax = -Infinity;
  for (const { lo, hi } of stacked) for (let i = 0; i < n; i++) { yMin = Math.min(yMin, lo[i], hi[i]); yMax = Math.max(yMax, hi[i]); }
  for (const s of lines) for (const v of s.values) if (v != null) { yMin = Math.min(yMin, v); yMax = Math.max(yMax, v); }
  if (!isFinite(yMin)) { yMin = 0; yMax = 1; }
  if (opts.yFromZero || stacked.length) yMin = Math.min(0, yMin);
  if (yMax === yMin) yMax = yMin + 1;
  const step = niceStep(yMax - yMin, Math.max(3, Math.floor(h / 55)));
  yMin = Math.floor(yMin / step) * step;
  yMax = Math.ceil(yMax / step) * step;

  const x = i => m.left + (n === 1 ? w / 2 : (i / (n - 1)) * w);
  const y = v => m.top + h - ((v - yMin) / (yMax - yMin)) * h;

  // Grid and y axis
  const grid = el("g", { class: "grid" }, svg);
  const axis = el("g", { class: "axis" }, svg);
  for (let v = yMin; v <= yMax + step / 2; v += step) {
    el("line", { x1: m.left, x2: m.left + w, y1: y(v), y2: y(v) }, grid);
    const t = el("text", { x: m.left - 8, y: y(v) + 4, "text-anchor": "end" }, axis);
    t.textContent = opts.yFormat(v);
  }
  for (const t of dateTicks(dates, w)) {
    const tx = el("text", { x: x(t.i), y: m.top + h + 17, "text-anchor": "middle" }, axis);
    tx.textContent = t.label;
  }

  // Areas: fill, with a 2px surface line on top of each band as the gap.
  const path = (pts) => pts.map(([px, py], k) => `${k ? "L" : "M"}${px.toFixed(1)},${py.toFixed(1)}`).join("");
  for (const { s, lo, hi } of stacked) {
    const top = hi.map((v, i) => [x(i), y(v)]);
    const bottom = lo.map((v, i) => [x(i), y(v)]).reverse();
    el("path", { d: path(top) + path(bottom).replace(/^M/, "L") + "Z", fill: s.color, "fill-opacity": 0.9 }, svg);
  }
  for (const { hi } of stacked) {
    el("path", { d: path(hi.map((v, i) => [x(i), y(v)])), fill: "none", stroke: "var(--surface-1)", "stroke-width": 2 }, svg);
  }
  if (yMin < 0) el("line", { class: "baseline", x1: m.left, x2: m.left + w, y1: y(0), y2: y(0) }, svg);
  else el("line", { class: "baseline", x1: m.left, x2: m.left + w, y1: m.top + h, y2: m.top + h }, svg);

  // Lines, each with a thin surface halo so they read over the areas.
  for (const s of lines) {
    let d = "", pen = false;
    s.values.forEach((v, i) => {
      if (v == null) { pen = false; return; }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    if (stacked.length) el("path", { d, fill: "none", stroke: "var(--surface-1)", "stroke-width": 4, "stroke-linejoin": "round" }, svg);
    el("path", {
      d, fill: "none", stroke: s.color, "stroke-width": 2, "stroke-linejoin": "round",
      ...(s.dash ? { "stroke-dasharray": "5 4" } : {}),
    }, svg);
  }

  // Crosshair + tooltip
  const cross = el("line", { class: "crosshair", y1: m.top, y2: m.top + h, visibility: "hidden" }, svg);
  const dots = el("g", { visibility: "hidden" }, svg);
  const tip = document.createElement("div");
  tip.className = "tooltip hidden";
  container.appendChild(tip);
  const fmt = opts.tipFormat || opts.yFormat;

  function rowEl(parent, { name, value, color, dash }) {
    const r = document.createElement("div");
    r.className = "row";
    const k = document.createElement("span");
    k.className = "k" + (dash ? " dash" : "");
    k.style.borderTopColor = color || "transparent";
    const v = document.createElement("span");
    v.className = "v";
    v.textContent = value == null ? "–" : fmt(value);
    const nm = document.createElement("span");
    nm.className = "n";
    nm.textContent = name;
    r.append(k, v, nm);
    parent.appendChild(r);
  }

  function show(i) {
    const cx = x(i);
    cross.setAttribute("x1", cx); cross.setAttribute("x2", cx);
    cross.setAttribute("visibility", "visible");
    dots.textContent = "";
    for (const { s, hi } of stacked) el("circle", { cx, cy: y(hi[i]), r: 4, fill: s.color, stroke: "var(--surface-1)", "stroke-width": 2 }, dots);
    for (const s of lines) if (s.values[i] != null) el("circle", { cx, cy: y(s.values[i]), r: 4, fill: s.color, stroke: "var(--surface-1)", "stroke-width": 2 }, dots);
    dots.setAttribute("visibility", "visible");

    tip.textContent = "";
    const d = document.createElement("div");
    d.className = "date";
    d.textContent = fmtDate(dates[i], true);
    tip.appendChild(d);
    // Top of the stack first, matching the picture.
    for (const { s } of stacked.slice().reverse()) rowEl(tip, { name: s.name, value: s.values[i], color: s.color });
    for (const s of lines) rowEl(tip, { name: s.name, value: s.values[i], color: s.color, dash: s.dash });
    const extra = opts.tooltipExtra ? opts.tooltipExtra(i) : [];
    if (extra.length) {
      const sep = document.createElement("div"); sep.className = "sep"; tip.appendChild(sep);
      for (const r of extra) rowEl(tip, r);
    }
    tip.classList.remove("hidden");
    const tw = tip.offsetWidth;
    const left = cx + 14 + tw > width ? cx - 14 - tw : cx + 14;
    tip.style.left = `${Math.max(0, left)}px`;
    tip.style.top = `${m.top}px`;
  }
  function hide() {
    cross.setAttribute("visibility", "hidden");
    dots.setAttribute("visibility", "hidden");
    tip.classList.add("hidden");
  }
  const hit = el("rect", { x: m.left, y: m.top, width: w, height: h, fill: "transparent", tabindex: 0 }, svg);
  let focusIdx = n - 1;
  hit.addEventListener("pointermove", ev => {
    const r = svg.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * width;
    focusIdx = Math.round(((px - m.left) / w) * (n - 1));
    show(Math.min(n - 1, Math.max(0, focusIdx)));
  });
  hit.addEventListener("pointerleave", hide);
  hit.addEventListener("focus", () => show(focusIdx));
  hit.addEventListener("blur", hide);
  hit.addEventListener("keydown", ev => {
    if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") {
      focusIdx = Math.min(n - 1, Math.max(0, focusIdx + (ev.key === "ArrowLeft" ? -1 : 1) * Math.max(1, Math.round(n / 60))));
      show(focusIdx);
      ev.preventDefault();
    }
  });
}
