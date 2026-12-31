import { renderTimeChart, fmtDate } from "./charts.js";
import { api } from "./api.js";
import { computeCgt, taxYearLabel, isTaxable } from "./cgt.js";

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------
const GBP0 = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 0 });
const GBP2 = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const GBP4 = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", minimumFractionDigits: 4, maximumFractionDigits: 4 });
const pct = new Intl.NumberFormat("en-GB", { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: "exceptZero" });
const share = new Intl.NumberFormat("en-GB", { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 });
const units = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 4 });

// Subtle mode shows every amount of money divided by 100, for when other
// people can see the screen. Percentages, units and dates are unchanged, and
// nothing stored is altered: only what is displayed.
const money = v => (state.subtle ? v / 100 : v);
const gbp0 = { format: v => GBP0.format(money(v)) };
const gbp2 = { format: v => GBP2.format(money(v)) };
const gbp4 = { format: v => GBP4.format(money(v)) };
function gbpCompact(raw) {
  const v = money(raw);
  const a = Math.abs(v);
  if (a >= 1e6) return `£${+(v / 1e6).toFixed(2)}m`;
  if (a >= 1e4) return `£${Math.round(v / 1e3)}k`;
  if (a >= 1e3) return `£${+(v / 1e3).toFixed(1)}k`;
  return `£${Math.round(v)}`;
}
const signed = v => (v > 0 ? "+" : v < 0 ? "−" : "") + gbp0.format(Math.abs(v));

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const STORE_KEY = "fund-tracker-view-v1";
let saved = {};
try { saved = JSON.parse(localStorage.getItem(STORE_KEY) || "{}") || {}; } catch { /* storage blocked or corrupt: use defaults */ }
const state = {
  range: saved.range || "ALL",
  groupBy: saved.groupBy || "none",
  pieBy: saved.pieBy || "fund",
  pieBy2: saved.pieBy2 || "owner",
  subtle: !!saved.subtle,
  // Store what is *unticked*, so new accounts and funds appear ticked.
  excluded: Object.fromEntries(["owner", "account_type", "provider", "account", "fund"]
    .map(k => [k, new Set(saved.excluded?.[k] || [])])),
};
function persist() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      range: state.range, groupBy: state.groupBy, pieBy: state.pieBy, pieBy2: state.pieBy2, subtle: state.subtle,
      excluded: Object.fromEntries(Object.entries(state.excluded).map(([k, s]) => [k, [...s]])),
    }));
  } catch { /* not remembered this time */ }
}

const RANGES = [["1M", 1], ["3M", 3], ["6M", 6], ["YTD", 0], ["1Y", 12], ["3Y", 36], ["5Y", 60], ["ALL", null]];
const CASH = "__cash__";
const NONE = "__none__";
const KIND_LABEL = { invest: "Invested", savings: "Savings" };
const SLOTS = 8;

let data = null;
let accounts = new Map();
let transactions = null;
let funds = new Map();

// ---------------------------------------------------------------------------
// Dimensions
// ---------------------------------------------------------------------------
function fundLabel(isin) {
  const f = funds.get(isin);
  return f ? (f.label || f.name || isin) : isin;
}
function keyOf(h, dim) {
  const a = accounts.get(h.account_id);
  switch (dim) {
    case "owner": return a.owner;
    case "account_type": return a.account_type;
    case "provider": return a.provider || NONE;
    case "account": return String(a.id);
    case "fund": return h.isin || CASH;
    case "kind": return a.kind;
    default: return "total";
  }
}
function labelOf(dim, key) {
  if (key === NONE) return "(no bank or platform)";
  if (dim === "account") { const a = accounts.get(Number(key)); return a ? a.name : key; }
  if (dim === "fund") return key === CASH ? "Cash savings" : fundLabel(key);
  if (dim === "kind") return KIND_LABEL[key];
  if (dim === "total") return "Total value";
  return key;
}
function subLabel(dim, key) {
  if (dim === "account") { const a = accounts.get(Number(key)); return a ? `${a.owner} · ${a.account_type}` : ""; }
  if (dim === "fund" && key !== CASH) return key;
  return "";
}

// All keys for a dimension, in a fixed order, so colours follow the entity.
function dimKeys(dim) {
  const keys = new Set();
  if (dim === "fund") {
    for (const f of data.funds) keys.add(f.isin);
    if (data.holdings.some(h => !h.isin)) keys.add(CASH);
  } else if (dim === "kind") {
    return ["invest", "savings"].filter(k => data.accounts.some(a => a.kind === k));
  } else if (dim === "total") {
    return ["total"];
  } else {
    for (const a of data.accounts) keys.add(keyOf({ account_id: a.id, isin: null }, dim));
  }
  return [...keys].sort((x, y) => labelOf(dim, x).localeCompare(labelOf(dim, y)));
}

function colourFor(dim, key) {
  const keys = dimKeys(dim);
  const i = keys.indexOf(key);
  if (keys.length > SLOTS && i >= SLOTS - 1) return { key: "__other__", color: "var(--series-other)", name: "Other" };
  return { key, color: `var(--series-${(i % SLOTS) + 1})`, name: labelOf(dim, key) };
}

