// Browser mode: the same API as server.py, answered inside the browser.
//
// Accounts, transactions and savings entries are saved in this browser's
// localStorage and are never sent anywhere. Fund prices come from
// prices.json, which the daily GitHub Action publishes beside this page.
// The sums match holdings.py; see that file for the rules.

const KEY = "fund-tracker-data-v1";
const BACKUP_FORMAT = "fund-tracker-backup";

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------
function empty() {
  return { accounts: [], transactions: [], savings: [], fund_labels: {}, next_id: 1, last_backup_at: null };
}
let store = null;
function load() {
  if (store) return store;
  try {
    store = { ...empty(), ...(JSON.parse(localStorage.getItem(KEY)) || {}) };
  } catch {
    store = empty();
  }
  return store;
}
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch (e) {
    throw new Error("This browser wouldn't save the change (storage is full or blocked).");
  }
  // Ask the browser not to clear this site's data when space runs low.
  navigator.storage?.persist?.().catch(() => {});
}

let pricesPromise = null;
function prices(reload = false) {
  if (!pricesPromise || reload) {
    pricesPromise = fetch("prices.json", { cache: reload ? "reload" : "default" })
      .then(r => (r.ok ? r.json() : { funds: [] }))
      .catch(() => ({ funds: [] }));
  }
  return pricesPromise;
}

// ---------------------------------------------------------------------------
// Dates: whole days since 1970, so arithmetic ignores time zones.
// ---------------------------------------------------------------------------
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const dayNum = s => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d) / 864e5; };
const fromDay = n => new Date(n * 864e5).toISOString().slice(0, 10);
export function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// Validation (mirrors server.py)
// ---------------------------------------------------------------------------
class BadRequest extends Error {}
function text(b, k, required = true, max = 200) {
  let v = b[k];
  if (typeof v === "string") v = v.trim();
  if (v == null || v === "") { if (required) throw new BadRequest(`${k} is required`); return null; }
  if (typeof v !== "string" || v.length > max) throw new BadRequest(`${k} must be text`);
  return v;
}
function dateField(b, k, required = true) {
  const v = text(b, k, required);
  if (v == null) return null;
  if (!DATE_RE.test(v) || fromDay(dayNum(v)) !== v) throw new BadRequest(`${k} must be a real date like 2025-04-06`);
  return v;
}
function num(b, k, { required = true, positive = false, minZero = false } = {}) {
  const v = b[k];
  if (v == null || v === "") { if (required) throw new BadRequest(`${k} is required`); return null; }
  const n = Number(v);
  if (!Number.isFinite(n)) throw new BadRequest(`${k} must be a number`);
  if (positive && n <= 0) throw new BadRequest(`${k} must be more than 0`);
  if (minZero && n < 0) throw new BadRequest(`${k} can't be negative`);
  return n;
}
function choice(b, k, opts) {
  const v = text(b, k);
  if (!opts.includes(v)) throw new BadRequest(`${k} must be one of: ${opts.join(", ")}`);
  return v;
}

const FIELDS = {
  accounts: b => {
    const kind = choice(b, "kind", ["invest", "savings"]);
    return {
      name: text(b, "name"), owner: text(b, "owner"), provider: text(b, "provider", false),
      account_type: text(b, "account_type"), kind,
      interest_rate: kind === "savings" ? num(b, "interest_rate", { required: false, minZero: true }) : null,
      maturity_date: kind === "savings" ? dateField(b, "maturity_date", false) : null,
      closed_on: dateField(b, "closed_on", false), notes: text(b, "notes", false, 1000),
    };
  },
  transactions: (b, fundsList) => {
    const f = {
      date: dateField(b, "date"), account_id: Math.trunc(num(b, "account_id")),
      isin: (text(b, "isin") || "").toUpperCase(), action: choice(b, "action", ["buy", "sell"]),
      units: num(b, "units", { positive: true }),
      amount_gbp: num(b, "amount_gbp", { required: false, minZero: true }), notes: text(b, "notes", false, 1000),
    };
    if (load().accounts.find(a => a.id === f.account_id)?.kind !== "invest") throw new BadRequest("choose an investment account");
    if (!fundsList.some(x => x.isin === f.isin)) throw new BadRequest("that fund isn't in the price list");
    return f;
  },
  savings: b => {
    const f = {
      date: dateField(b, "date"), account_id: Math.trunc(num(b, "account_id")),
      entry_type: choice(b, "entry_type", ["balance", "deposit", "withdrawal"]),
      amount_gbp: num(b, "amount_gbp", { minZero: true }), notes: text(b, "notes", false, 1000),
    };
    if (load().accounts.find(a => a.id === f.account_id)?.kind !== "savings") throw new BadRequest("choose a savings account");
    return f;
  },
};