function selected(h) {
  const a = accounts.get(h.account_id);
  if (!a) return false;
  for (const dim of ["owner", "account_type", "provider", "account", "fund"]) {
    if (state.excluded[dim].has(keyOf(h, dim))) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Filters UI
// ---------------------------------------------------------------------------
const DIMS = [["owner", "Owner"], ["account_type", "Account type"], ["provider", "Bank or platform"], ["account", "Account"], ["fund", "Fund"]];

function buildFilters() {
  const range = document.getElementById("range");
  range.textContent = "";
  for (const [key] of RANGES) {
    const b = document.createElement("button");
    b.textContent = key === "ALL" ? "All" : key;
    b.setAttribute("aria-pressed", String(state.range === key));
    b.onclick = () => { state.range = key; persist(); buildFilters(); render(); };
    range.appendChild(b);
  }

  const wrap = document.getElementById("dim-filters");
  const openDim = wrap.querySelector("details[open]")?.dataset.dim;
  wrap.textContent = "";
  for (const [dim, title] of DIMS) {
    const keys = dimKeys(dim);
    if (!keys.length) continue;
    const det = document.createElement("details");
    det.className = "dropdown";
    det.dataset.dim = dim;
    if (dim === openDim) det.open = true;
    const sum = document.createElement("summary");
    const excludedCount = keys.filter(k => state.excluded[dim].has(k)).length;
    sum.append(title + " ");
    const c = document.createElement("span");
    c.className = "count";
    c.textContent = excludedCount ? `${keys.length - excludedCount} of ${keys.length}` : "all";
    sum.appendChild(c);
    det.appendChild(sum);

    const panel = document.createElement("div");
    panel.className = "panel";
    const actions = document.createElement("div");
    actions.className = "actions";
    for (const [txt, fn] of [["Select all", () => keys.forEach(k => state.excluded[dim].delete(k))],
                             ["Clear", () => keys.forEach(k => state.excluded[dim].add(k))]]) {
      const b = document.createElement("button");
      b.className = "btn small"; b.type = "button"; b.textContent = txt;
      b.onclick = () => { fn(); persist(); buildFilters(); render(); };
      actions.appendChild(b);
    }
    panel.appendChild(actions);
    for (const k of keys) {
      const lab = document.createElement("label");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = !state.excluded[dim].has(k);
      cb.onchange = () => {
        cb.checked ? state.excluded[dim].delete(k) : state.excluded[dim].add(k);
        persist(); buildFilters(); render();
      };
      const name = document.createElement("span");
      name.textContent = labelOf(dim, k);
      lab.append(cb, name);
      const sub = subLabel(dim, k);
      if (sub) { const s = document.createElement("span"); s.className = "sub"; s.textContent = sub; lab.appendChild(s); }
      panel.appendChild(lab);
    }
    det.appendChild(panel);
    det.addEventListener("toggle", () => {
      if (!det.open) return;
      wrap.querySelectorAll("details[open]").forEach(o => o !== det && (o.open = false));
      // Keep the list on screen when the button is near the right edge.
      panel.style.left = ""; panel.style.right = "";
      if (panel.getBoundingClientRect().right > document.documentElement.clientWidth - 8 && getComputedStyle(panel).position === "absolute") {
        panel.style.left = "auto"; panel.style.right = "0";
      }
    });
    wrap.appendChild(det);
  }

  for (const [id, key] of [["pie-by", "pieBy"], ["pie-by-2", "pieBy2"]]) {
    const pb = document.getElementById(id);
    pb.value = state[key];
    pb.onchange = () => { state[key] = pb.value; persist(); render(); };
  }

  const gb = document.getElementById("group-by");
  gb.value = state.groupBy;
  gb.onchange = () => { state.groupBy = gb.value; persist(); render(); };
}
document.addEventListener("click", ev => {
  for (const d of document.querySelectorAll(".dropdown[open]")) if (!d.contains(ev.target)) d.open = false;
});

// ---------------------------------------------------------------------------
// Calculations
// ---------------------------------------------------------------------------
function rangeStart(sel) {
  const dates = data.dates;
  const n = dates.length;
  if (state.range === "ALL") {
    for (let i = 0; i < n; i++) if (sel.some(h => h.value[i] || h.paid[i])) return i;
    return n - 1;
  }
  const end = new Date(dates[n - 1] + "T00:00:00Z");
  let start;
  if (state.range === "YTD") start = new Date(Date.UTC(end.getUTCFullYear(), 0, 1));
  else {
    const months = RANGES.find(r => r[0] === state.range)[1];
    start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - months, end.getUTCDate()));
  }
  const iso = start.toISOString().slice(0, 10);
  const i = dates.findIndex(d => d >= iso);
  return i < 0 ? 0 : i;
}

function sampleIdx(start, end, max = 500) {
  const step = Math.max(1, Math.ceil((end - start + 1) / max));
  const idx = [];
  for (let i = start; i <= end; i += step) idx.push(i);
  if (idx[idx.length - 1] !== end) idx.push(end);
  return idx;
}

function sum(sel, field, n) {
  const out = new Array(n).fill(0);
  for (const h of sel) for (let i = 0; i < n; i++) out[i] += h[field][i];
  return out;
}

// Time-weighted growth index: strips out money paid in and taken out, so it
// can sit beside a fund's own price.
function growthIndex(value, paid, start, end) {
  const out = [];
  let idx = 100;
  for (let i = start; i <= end; i++) {
    if (i > start && value[i - 1] > 0.005) {
      const flow = paid[i] - paid[i - 1];
      idx *= (value[i] - flow) / value[i - 1];
    }
    out.push(value[i] > 0.005 || i === start ? idx : null);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function setText(id, text, cls) {
  const e = document.getElementById(id);
  e.textContent = text;
  e.classList.remove("good", "bad");
  if (cls) e.classList.add(cls);
}
const tone = v => (v > 0.005 ? "good" : v < -0.005 ? "bad" : null);

function legend(id, items) {
  const box = document.getElementById(id);
  box.textContent = "";
  for (const it of items) {
    const s = document.createElement("span");
    const k = document.createElement("i");
    k.className = it.line ? "ln" + (it.dash ? " dash" : "") : "sw";
    if (it.line) k.style.borderTopColor = it.color; else k.style.background = it.color;
    s.append(k, it.name);
    box.appendChild(s);
  }
}

function render() {
  const n = data.dates.length;
  const sel = data.holdings.filter(selected);
  const end = n - 1;
  const start = rangeStart(sel);
  const idx = sampleIdx(start, end);
  const dates = idx.map(i => data.dates[i]);
  const value = sum(sel, "value", n);
  const paid = sum(sel, "paid", n);

  // ---- tiles
  const v = value[end], p = paid[end], g = v - p;
  setText("t-value", gbp0.format(v));
  setText("t-value-sub", `${sel.length} holding${sel.length === 1 ? "" : "s"} selected`);
  setText("t-paid", gbp0.format(p));
  setText("t-gain", signed(g), tone(g));
  setText("t-gain-sub", p > 0 ? `${pct.format(g / p)} of money paid in` : "");
  const periodGain = (value[end] - value[start]) - (paid[end] - paid[start]);
  setText("t-period-label", state.range === "ALL" ? "Gain since the start" : `Gain since ${fmtDate(data.dates[start], true)}`);
  setText("t-period", signed(periodGain), tone(periodGain));
  const tw = growthIndex(value, paid, start, end).filter(x => x != null);
  setText("t-period-sub", tw.length > 1 ? `${pct.format(tw[tw.length - 1] / 100 - 1)} growth, ignoring money in and out` : "");

  const inv = sel.filter(h => h.isin).reduce((s, h) => s + h.value[end], 0);
  const sav = sel.filter(h => !h.isin).reduce((s, h) => s + h.value[end], 0);
  const split = document.getElementById("t-split");
  split.textContent = "";
  const tot = inv + sav;
  for (const [amt, col] of [[inv, "var(--series-1)"], [sav, "var(--series-2)"]]) {
    if (amt <= 0) continue;
    const s = document.createElement("span");
    s.style.width = `${(amt / tot) * 100}%`;
    s.style.background = col;
    split.appendChild(s);
  }
  const ss = document.getElementById("t-split-sub");
  ss.textContent = "";
  for (const [name, amt, col] of [["Invested", inv, "var(--series-1)"], ["Savings", sav, "var(--series-2)"]]) {
    const k = document.createElement("span"); k.className = "key";
    const i = document.createElement("i"); i.style.background = col;
    k.append(i, `${name} ${gbp0.format(amt)}${tot ? ` (${Math.round((amt / tot) * 100)}%)` : ""}`);
    ss.appendChild(k);
  }

  // ---- value chart
  const dim = state.groupBy === "none" ? "total" : state.groupBy;
  const groups = new Map();
  for (const h of sel) {
    const c = colourFor(dim, keyOf(h, dim));
    if (!groups.has(c.key)) groups.set(c.key, { ...c, values: new Array(n).fill(0), order: dimKeys(dim).indexOf(c.key) });
    const gv = groups.get(c.key).values;
    for (let i = 0; i < n; i++) gv[i] += h.value[i];
  }
  const ordered = [...groups.values()].sort((a, b) => (a.key === "__other__") - (b.key === "__other__") || a.order - b.order);
  const series = ordered.map(gr => ({ name: gr.name, color: gr.color, type: "area", values: idx.map(i => gr.values[i]) }));
  series.push({ name: "Paid in (net)", color: "var(--text-primary)", type: "line", dash: true, values: idx.map(i => paid[i]) });

  document.getElementById("value-title").textContent =
    dim === "total" ? "Value over time" : `Value over time, by ${document.getElementById("group-by").selectedOptions[0].textContent.toLowerCase()}`;
  document.getElementById("value-caption").textContent =
    `In pounds, ${fmtDate(dates[0], true)} to ${fmtDate(dates[dates.length - 1], true)}. ` +
    "The dashed line is money paid in, so the gap above it is gain. Fund prices carry forward over weekends and holidays.";
  legend("value-legend", [
    ...(dim === "total" ? [] : ordered.map(gr => ({ name: gr.name, color: gr.color }))),
    ...(dim === "total" ? [{ name: "Value", color: ordered[0]?.color || "var(--series-1)" }] : []),
    { name: "Paid in (net)", color: "var(--text-primary)", line: true, dash: true },
  ]);
  renderTimeChart(document.getElementById("value-chart"), {
    dates, series: sel.length ? series : [],
    yFormat: gbpCompact, tipFormat: v => gbp0.format(v),
    ariaLabel: "Value in pounds over time",
    emptyText: "Nothing selected. Tick some accounts or funds above.",
    tooltipExtra: k => {
      const i = idx[k];
      return [
        { name: "Total value", value: value[i] },
        { name: "Gain", value: value[i] - paid[i] },
      ];
    },
  });

  // ---- comparison chart
  const compare = [];
  const growth = growthIndex(value, paid, start, end);
  if (sel.length) compare.push({ name: "Your selection", color: "var(--text-primary)", type: "line", values: idx.map(i => growth[i - start]) });
  const shownFunds = dimKeys("fund").filter(k => k !== CASH && !state.excluded.fund.has(k));
  for (const isin of shownFunds.slice(0, SLOTS)) {
    const f = funds.get(isin);
    const c = colourFor("fund", isin);
    let basePrice = null;
    const vals = idx.map(i => {
      const p = f.prices[i];
      if (p == null) return null;
      if (basePrice == null) basePrice = p;
      return (p / basePrice) * 100;
    });
    compare.push({ name: c.name, color: c.color, type: "line", values: vals });
  }
  document.getElementById("compare-caption").textContent =
    `Each line starts at 100 on ${fmtDate(dates[0], true)}. Fund lines are the plain unit price. ` +
    "“Your selection” is time-weighted: it ignores money paid in or taken out, so it shows how the holdings grew." +
    (shownFunds.length > SLOTS ? ` Showing the first ${SLOTS} ticked funds.` : "");
  legend("compare-legend", compare.map(s => ({ name: s.name, color: s.color, line: true })));
  renderTimeChart(document.getElementById("compare-chart"), {
    dates, series: compare,
    yFormat: v => v.toFixed(0), tipFormat: v => v.toFixed(1),
    ariaLabel: "Growth compared with fund prices, starting at 100",
    emptyText: "Tick a fund to compare.",
  });

  renderPie(sel, end, state.pieBy, "");
  renderPie(sel, end, state.pieBy2, "-2");
  renderTable(sel, end);
  renderCgt();
}

// ---------------------------------------------------------------------------
// Share of holdings (donut)
// ---------------------------------------------------------------------------
const PIE_TITLES = {
  fund: "fund", account_type: "account type", owner: "owner", account: "account",
  provider: "bank or platform", kind: "invested and savings",
};
// Two donuts side by side, each with its own "Show by" (ids end in suffix).
function renderPie(sel, end, dim, suffix) {
  const groups = new Map();
  for (const h of sel) {
    const v = h.value[end];
    if (!(v > 0.005)) continue;
    const c = colourFor(dim, keyOf(h, dim));
    if (!groups.has(c.key)) groups.set(c.key, { ...c, value: 0 });
    groups.get(c.key).value += v;
  }
  const slices = [...groups.values()].sort((a, b) => (a.key === "__other__") - (b.key === "__other__") || b.value - a.value);
  const total = slices.reduce((t, s) => t + s.value, 0);

  // Anything with no slice gets a line saying why, so a missing owner or
  // account isn't a mystery. (Not for funds: the price list can hold funds
  // nobody has bought.)
  const missing = [];
  if (dim !== "fund" && dimKeys(dim).length <= SLOTS) {
    for (const k of dimKeys(dim)) {
      if (groups.has(k)) continue;
      const all = data.holdings.filter(h => keyOf(h, dim) === k);
      const ticked = all.filter(selected);
      let why;
      if (!all.length) why = "no entries yet";
      else if (!ticked.length) why = "hidden by the filters above";
      else {
        const warn = ticked.find(h => h.warning && !(h.value[end] > 0.005));
        why = warn ? `${fundLabel(warn.isin)}: ${warn.warning}` : "worth £0 on this date";
      }
      missing.push({ name: labelOf(dim, k), why });
    }
  }

  document.getElementById("pie-title" + suffix).textContent = `Share of holdings by ${PIE_TITLES[dim]}`;
  document.getElementById("pie-caption" + suffix).textContent =
    `Value on ${fmtDate(data.dates[end], true)} of the holdings ticked in the filters above.` +
    (dim === "fund" ? " Cash savings show as one slice." : "");
  const box = document.getElementById("pie" + suffix);
  const table = document.getElementById("pie-table" + suffix);
  box.textContent = ""; table.textContent = "";
  const NS = "http://www.w3.org/2000/svg";
  const mk = (tag, attrs, parent) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); parent?.appendChild(e); return e; };
  const svg = mk("svg", { viewBox: "0 0 200 200", role: "img", "aria-label": `Share of holdings by ${PIE_TITLES[dim]}` }, box);
  if (!total) {
    const t = mk("text", { x: 100, y: 104, "text-anchor": "middle", class: "centre-label" }, svg);
    t.textContent = "Nothing selected";
    return;
  }

  // Donut slices with a 2px gap (a surface-coloured edge) between them.
  const R = 96, r = 60, cx = 100, cy = 100;
  const pt = (rad, a) => [cx + rad * Math.sin(a), cy - rad * Math.cos(a)];
  let a0 = 0;
  const rows = new Map();
  const tip = document.createElement("div");
  tip.className = "tooltip hidden";
  box.appendChild(tip);
  for (const s of slices) {
    const frac = s.value / total;
    const a1 = a0 + frac * 2 * Math.PI;
    const mid = (a0 + a1) / 2;
    let path;
    if (slices.length === 1) {
      path = mk("path", { d: `M${cx},${cy - R}A${R},${R} 0 1 1 ${cx - 0.01},${cy - R}Z M${cx},${cy - r}A${r},${r} 0 1 0 ${cx + 0.01},${cy - r}Z`, "fill-rule": "evenodd", fill: s.color }, svg);
    } else {
      const large = a1 - a0 > Math.PI ? 1 : 0;
      const [x0, y0] = pt(R, a0), [x1, y1] = pt(R, a1), [x2, y2] = pt(r, a1), [x3, y3] = pt(r, a0);
      path = mk("path", {
        d: `M${x0},${y0}A${R},${R} 0 ${large} 1 ${x1},${y1}L${x2},${y2}A${r},${r} 0 ${large} 0 ${x3},${y3}Z`,
        fill: s.color, stroke: "var(--surface-1)", "stroke-width": frac < 0.03 ? 0.75 : 2, "stroke-linejoin": "round",
      }, svg);
    }
    path.setAttribute("tabindex", "0");
    const show = ev => {
      box.classList.add("hovering");
      path.classList.add("on"); rows.get(s.key)?.classList.add("on");
      tip.textContent = "";
      const v = document.createElement("strong"); v.textContent = gbp0.format(s.value);
      const n = document.createElement("div"); n.className = "muted"; n.textContent = `${s.name} · ${share.format(frac)}`;
      tip.append(v, n);
      tip.classList.remove("hidden");
      const rect = box.getBoundingClientRect();
      const [mx, my] = ev && ev.clientX != null ? [ev.clientX - rect.left, ev.clientY - rect.top] : pt(R * 0.8, mid).map(c => c * rect.width / 200);
      tip.style.left = `${Math.min(rect.width - 10, mx + 12)}px`;
      tip.style.top = `${my + 12}px`;
    };
    const hide = () => { box.classList.remove("hovering"); path.classList.remove("on"); rows.get(s.key)?.classList.remove("on"); tip.classList.add("hidden"); };
    path.addEventListener("pointermove", show);
    path.addEventListener("pointerleave", hide);
    path.addEventListener("focus", () => show(null));
    path.addEventListener("blur", hide);
    s.path = path;
    a0 = a1;
  }
  const t1 = mk("text", { x: cx, y: cy + 2, "text-anchor": "middle", class: "centre-value" }, svg);
  t1.textContent = gbp0.format(total);
  const t2 = mk("text", { x: cx, y: cy + 20, "text-anchor": "middle", class: "centre-label" }, svg);
  t2.textContent = "total";

  // Legend doubles as the table view: name, value and share for every slice.
  const head = table.createTHead().insertRow();
  for (const [h, cls] of [["", ""], [PIE_TITLES[dim].replace(/^./, c => c.toUpperCase()), ""], ["Value", "num"], ["Share", "num"]]) {
    const th = document.createElement("th"); th.textContent = h; if (cls) th.className = cls; head.appendChild(th);
  }
  const body = table.createTBody();
  for (const s of slices) {
    const tr = body.insertRow();
    const sw = document.createElement("span"); sw.className = "sw"; sw.style.background = s.color;
    tr.insertCell().appendChild(sw);
    tr.insertCell().textContent = s.name;
    const v = tr.insertCell(); v.className = "num"; v.textContent = gbp0.format(s.value);
    const p = tr.insertCell(); p.className = "num"; p.textContent = share.format(s.value / total);
    tr.addEventListener("pointerenter", () => { box.classList.add("hovering"); s.path.classList.add("on"); tr.classList.add("on"); });
    tr.addEventListener("pointerleave", () => { box.classList.remove("hovering"); s.path.classList.remove("on"); tr.classList.remove("on"); });
    rows.set(s.key, tr);
  }
  for (const m of missing) {
    const tr = body.insertRow();
    tr.className = "muted";
    tr.insertCell();
    tr.insertCell().textContent = m.name;
    const c = tr.insertCell(); c.colSpan = 2; c.className = "num"; c.textContent = m.why;
  }
}