const sortBy = {
  accounts: (a, b) => a.owner.localeCompare(b.owner) || a.account_type.localeCompare(b.account_type) || a.name.localeCompare(b.name),
  transactions: (a, b) => b.date.localeCompare(a.date) || b.id - a.id,
  savings: (a, b) => b.date.localeCompare(a.date) || b.id - a.id,
};

// ---------------------------------------------------------------------------
// Funds list (prices.json + your own short names)
// ---------------------------------------------------------------------------
async function fundsList() {
  const p = await prices();
  const labels = load().fund_labels;
  return p.funds.map(f => ({
    isin: f.isin, name: f.name, label: labels[f.isin] || f.label || null,
    quote_currency: f.quote_currency, price_count: f.dates.length,
    first_date: f.dates[0] || null, latest_date: f.dates[f.dates.length - 1] || null,
    _dates: f.dates, _prices: f.prices,
  }));
}
const publicFund = ({ _dates, _prices, ...rest }) => rest;

// ---------------------------------------------------------------------------
// Holdings (same rules as holdings.py)
// ---------------------------------------------------------------------------
async function build() {
  const s = load();
  const funds = await fundsList();
  const today = localToday();
  const starts = [
    ...funds.map(f => f._dates[0]).filter(Boolean),
    ...s.transactions.map(t => t.date), ...s.savings.map(e => e.date),
  ].sort();
  const start = starts.length ? dayNum(starts[0]) : dayNum(today) - 366;
  const end = Math.max(dayNum(today), start);
  const n = end - start + 1;
  const dates = Array.from({ length: n }, (_, i) => fromDay(start + i));
  const idx = d => Math.min(Math.max(dayNum(d) - start, 0), n - 1);

  const priceBy = {};
  for (const f of funds) {
    const series = new Array(n).fill(null);
    let k = 0, last = null;
    for (let i = 0; i < n; i++) {
      while (k < f._dates.length && dayNum(f._dates[k]) <= start + i) last = f._prices[k++];
      series[i] = last;
    }
    priceBy[f.isin] = series;
  }
  const priceOn = (p, i) => { for (let j = i; j < n; j++) if (p[j] != null) return p[j]; return null; };

  const holdings = [];
  const groups = new Map();
  for (const t of [...s.transactions].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)) {
    const k = `${t.account_id}|${t.isin}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  for (const [k, txs] of groups) {
    const [accountId, isin] = [Number(k.split("|")[0]), k.split("|")[1]];
    const p = priceBy[isin] || new Array(n).fill(null);
    const du = new Array(n).fill(0), dp = new Array(n).fill(0);
    let missing = false;
    for (const t of txs) {
      const i = idx(t.date), sign = t.action === "buy" ? 1 : -1;
      du[i] += sign * t.units;
      let cash = t.amount_gbp;
      if (cash == null) {
        const pr = priceOn(p, i);
        if (pr == null) missing = true;
        cash = t.units * (pr || 0);
      }
      dp[i] += sign * cash;
    }
    let units = 0, paid = 0;
    const value = [], paidS = [];
    for (let i = 0; i < n; i++) {
      units += du[i]; paid += dp[i];
      const pr = p[i] != null ? p[i] : priceOn(p, i);
      value.push(Math.round(units * (pr || 0) * 100) / 100);
      paidS.push(Math.round(paid * 100) / 100);
    }
    holdings.push({
      id: `f${accountId}:${isin}`, account_id: accountId, isin, value, paid: paidS,
      units_now: Math.round(units * 1e6) / 1e6,
      warning: !priceBy[isin] ? "this fund is no longer in the price list" : missing ? "no price yet for this fund" : null,
    });
  }

  const sav = new Map();
  for (const e of [...s.savings].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)) {
    if (!sav.has(e.account_id)) sav.set(e.account_id, []);
    sav.get(e.account_id).push(e);
  }
  for (const [accountId, entries] of sav) {
    const byDay = new Map();
    for (const e of entries) { const i = idx(e.date); if (!byDay.has(i)) byDay.set(i, []); byDay.get(i).push(e); }
    const openingCounts = entries[0].entry_type === "balance";
    let balance = 0, paid = 0, seen = false;
    const value = [], paidS = [];
    for (let i = 0; i < n; i++) {
      const day = byDay.get(i);
      if (day) {
        const updates = day.filter(e => e.entry_type === "balance");
        const net = day.filter(e => e.entry_type !== "balance")
          .reduce((t, e) => t + (e.entry_type === "deposit" ? e.amount_gbp : -e.amount_gbp), 0);
        paid += net;
        if (updates.length) {
          balance = updates[updates.length - 1].amount_gbp;
          if (!seen && openingCounts) paid += balance - net;
        } else balance += net;
        seen = true;
      }
      value.push(Math.round(balance * 100) / 100);
      paidS.push(Math.round(paid * 100) / 100);
    }
    holdings.push({ id: `s${accountId}`, account_id: accountId, isin: null, value, paid: paidS, units_now: null, warning: null });
  }

  const published = await prices();
  return {
    mode: "browser",
    price_problems: Array.isArray(published.problems) ? published.problems : [],
    dates, today,
    accounts: [...s.accounts].sort(sortBy.accounts),
    funds: funds.map(f => ({
      ...publicFund(f),
      latest_price: f._prices[f._prices.length - 1] ?? null,
      prices: priceBy[f.isin],
    })).sort((a, b) => (a.label || a.name || "").localeCompare(b.label || b.name || "")),
    holdings,
    last_backup_at: s.last_backup_at,
    entry_count: s.transactions.length + s.savings.length,
  };
}

// ---------------------------------------------------------------------------
// Backup
// ---------------------------------------------------------------------------
export function exportBackup() {
  const s = load();
  s.last_backup_at = new Date().toISOString();
  save();
  const { next_id, last_backup_at, ...data } = s;
  return { format: BACKUP_FORMAT, version: 1, exported_at: last_backup_at, ...data };
}

export function importBackup(obj) {
  if (!obj || obj.format !== BACKUP_FORMAT) throw new Error("That file isn't a fund tracker backup.");
  for (const k of ["accounts", "transactions", "savings"]) {
    if (!Array.isArray(obj[k])) throw new Error(`The backup has no ${k} list.`);
  }
  const clean = list => list.filter(r => r && typeof r === "object" && Number.isInteger(r.id));
  const next = empty();
  next.accounts = clean(obj.accounts);
  next.transactions = clean(obj.transactions);
  next.savings = clean(obj.savings);
  next.fund_labels = obj.fund_labels && typeof obj.fund_labels === "object" ? obj.fund_labels : {};
  next.next_id = 1 + Math.max(0, ...[...next.accounts, ...next.transactions, ...next.savings].map(r => r.id));
  next.last_backup_at = obj.exported_at || null;
  store = next;
  save();
  return { accounts: next.accounts.length, transactions: next.transactions.length, savings: next.savings.length };
}

// ---------------------------------------------------------------------------
// The API
// ---------------------------------------------------------------------------
export async function handle(method, path, body) {
  try {
    return await route(method, path.split("/").filter(Boolean), body || {});
  } catch (e) {
    throw e instanceof BadRequest ? new Error(e.message) : e;
  }
}

async function route(method, [name, id], body) {
  const s = load();
  if (name === "mode") return { mode: "browser" };
  if (name === "data" && method === "GET") return build();
  if (name === "refresh" && method === "POST") { await prices(true); return { results: [] }; }

  if (name === "funds") {
    if (method === "GET" && !id) return (await fundsList()).map(publicFund);
    if (method === "PUT" && id) {
      const label = text(body, "label", false);
      if (label) s.fund_labels[id.toUpperCase()] = label; else delete s.fund_labels[id.toUpperCase()];
      save();
      return { isin: id };
    }
    throw new BadRequest("On the hosted dashboard, funds are added and removed in the repository's FUND_ISINS setting. Prices then update with the next daily run.");
  }

  if (!(name in FIELDS)) throw new BadRequest("no such API");
  const list = s[name];
  const numId = id != null ? Number(id) : null;
  if (method === "GET" && numId == null) return [...list].sort(sortBy[name]);
  if (method === "POST" && numId == null) {
    const f = FIELDS[name](body, await fundsList());
    const row = { id: s.next_id++, ...f };
    list.push(row);
    save();
    return { id: row.id };
  }
  const i = list.findIndex(r => r.id === numId);
  if (i < 0) throw new BadRequest("not found");
  if (method === "PUT") {
    list[i] = { id: numId, ...FIELDS[name](body, await fundsList()) };
    save();
    return { id: numId };
  }
  if (method === "DELETE") {
    if (name === "accounts") {
      const used = s.transactions.filter(t => t.account_id === numId).length + s.savings.filter(e => e.account_id === numId).length;
      if (used) throw new BadRequest(`this account has ${used} entries; delete those first, or set a closed date instead`);
    }
    list.splice(i, 1);
    save();
    return { deleted: numId };
  }
  throw new BadRequest("not allowed");
}