function renderTable(sel, end) {
  const t = document.getElementById("holdings-table");
  t.textContent = "";
  const thead = t.createTHead().insertRow();
  for (const [h, num] of [["Account", 0], ["Owner", 0], ["Type", 0], ["Units", 1], ["Price", 1], ["Value", 1], ["Paid in", 1], ["Gain", 1], ["Gain %", 1]]) {
    const th = document.createElement("th");
    th.textContent = h;
    if (num) th.className = "num";
    thead.appendChild(th);
  }
  const body = t.createTBody();
  const byAccount = new Map();
  for (const h of sel) {
    if (!byAccount.has(h.account_id)) byAccount.set(h.account_id, []);
    byAccount.get(h.account_id).push(h);
  }
  const cell = (row, text, cls) => { const c = row.insertCell(); c.textContent = text; if (cls) c.className = cls; return c; };
  const ids = [...byAccount.keys()].sort((x, y) => {
    const a = accounts.get(x), b = accounts.get(y);
    return a.owner.localeCompare(b.owner) || a.account_type.localeCompare(b.account_type) || a.name.localeCompare(b.name);
  });
  let totV = 0, totP = 0;
  for (const id of ids) {
    const a = accounts.get(id);
    const hs = byAccount.get(id);
    const v = hs.reduce((s, h) => s + h.value[end], 0);
    const p = hs.reduce((s, h) => s + h.paid[end], 0);
    totV += v; totP += p;
    const r = body.insertRow();
    r.className = "group";
    cell(r, a.name + (a.provider ? ` (${a.provider})` : ""));
    cell(r, a.owner); cell(r, a.account_type);
    cell(r, "", "num"); cell(r, a.kind === "savings" && a.interest_rate != null ? `${a.interest_rate}%` : "", "num");
    cell(r, gbp2.format(v), "num"); cell(r, gbp2.format(p), "num");
    cell(r, signed(v - p), "num " + (tone(v - p) || ""));
    cell(r, p > 0 ? pct.format((v - p) / p) : "", "num");
    if (a.kind === "invest") {
      for (const h of hs.sort((x, y) => fundLabel(x.isin).localeCompare(fundLabel(y.isin)))) {
        const f = funds.get(h.isin);
        const fr = body.insertRow();
        const nameCell = cell(fr, fundLabel(h.isin));
        nameCell.style.paddingLeft = "22px";
        if (h.warning) { const w = document.createElement("span"); w.className = "muted"; w.textContent = ` ⚠ ${h.warning}`; nameCell.appendChild(w); }
        cell(fr, ""); cell(fr, h.isin, "muted");
        cell(fr, units.format(h.units_now), "num");
        cell(fr, f?.prices[end] != null ? gbp4.format(f.prices[end]) : "–", "num");
        cell(fr, gbp2.format(h.value[end]), "num"); cell(fr, gbp2.format(h.paid[end]), "num");
        const hg = h.value[end] - h.paid[end];
        cell(fr, signed(hg), "num " + (tone(hg) || ""));
        cell(fr, h.paid[end] > 0 ? pct.format(hg / h.paid[end]) : "", "num");
      }
    }
  }
  const foot = t.createTFoot().insertRow();
  cell(foot, "Total"); cell(foot, ""); cell(foot, ""); cell(foot, ""); cell(foot, "");
  cell(foot, gbp2.format(totV), "num"); cell(foot, gbp2.format(totP), "num");
  cell(foot, signed(totV - totP), "num " + (tone(totV - totP) || ""));
  cell(foot, totP > 0 ? pct.format((totV - totP) / totP) : "", "num");
  document.getElementById("table-caption").textContent =
    `Values on ${fmtDate(data.dates[end], true)}, using each fund's latest price. Savings show the latest balance carried forward.`;
}

// ---------------------------------------------------------------------------
// Capital gains tax estimate (accounts outside ISAs and pensions)
// ---------------------------------------------------------------------------
// Incomes are personal, so they're kept in this browser only, apart from the
// view settings, and never sent anywhere.
const CGT_KEY = "fund-tracker-cgt-v1";
let cgtSaved = {};
try { cgtSaved = JSON.parse(localStorage.getItem(CGT_KEY) || "{}") || {}; } catch { /* defaults */ }
const incomes = cgtSaved.incomes || {};
function saveIncomes() { try { localStorage.setItem(CGT_KEY, JSON.stringify({ incomes })); } catch { /* not remembered */ } }

function priceOn(isin, date) {
  const f = funds.get(isin);
  if (!f) return null;
  let lo = 0, hi = data.dates.length - 1, at = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (data.dates[m] <= date) { at = m; lo = m + 1; } else hi = m - 1; }
  return at < 0 ? null : f.prices[at] ?? null;
}
const priceNow = isin => { const f = funds.get(isin); return f?.latest_price ?? f?.prices[f.prices.length - 1] ?? null; };

function renderCgt() {
  const card = document.getElementById("cgt-card");
  const taxable = data.accounts.filter(isTaxable);
  if (!taxable.length || !transactions) { card.classList.add("hidden"); return; }
  card.classList.remove("hidden");
  const res = computeCgt({ accounts: data.accounts, transactions, priceOn, priceNow, incomes, today: data.today });
  const people = res.people.filter(p => !state.excluded.owner.has(p.owner));
  const owners = [...new Set(taxable.map(a => a.owner))].filter(o => !state.excluded.owner.has(o)).sort();

  document.getElementById("cgt-caption").textContent =
    `Tax year ${taxYearLabel(res.taxYear)} (to 5 April ${res.taxYear + 1}). Accounts included: ` +
    taxable.filter(a => !state.excluded.owner.has(a.owner)).map(a => `${a.name} (${a.owner})`).join(", ") +
    ". Follows the Owner filter only, as tax is worked out per person across all their taxable accounts.";

  // Income boxes (hidden in Subtle mode, since a salary is the most personal figure here).
  const inc = document.getElementById("cgt-incomes");
  inc.textContent = "";
  inc.classList.toggle("hidden", state.subtle);
  for (const o of owners) {
    const l = document.createElement("label");
    const input = document.createElement("input");
    input.type = "number"; input.min = "0"; input.step = "100"; input.inputMode = "numeric";
    input.placeholder = "not set";
    input.value = Number.isFinite(incomes[o]) ? String(incomes[o]) : "";
    input.setAttribute("aria-label", `${o}'s yearly income before tax`);
    input.onchange = () => {
      const v = input.value.trim() === "" ? NaN : Number(input.value);
      if (Number.isFinite(v) && v >= 0) incomes[o] = v; else delete incomes[o];
      saveIncomes(); renderCgt();
    };
    l.append(`${o}'s yearly income before tax £`, input);
    inc.appendChild(l);
  }

  const cell = (row, text, cls) => { const c = row.insertCell(); c.textContent = text; if (cls) c.className = cls; return c; };
  const head = (t, cols) => {
    t.textContent = "";
    const r = t.createTHead().insertRow();
    for (const [h, num] of cols) { const th = document.createElement("th"); th.textContent = h; if (num) th.className = "num"; r.appendChild(th); }
    return t.createTBody();
  };

  // Summary per person.
  const t = document.getElementById("cgt-table");
  const body = head(t, [["Owner", 0], ["Value", 1], ["Cost", 1], ["Gain not yet taken", 1], ["Gains taken this year", 1], ["Allowance left", 1], ["Tax due this year", 1], ["Tax if all sold today", 1], ["Rate", 0]]);
  for (const p of people) {
    const r = body.insertRow();
    cell(r, p.owner);
    cell(r, gbp0.format(p.value), "num"); cell(r, gbp0.format(p.cost), "num");
    cell(r, signed(p.unrealised), "num " + (tone(p.unrealised) || ""));
    cell(r, signed(p.current.net), "num");
    cell(r, gbp0.format(p.current.allowanceLeft), "num");
    cell(r, gbp0.format(p.current.tax), "num");
    cell(r, gbp0.format(p.ifSold.tax), "num strong");
    cell(r, state.subtle ? p.rateNote.replace(/£[\d,]+/g, "…") : p.rateNote, "muted");
  }
  if (!people.length) { const r = body.insertRow(); const c = cell(r, "No taxable holdings for the owners ticked."); c.colSpan = 9; c.className = "muted"; }

  // Per fund.
  const ft = document.getElementById("cgt-funds");
  const fb = head(ft, [["Owner", 0], ["Fund", 0], ["Units", 1], ["Average cost", 1], ["Value", 1], ["Gain", 1], ["Sell tax-free up to", 1]]);
  for (const p of people) {
    for (const h of p.holdings) {
      const r = fb.insertRow();
      cell(r, p.owner); cell(r, fundLabel(h.isin));
      cell(r, units.format(h.units), "num");
      cell(r, gbp4.format(h.cost / h.units), "num");
      cell(r, h.value == null ? "–" : gbp0.format(h.value), "num");
      cell(r, h.gain == null ? "–" : signed(h.gain), "num " + (tone(h.gain ?? 0) || ""));
      // How much of this fund could be sold this year before the gain uses up the allowance left.
      let free = "–";
      if (h.value != null) {
        const cap = h.gain <= 0 ? Infinity : p.current.allowanceLeft * h.value / h.gain;
        free = cap >= h.value ? "all of it" : gbp0.format(cap);
      }
      cell(r, free, "num");
    }
  }
  if (!fb.rows.length) { const r = fb.insertRow(); const c = cell(r, "Nothing held in taxable accounts."); c.colSpan = 7; c.className = "muted"; }

  // Past sales.
  const hist = people.flatMap(p => p.history.map(y => ({ owner: p.owner, ...y })));
  document.getElementById("cgt-history-wrap").classList.toggle("hidden", !hist.length);
  const hb = head(document.getElementById("cgt-history"), [["Tax year", 0], ["Owner", 0], ["Gains", 1], ["Losses", 1], ["Allowance", 1], ["Earlier losses used", 1], ["Taxable", 1], ["Tax", 1], ["Losses carried on", 1]]);
  for (const y of hist.sort((a, b) => b.year - a.year || a.owner.localeCompare(b.owner))) {
    const r = hb.insertRow();
    cell(r, taxYearLabel(y.year)); cell(r, y.owner);
    cell(r, gbp0.format(y.gains), "num"); cell(r, gbp0.format(y.losses), "num");
    cell(r, gbp0.format(y.aea), "num"); cell(r, gbp0.format(y.lossesUsed), "num");
    cell(r, gbp0.format(y.taxable), "num"); cell(r, gbp0.format(y.tax), "num"); cell(r, gbp0.format(y.lossesCF), "num");
  }

  const w = document.getElementById("cgt-warnings");
  w.textContent = "";
  for (const msg of res.warnings) { const li = document.createElement("li"); li.textContent = msg; w.appendChild(li); }
}

function renderAlerts() {
  const box = document.getElementById("alerts");
  box.textContent = "";
  const today = data.today;
  const soon = new Date(Date.parse(today) + 60 * 864e5).toISOString().slice(0, 10);
  const due = data.accounts
    .filter(a => a.kind === "savings" && a.maturity_date && !a.closed_on && a.maturity_date <= soon)
    .sort((a, b) => a.maturity_date.localeCompare(b.maturity_date));
  if (due.length) {
    const past = due.some(a => a.maturity_date < today);
    const d = document.createElement("div");
    d.className = "alert" + (past ? " critical" : "");
    const icon = document.createElement("span"); icon.className = "icon"; icon.textContent = past ? "!" : "⏰";
    const body = document.createElement("div");
    const strong = document.createElement("strong");
    strong.textContent = "Savings due for renewal";
    const ul = document.createElement("ul");
    for (const a of due) {
      const li = document.createElement("li");
      li.textContent = `${a.name} (${a.owner}${a.provider ? ", " + a.provider : ""}) ` +
        (a.maturity_date < today ? `matured on ${fmtDate(a.maturity_date, true)}` : `matures on ${fmtDate(a.maturity_date, true)}`);
      ul.appendChild(li);
    }
    body.append(strong, ul);
    d.append(icon, body);
    box.appendChild(d);
  }
  if (data.mode === "browser" && data.entry_count) {
    const days = data.last_backup_at ? (Date.now() - Date.parse(data.last_backup_at)) / 864e5 : Infinity;
    if (days > 30) {
      const d = document.createElement("div");
      d.className = "alert";
      const icon = document.createElement("span"); icon.className = "icon"; icon.textContent = "!";
      const body = document.createElement("div");
      const a = document.createElement("a"); a.href = "manage.html#backup"; a.textContent = "Download a backup";
      body.append(
        (data.last_backup_at ? `Your last backup was ${Math.floor(days)} days ago. ` : "You haven't made a backup yet. ") +
        "Your entries are saved in this browser only, so clearing its data would lose them. ", a, ".");
      d.append(icon, body);
      box.appendChild(d);
    }
  }
  if (data.price_problems?.length) {
    const d = document.createElement("div");
    d.className = "alert";
    const icon = document.createElement("span"); icon.className = "icon"; icon.textContent = "!";
    const body = document.createElement("div");
    const strong = document.createElement("strong");
    strong.textContent = "Some fund prices couldn't be updated";
    const ul = document.createElement("ul");
    for (const pr of data.price_problems) {
      const li = document.createElement("li");
      li.textContent = pr.message;
      ul.appendChild(li);
    }
    const hint = document.createElement("div");
    hint.className = "muted";
    hint.textContent = "Check the ISIN in the repository's FUND_ISINS variable. A fund that FT doesn't list can't get prices.";
    body.append(strong, ul, hint);
    d.append(icon, body);
    box.appendChild(d);
  }
  const stale = data.funds.filter(f => f.latest_date && (Date.parse(today) - Date.parse(f.latest_date)) / 864e5 > 6);
  if (stale.length) {
    const d = document.createElement("div");
    d.className = "alert";
    const icon = document.createElement("span"); icon.className = "icon"; icon.textContent = "!";
    const body = document.createElement("div");
    body.textContent = `Prices are more than 6 days old for: ${stale.map(f => fundLabel(f.isin)).join(", ")}. ` +
      "Check the daily price script is running, or press Update prices.";
    d.append(icon, body);
    box.appendChild(d);
  }
}

function priceStatus() {
  const latest = data.funds.map(f => f.latest_date).filter(Boolean).sort().pop();
  document.getElementById("price-status").textContent = latest ? `Prices to ${fmtDate(latest, true)}` : "No prices yet";
}

async function load() {
  [data, transactions] = await Promise.all([api("GET", "data"), api("GET", "transactions").catch(() => null)]);
  document.getElementById("refresh").textContent = data.mode === "browser" ? "Reload prices" : "Update prices";
  accounts = new Map(data.accounts.map(a => [a.id, a]));
  funds = new Map(data.funds.map(f => [f.isin, f]));
  priceStatus();
  const hasData = data.holdings.length > 0;
  document.getElementById("restore-hint").classList.toggle("hidden", data.mode !== "browser");
  document.getElementById("empty").classList.toggle("hidden", hasData);
  document.getElementById("dash").classList.toggle("hidden", !hasData);
  if (!hasData) return;
  buildFilters();
  renderAlerts();
  render();
}

const subtleBtn = document.getElementById("subtle");
function syncSubtle() { subtleBtn.setAttribute("aria-pressed", String(state.subtle)); }
syncSubtle();
subtleBtn.onclick = () => {
  state.subtle = !state.subtle;
  persist(); syncSubtle();
  if (data?.holdings.length) render();
};

document.getElementById("refresh").onclick = async ev => {
  const b = ev.currentTarget;
  b.disabled = true; b.textContent = "Updating…";
  try {
    const out = await api("POST", "refresh", {});
    const errs = (out.results || []).filter(r => r.error);
    if (errs.length) alert("Some prices could not be updated:\n" + errs.map(e => e.error).join("\n"));
    await load();
  } finally {
    b.disabled = false; b.textContent = data?.mode === "browser" ? "Reload prices" : "Update prices";
  }
};

let resizeTimer;
window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => data?.holdings.length && render(), 150); });
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => data?.holdings.length && render());

load();
