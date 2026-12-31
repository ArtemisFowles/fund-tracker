// Accounts & entries page: one tab per kind of record, each with a form and a list.

import { api, mode } from "./api.js";
import { TEMPLATES, templateCsv, planImport, readFileText, isHLExport, parseHL, accountTypeFromHL } from "./importer.js";

const gbp2 = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", minimumFractionDigits: 2 });
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

let accounts = [];
let funds = [];
const accName = id => accounts.find(a => a.id === id)?.name ?? `#${id}`;
const fundName = isin => { const f = funds.find(x => x.isin === isin); return f ? (f.label || f.name) : isin; };
const distinct = key => [...new Set(accounts.map(a => a[key]).filter(Boolean))].sort();

// Field types: text, number, date, select (options fn), datalist (suggestions fn)
const TABS = {
  accounts: {
    title: "Accounts",
    help: "An account is somewhere money is held: an ISA or SIPP holding funds, or a savings account holding cash. " +
      "Use the same owner and account type names across banks so the dashboard can total them.",
    url: "accounts",
    key: "id",
    fields: [
      { name: "kind", label: "Holds", type: "select", options: () => [["invest", "Funds (invested)"], ["savings", "Cash (savings)"]] },
      { name: "name", label: "Account name", type: "text", placeholder: "e.g. Stocks & Shares ISA" },
      { name: "owner", label: "Owner", type: "datalist", suggest: () => distinct("owner") },
      { name: "provider", label: "Bank or platform", type: "datalist", suggest: () => distinct("provider"), required: false },
      { name: "account_type", label: "Account type", type: "datalist",
        suggest: () => [...new Set(["ISA", "SIPP", "General account", "Easy access", "Fixed term", "Cash ISA", ...distinct("account_type")])] },
      { name: "interest_rate", label: "Interest rate (% a year)", type: "number", step: "0.01", required: false, only: "savings" },
      { name: "maturity_date", label: "Maturity date (fixed term)", type: "date", required: false, only: "savings" },
      { name: "closed_on", label: "Closed on", type: "date", required: false },
      { name: "notes", label: "Notes", type: "text", required: false },
    ],
    columns: [
      ["Name", a => a.name], ["Owner", a => a.owner], ["Bank or platform", a => a.provider || ""],
      ["Type", a => a.account_type], ["Holds", a => (a.kind === "invest" ? "Funds" : "Cash")],
      ["Rate", a => (a.interest_rate != null ? `${a.interest_rate}%` : "")],
      ["Matures", a => a.maturity_date || ""], ["Closed", a => a.closed_on || ""],
    ],
  },
  transactions: {
    title: "Fund transactions",
    help: "Log each purchase or sale in units, as shown on your contract note. " +
      "The amount in pounds is optional: leave it blank and the dashboard uses units × that day's price.",
    url: "transactions",
    key: "id",
    fields: [
      { name: "date", label: "Date", type: "date", default: today, sticky: true },
      { name: "account_id", label: "Account", type: "select", options: () => accounts.filter(a => a.kind === "invest").map(a => [a.id, `${a.name} (${a.owner})`]), number: true, sticky: true },
      { name: "isin", label: "Fund", type: "select", options: () => funds.map(f => [f.isin, `${f.label || f.name} · ${f.isin}`]), sticky: true },
      { name: "action", label: "Buy or sell", type: "select", options: () => [["buy", "Buy"], ["sell", "Sell"]], sticky: true },
      { name: "units", label: "Units", type: "number", step: "any" },
      { name: "amount_gbp", label: "Amount £ (optional)", type: "number", step: "0.01", required: false },
      { name: "notes", label: "Notes", type: "text", required: false },
    ],
    columns: [
      ["Date", t => t.date], ["Account", t => accName(t.account_id)], ["Fund", t => fundName(t.isin)],
      ["", t => (t.action === "buy" ? "Buy" : "Sell")], ["Units", t => t.units, "num"],
      ["Amount", t => (t.amount_gbp != null ? gbp2.format(t.amount_gbp) : ""), "num"], ["Notes", t => t.notes || ""],
    ],
    needs: () => (!accounts.some(a => a.kind === "invest") ? "Add an investment account on the Accounts tab first." :
      !funds.length ? "Add a fund on the Funds tab first." : null),
  },
  savings: {
    title: "Savings entries",
    help: "A balance update sets the balance on that date, and it carries forward until the next one. " +
      "Deposits and withdrawals record money paid in and taken out, so interest shows up as gain. " +
      "If you only ever log balances, the first balance counts as money paid in.",
    url: "savings",
    key: "id",
    fields: [
      { name: "date", label: "Date", type: "date", default: today, sticky: true },
      { name: "account_id", label: "Account", type: "select", options: () => accounts.filter(a => a.kind === "savings").map(a => [a.id, `${a.name} (${a.owner})`]), number: true, sticky: true },
      { name: "entry_type", label: "Entry", type: "select", options: () => [["balance", "Balance update"], ["deposit", "Deposit"], ["withdrawal", "Withdrawal"]], sticky: true },
      { name: "amount_gbp", label: "Amount £", type: "number", step: "0.01" },
      { name: "notes", label: "Notes", type: "text", required: false },
    ],
    columns: [
      ["Date", e => e.date], ["Account", e => accName(e.account_id)],
      ["Entry", e => ({ balance: "Balance", deposit: "Deposit", withdrawal: "Withdrawal" })[e.entry_type]],
      ["Amount", e => gbp2.format(e.amount_gbp), "num"], ["Notes", e => e.notes || ""],
    ],
    needs: () => (!accounts.some(a => a.kind === "savings") ? "Add a savings account on the Accounts tab first." : null),
  },
  funds: {
    title: "Funds",
    help: "Add a fund by its ISIN (on your platform's holdings page or a contract note). " +
      "The price history downloads straight away, which takes a few seconds; after that the daily script keeps it up to date.",
    url: "funds",
    key: "isin",
    fields: [
      { name: "isin", label: "ISIN", type: "text", placeholder: "e.g. GB00BD3RZ582", lockOnEdit: true },
      { name: "label", label: "Short name (optional)", type: "text", required: false },
    ],
    columns: [
      ["Fund", f => f.label || f.name], ["ISIN", f => f.isin], ["Full name", f => f.name || ""],
      ["Prices", f => f.price_count, "num"], ["From", f => f.first_date || ""], ["Latest", f => f.latest_date || ""],
    ],
  },
};

TABS.import = {
  title: "Import CSV",
  help: "",
  custom: true,
};

TABS.backup = {
  title: "Backup",
  help: "",
  custom: true,
};

const FUNDS_HOSTED_HELP =
  "On the hosted dashboard, the daily GitHub Action fetches prices for the funds listed in the repository's " +
  "FUND_ISINS setting (Settings → Secrets and variables → Actions → Variables). Add or remove an ISIN there; " +
  "it appears here after the next run. You can give a fund your own short name with Edit.";

let runMode = "server";
let tab = location.hash.slice(1) in TABS ? location.hash.slice(1) : "accounts";
let editing = null;
let rows = [];

function buildTabs() {
  const box = document.getElementById("tabs");
  box.textContent = "";
  for (const [key, t] of Object.entries(TABS)) {
    const b = document.createElement("button");
    b.textContent = t.title;
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", String(key === tab));
    b.onclick = () => { tab = key; location.hash = key; editing = null; show(); };
    box.appendChild(b);
  }
}

function msg(text, cls) {
  const m = document.getElementById("msg");
  m.textContent = text || "";
  m.className = "msg" + (cls ? " " + cls : "");
}

// Fields marked sticky (date, account, fund, buy or sell) keep the value you
// last chose, so entering a run of transactions doesn't reset them after each
// Add. Remembered for this browser tab only.
const STICKY_KEY = "fund-tracker-entry-sticky-v1";
let sticky = {};
try { sticky = JSON.parse(sessionStorage.getItem(STICKY_KEY) || "{}") || {}; } catch { /* defaults */ }
function remember(tabName, name, value) {
  (sticky[tabName] ||= {})[name] = value;
  try { sessionStorage.setItem(STICKY_KEY, JSON.stringify(sticky)); } catch { /* not remembered */ }
}

function buildForm() {
  const t = TABS[tab];
  document.getElementById("list").closest(".card").classList.toggle("hidden", !!t.custom);
  if (t.custom) { (tab === "import" ? buildImport : buildBackup)(); return; }
  const hostedFunds = tab === "funds" && runMode === "browser";
  document.getElementById("form-title").textContent = editing ? `Edit: ${t.title.toLowerCase()}` : `Add: ${t.title.toLowerCase()}`;
  document.getElementById("form-help").textContent = hostedFunds ? FUNDS_HOSTED_HELP : t.help;
  const form = document.getElementById("form");
  form.textContent = "";
  if (hostedFunds && !editing) {
    document.getElementById("form-title").textContent = "Funds";
    form.classList.add("hidden");
    msg("");
    return;
  }
  const need = t.needs?.();
  if (need && !editing) { msg(need, "error"); form.classList.add("hidden"); return; }
  form.classList.remove("hidden");
  msg("");

  for (const f of t.fields) {
    const lab = document.createElement("label");
    lab.dataset.only = f.only || "";
    lab.append(f.label + (f.required === false ? "" : " *"));
    let input;
    if (f.type === "select") {
      input = document.createElement("select");
      for (const [v, text] of f.options()) {
        const o = document.createElement("option");
        o.value = v; o.textContent = text;
        input.appendChild(o);
      }
    } else {
      input = document.createElement("input");
      input.type = f.type === "datalist" ? "text" : f.type;
      if (f.step) input.step = f.step;
      if (f.placeholder) input.placeholder = f.placeholder;
      if (f.type === "datalist") {
        const dl = document.createElement("datalist");
        dl.id = `dl-${f.name}`;
        for (const s of f.suggest()) { const o = document.createElement("option"); o.value = s; dl.appendChild(o); }
        lab.appendChild(dl);
        input.setAttribute("list", dl.id);
      }
    }
    input.name = f.name;
    if (f.required !== false) input.required = true;
    let val = editing ? editing[f.name] : f.default?.();
    if (!editing && f.sticky && sticky[tab]?.[f.name] != null) {
      const last = String(sticky[tab][f.name]);
      // Use it only if it's still a choice (e.g. the account wasn't deleted).
      if (f.type !== "select" || f.options().some(([v]) => String(v) === last)) val = last;
    }
    if (val != null) input.value = val;
    if (!editing && f.sticky) input.addEventListener("change", () => remember(tab, f.name, input.value));
    if (editing && f.lockOnEdit) input.disabled = true;
    lab.appendChild(input);
    form.appendChild(lab);
  }
  const buttons = document.createElement("div");
  buttons.className = "buttons";
  const save = document.createElement("button");
  save.className = "btn primary"; save.type = "submit";
  save.textContent = editing ? "Save changes" : "Add";
  buttons.appendChild(save);
  if (editing) {
    const cancel = document.createElement("button");
    cancel.className = "btn"; cancel.type = "button"; cancel.textContent = "Cancel";
    cancel.onclick = () => { editing = null; buildForm(); buildList(); };
    buttons.appendChild(cancel);
  }
  form.appendChild(buttons);

  const kindSel = form.elements.kind;
  const syncKind = () => {
    for (const lab of form.querySelectorAll("label[data-only]")) {
      if (lab.dataset.only) lab.classList.toggle("hidden", kindSel?.value !== lab.dataset.only);
    }
  };
  if (kindSel) { kindSel.onchange = syncKind; syncKind(); }

  form.onsubmit = async ev => {
    ev.preventDefault();
    const body = {};
    for (const f of t.fields) {
      const input = form.elements[f.name];
      if (input.closest("label").classList.contains("hidden")) continue;
      let v = input.value.trim();
      if (v === "") v = null;
      else if (f.type === "number" || f.number) v = Number(v);
      body[f.name] = v;
    }
    save.disabled = true;
    msg(tab === "funds" && !editing ? "Looking up the fund and downloading its price history…" : "Saving…");
    try {
      let done = "Saved.";
      if (editing) await api("PUT", `${t.url}/${encodeURIComponent(editing[t.key])}`, body);
      else {
        const out = await api("POST", t.url, body);
        done = tab === "funds" ? `Added, with ${out.prices_added} prices.` : "Added.";
      }
      if (!editing) for (const f of t.fields) if (f.sticky && body[f.name] != null) remember(tab, f.name, body[f.name]);
      const wasAdding = !editing;
      editing = null;
      await refresh();
      msg(done, "ok");
      // Ready for the next one: straight into the first box that was cleared.
      if (wasAdding) document.getElementById("form").querySelector("input:not([type=date]):not([disabled])")?.focus();
    } catch (e) {
      msg(e.message, "error");
    } finally {
      save.disabled = false;
    }
  };
}

// ---------------------------------------------------------------------------
// Filters for the transactions and savings lists, to find entries to fix.
// Kept per tab while this browser tab is open.
// ---------------------------------------------------------------------------
const FILTER_KEY = "fund-tracker-list-filters-v1";
let listFilters = {};
try { listFilters = JSON.parse(sessionStorage.getItem(FILTER_KEY) || "{}") || {}; } catch { /* none */ }
const FILTERABLE = {
  transactions: { typeField: "action", typeLabel: "Buy or sell", types: [["buy", "Buy"], ["sell", "Sell"]], fund: true },
  savings: { typeField: "entry_type", typeLabel: "Entry", types: [["balance", "Balance update"], ["deposit", "Deposit"], ["withdrawal", "Withdrawal"]] },
};
const filtersFor = () => (listFilters[tab] ||= {});
function saveFilters() { try { sessionStorage.setItem(FILTER_KEY, JSON.stringify(listFilters)); } catch { /* not remembered */ } }

function matchesFilters(row) {
  const f = filtersFor(), cfg = FILTERABLE[tab];
  if (f.account && String(row.account_id) !== f.account) return false;
  if (cfg.fund && f.fund && row.isin !== f.fund) return false;
  if (f.type && row[cfg.typeField] !== f.type) return false;
  if (f.from && row.date < f.from) return false;
  if (f.to && row.date > f.to) return false;
  if (f.q) {
    const hay = [row.notes, row.units, row.amount_gbp, row.amount_gbp?.toFixed?.(2), row.isin, cfg.fund ? fundName(row.isin) : "", accName(row.account_id)]
      .filter(v => v != null).join(" ").toLowerCase();
    if (!f.q.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w))) return false;
  }
  return true;
}

function buildFilters() {
  const box = document.getElementById("list-filters");
  const cfg = FILTERABLE[tab];
  box.textContent = "";
  box.classList.toggle("hidden", !cfg || !rows.length);
  if (!cfg || !rows.length) return;
  const f = filtersFor();
  const used = new Set(rows.map(r => r.account_id));
  const field = (label, input, key) => {
    input.value = f[key] || "";
    // A remembered choice that's no longer in the list (e.g. its entries were deleted) is dropped.
    if (f[key] && input.value !== f[key]) { delete f[key]; saveFilters(); }
    input.addEventListener(input.type === "search" ? "input" : "change", () => {
      if (input.value) f[key] = input.value; else delete f[key];
      saveFilters(); buildList();
    });
    const l = document.createElement("label");
    l.append(label, input);
    box.appendChild(l);
  };
  const select = (all, options) => {
    const s = document.createElement("select");
    for (const [v, text] of [["", all], ...options]) { const o = document.createElement("option"); o.value = v; o.textContent = text; s.appendChild(o); }
    return s;
  };
  field("Account", select("All accounts", accounts.filter(a => used.has(a.id)).map(a => [String(a.id), `${a.name} (${a.owner})`])), "account");
  if (cfg.fund) {
    const isins = [...new Set(rows.map(r => r.isin))];
    field("Fund", select("All funds", isins.map(i => [i, fundName(i)]).sort((a, b) => a[1].localeCompare(b[1]))), "fund");
  }
  field(cfg.typeLabel, select("All", cfg.types), "type");
  const from = document.createElement("input"); from.type = "date";
  field("From", from, "from");
  const to = document.createElement("input"); to.type = "date";
  field("To", to, "to");
  const q = document.createElement("input"); q.type = "search"; q.placeholder = "Notes, units or amount";
  field("Search", q, "q");
  const clear = document.createElement("button");
  clear.type = "button"; clear.className = "btn"; clear.textContent = "Clear filters";
  clear.onclick = () => { listFilters[tab] = {}; saveFilters(); buildFilters(); buildList(); };
  const summary = document.createElement("p");
  summary.className = "filter-summary muted"; summary.id = "filter-summary";
  box.append(clear, summary);
}

function buildList() {
  const t = TABS[tab];
  const table = document.getElementById("list");
  table.textContent = "";
  const shown = FILTERABLE[tab] ? rows.filter(matchesFilters) : rows;
  const summary = document.getElementById("filter-summary");
  if (summary) {
    let text = shown.length === rows.length ? `All ${rows.length} entries` : `Showing ${shown.length} of ${rows.length} entries`;
    const f = filtersFor();
    // Net units only make sense for a single fund (in one account, or across all).
    if (tab === "transactions" && shown.length && new Set(shown.map(r => r.isin)).size === 1) {
      const bought = shown.filter(r => r.action === "buy").reduce((s, r) => s + r.units, 0);
      const sold = shown.filter(r => r.action === "sell").reduce((s, r) => s + r.units, 0);
      const u = v => v.toLocaleString("en-GB", { maximumFractionDigits: 4 });
      text += ` · units bought ${u(bought)}, sold ${u(sold)}, net ${u(bought - sold)}`;
      if (!f.from && !f.to && !f.q && !f.type && new Set(shown.map(r => r.account_id)).size === 1) text += " (should match the units your platform shows for this account)";
    }
    summary.textContent = text + ".";
  }
  if (rows.length && !shown.length) {
    const r = table.insertRow();
    const c = r.insertCell();
    c.className = "muted";
    c.textContent = "No entries match these filters.";
    return;
  }
  if (!rows.length) {
    const r = table.insertRow();
    const c = r.insertCell();
    c.className = "muted";
    c.textContent = "Nothing here yet.";
    return;
  }
  const head = table.createTHead().insertRow();
  for (const [h, , cls] of t.columns) { const th = document.createElement("th"); th.textContent = h; if (cls) th.className = cls; head.appendChild(th); }
  head.appendChild(document.createElement("th"));
  const body = table.createTBody();
  for (const row of shown) {
    const r = body.insertRow();
    if (editing && editing[t.key] === row[t.key]) r.className = "editing";
    for (const [, fn, cls] of t.columns) { const c = r.insertCell(); c.textContent = fn(row) ?? ""; if (cls) c.className = cls; }
    const c = r.insertCell();
    c.style.whiteSpace = "nowrap";
    const edit = document.createElement("button");
    edit.className = "btn small"; edit.textContent = "Edit";
    edit.onclick = () => { editing = row; buildForm(); buildList(); window.scrollTo({ top: 0, behavior: "smooth" }); };
    const del = document.createElement("button");
    del.className = "btn small danger"; del.textContent = "Delete";
    del.style.marginLeft = "6px";
    del.onclick = async () => {
      if (!confirm("Delete this entry? This can't be undone.")) return;
      try {
        await api("DELETE", `${t.url}/${encodeURIComponent(row[t.key])}`);
        if (editing && editing[t.key] === row[t.key]) editing = null;
        await refresh();
        msg("Deleted.", "ok");
      } catch (e) { msg(e.message, "error"); }
    };
    c.append(edit, del);
  }
}

function download(filename, text, type) {
  const blob = new Blob([text], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...children);
  return e;
}

function buildImport() {
  document.getElementById("form-title").textContent = "Import from a spreadsheet";
  document.getElementById("form-help").textContent =
    "Add many entries at once from a CSV file. Download a template, fill it in (Excel, Numbers or Google Sheets " +
    "all work: save or download as CSV), then choose the file. You'll see a preview before anything is added. " +
    "Accounts are matched by name, and a new name creates a new account from that row's owner, platform or bank, " +
    "and account type. Rows already saved are skipped, so importing the same file twice is safe. " +
    "You can also choose Hargreaves Lansdown \u201cSecurity movements\u201d downloads directly, several at once.";
  const form = document.getElementById("form");
  form.textContent = "";
  form.classList.remove("hidden");
  form.onsubmit = ev => ev.preventDefault();
  msg("");

  const kindSel = el("select", { name: "import_kind" },
    el("option", { value: "transactions", textContent: "Fund transactions" }),
    el("option", { value: "savings", textContent: "Savings entries" }));
  const tpl = el("button", { type: "button", className: "btn", textContent: "Download template" });
  const pick = el("input", { type: "file", accept: ".csv,text/csv", multiple: true, className: "hidden" });
  const choose = el("button", { type: "button", className: "btn primary", textContent: "Choose CSV file…" });
  form.append(
    el("label", {}, "What's in the file", kindSel),
    el("div", { className: "buttons" }, tpl, choose, pick),
  );
  const preview = el("div", { className: "import-preview" });
  form.appendChild(preview);

  tpl.onclick = () => download(TEMPLATES[kindSel.value].file, templateCsv(kindSel.value), "text/csv");
  choose.onclick = () => pick.click();
  kindSel.onchange = () => { preview.textContent = ""; msg(""); };

  pick.onchange = async () => {
    const files = [...pick.files];
    pick.value = "";
    if (!files.length) return;
    preview.textContent = "";
    msg("Checking the file…");
    try {
      const texts = await Promise.all(files.map(readFileText));
      if (texts.some(isHLExport)) {
        if (!texts.every(isHLExport)) { msg("Choose either Hargreaves Lansdown exports or a filled-in template, not both at once.", "error"); return; }
        const [acc, fl, tx] = await Promise.all([api("GET", "accounts"), api("GET", "funds"), api("GET", "transactions")]);
        await showHLPlan(files.map((f, i) => ({ file: f.name, ...parseHL(texts[i], f.name) })), preview, acc, fl, tx);
        msg("");
        return;
      }
      if (files.length > 1) { msg("Choose one filled-in template at a time (several files work for Hargreaves Lansdown exports).", "error"); return; }
      const kind = kindSel.value;
      const [acc, fl, existingRows] = await Promise.all([
        api("GET", "accounts"), api("GET", "funds"), api("GET", kind),
      ]);
      const plan = planImport(kind, texts[0], {
        accounts: acc, funds: fl,
        transactions: kind === "transactions" ? existingRows : [],
        savings: kind === "savings" ? existingRows : [],
      });
      if (plan.error) { msg(plan.error, "error"); return; }
      // In the hosted version prices come only from FUND_ISINS, so unknown funds can't be added here.
      if (runMode === "browser" && plan.missingFunds.length) {
        const missing = new Set(plan.missingFunds);
        const blocked = plan.rows.filter(r => missing.has(r.isin));
        plan.rows = plan.rows.filter(r => !missing.has(r.isin));
        if (blocked.length) plan.problems.push({ line: "–", message:
          `${blocked.length} row(s) use funds that aren't in the price list: ${plan.missingFunds.join(", ")}. ` +
          "Add them to the FUND_ISINS setting, run the Publish dashboard workflow, then import again." });
      }
      showPlan(kind, plan, preview);
      msg("");
    } catch (e) {
      msg(e.message, "error");
    }
  };
}

// ---------------------------------------------------------------------------
// Hargreaves Lansdown exports: pick the account and fund for each, then add.
// ---------------------------------------------------------------------------
// Remember which of your accounts each HL account was matched to, keyed by a
// one-way hash of the HL client number and account name (never the number).
const HL_MAP_KEY = "fund-tracker-hl-accounts-v1";
async function hlKey(clientKey, label) {
  const bytes = new TextEncoder().encode(`fund-tracker|${clientKey}|${label.toLowerCase()}`);
  try {
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(hash)].slice(0, 12).map(b => b.toString(16).padStart(2, "0")).join("");
  } catch { return null; }
}
function hlMap() { try { return JSON.parse(localStorage.getItem(HL_MAP_KEY)) || {}; } catch { return {}; } }
function hlRemember(key, id) {
  if (!key) return;
  try { const m = hlMap(); m[key] = id; localStorage.setItem(HL_MAP_KEY, JSON.stringify(m)); } catch { /* not remembered */ }
}

async function showHLPlan(parsed, preview, acc, fl, existingTx) {
  preview.textContent = "";
  const invest = acc.filter(a => a.kind === "invest");
  const owners = [...new Set(acc.map(a => a.owner))].sort();
  const clients = new Set(parsed.map(p => p.clientKey));
  const groups = new Map();
  for (const p of parsed) {
    const key = `${p.accountLabel}|${p.clientKey}`;
    if (!groups.has(key)) groups.set(key, {
      label: p.accountLabel || "Hargreaves Lansdown account", clientKey: p.clientKey, files: [],
      memoKey: await hlKey(p.clientKey, p.accountLabel || ""),
    });
    groups.get(key).files.push(p);
  }

  preview.append(el("h3", { textContent: `Hargreaves Lansdown export${parsed.length === 1 ? "" : "s"}: ${parsed.length} fund${parsed.length === 1 ? "" : "s"}` }));

  // Accounts
  const ownerList = el("datalist", { id: "hl-owners" }, ...owners.map(o => el("option", { value: o })));
  preview.append(ownerList, el("p", { className: "muted", textContent:
    "Which of your accounts is each one? Choose an existing account, or create it (owner needed)." }));
  const accTable = el("table", { className: "data" });
  const ah = accTable.createTHead().insertRow();
  for (const t of ["In the file", "Your account", "Name", "Owner", "Type"]) ah.append(el("th", { textContent: t }));
  const ab = accTable.createTBody();
  for (const g of groups.values()) {
    const r = ab.insertRow();
    r.insertCell().textContent = g.label + (clients.size > 1 && g.clientKey ? ` (client no. ending ${g.clientKey.slice(-3)})` : "");
    const sel = el("select", {}, el("option", { value: "new", textContent: "Create a new account" }),
      ...invest.map(a => el("option", { value: String(a.id), textContent: `${a.name} (${a.owner})` })));
    const remembered = invest.find(a => a.id === hlMap()[g.memoKey]);
    const match = remembered || (clients.size === 1 && invest.find(a => a.name.toLowerCase() === g.label.toLowerCase()));
    if (match) sel.value = String(match.id);
    const name = el("input", { value: g.label });
    name.oninput = () => { name.dataset.edited = "1"; };
    const owner = el("input", { placeholder: "e.g. Alex" });
    // With two people's exports, suggest names that tell their accounts apart.
    owner.oninput = () => {
      if (clients.size > 1 && !name.dataset.edited) name.value = owner.value.trim() ? `${owner.value.trim()}'s ${g.label}` : g.label;
    };
    owner.setAttribute("list", "hl-owners");
    const type = el("input", { value: accountTypeFromHL(g.label) });
    r.insertCell().append(sel);
    r.insertCell().append(name); r.insertCell().append(owner); r.insertCell().append(type);
    const sync = () => [name, owner, type].forEach(i => { i.disabled = sel.value !== "new"; });
    sel.onchange = sync; sync();
    Object.assign(g, { sel, name, owner, type });
  }
  preview.append(el("div", { className: "table-wrap" }, accTable));

  // Funds
  const fundTable = el("table", { className: "data" });
  const fh = fundTable.createTHead().insertRow();
  for (const t of ["Fund in the file", "Account", "Fund", "Buys", "Sells", "Skipped"]) fh.append(el("th", { textContent: t }));
  const fb = fundTable.createTBody();
  const problems = [];
  for (const p of parsed) {
    const r = fb.insertRow();
    r.insertCell().textContent = p.fundName || p.file;
    r.insertCell().textContent = p.accountLabel;
    const sel = el("select", {}, el("option", { value: "", textContent: "Choose the fund…" }),
      ...fl.map(f => el("option", { value: f.isin, textContent: `${f.label || f.name} · ${f.isin}` })));
    const cands = p.isinCandidates || [];
    const known = cands.find(i => fl.some(f => f.isin === i));
    if (known) sel.value = known;
    else if (cands.length && runMode === "server") {
      sel.append(el("option", { value: `add:${cands.join("|")}`,
        textContent: `Add ${cands.join(" or ")} (from the file name, whichever FT lists) and download its prices` }));
      sel.value = `add:${cands.join("|")}`;
    } else if (cands.length) {
      problems.push({ file: p.fundName, line: "–", message:
        `This fund's ISIN is likely ${cands.join(" (UK fund) or ")} (Irish fund), and neither is in the price list. ` +
        "Add the right one to the FUND_ISINS setting, run the Publish dashboard workflow, then import again." });
    }
    r.insertCell().append(sel);
    r.insertCell().textContent = p.rows.filter(x => x.action === "buy").length;
    r.insertCell().textContent = p.rows.filter(x => x.action === "sell").length;
    r.insertCell().textContent = p.skipped.length || "";
    p.fundSel = sel;
    for (const q of p.problems) problems.push({ file: p.fundName, ...q });
  }
  preview.append(el("div", { className: "table-wrap" }, fundTable));
  const skippedTotal = parsed.reduce((n, p) => n + p.skipped.length, 0);
  if (skippedTotal) preview.append(el("p", { className: "muted", textContent:
    `${skippedTotal} entr${skippedTotal === 1 ? "y" : "ies"} such as corporate actions (Corp.A) don't change how many units you hold, so they're left out.` }));
  if (problems.length) {
    const t = el("table", { className: "data" });
    const h = t.createTHead().insertRow();
    for (const x of ["Fund", "Row", "Problem"]) h.append(el("th", { textContent: x }));
    const b = t.createTBody();
    for (const q of problems) { const r = b.insertRow(); r.insertCell().textContent = q.file; r.insertCell().textContent = q.line; r.insertCell().textContent = q.message; }
    preview.append(el("h3", { textContent: "Problems" }), el("div", { className: "table-wrap" }, t));
  }

  const total = parsed.reduce((n, p) => n + p.rows.length, 0);
  if (!total) return;
  const go = el("button", { type: "button", className: "btn primary", textContent: `Add ${total} transaction${total === 1 ? "" : "s"}` });
  const cancel = el("button", { type: "button", className: "btn", textContent: "Cancel" });
  cancel.onclick = () => { preview.textContent = ""; msg(""); };
  preview.append(el("div", { className: "buttons" }, go, cancel));

  go.onclick = async () => {
    // Check the choices first, so nothing is half added.
    for (const g of groups.values()) {
      if (g.sel.value === "new" && (!g.name.value.trim() || !g.owner.value.trim() || !g.type.value.trim())) {
        msg(`Give "${g.label}" a name, owner and type, or choose an existing account.`, "error"); g.owner.focus(); return;
      }
    }
    const ready = parsed.filter(p => p.rows.length && p.fundSel.value);
    const unchosen = parsed.filter(p => p.rows.length && !p.fundSel.value);
    go.disabled = cancel.disabled = true;
    let added = 0, skipped = 0;
    try {
      for (const p of ready) {
        if (p.fundSel.value.startsWith("add:")) {
          // Try each possible ISIN (UK, then Irish) until FT recognises one.
          let isin = null;
          for (const c of p.fundSel.value.slice(4).split("|")) {
            msg(`Looking up ${c} and downloading its prices…`);
            try { await api("POST", "funds", { isin: c }); isin = c; break; } catch { /* try the next one */ }
          }
          if (!isin) throw new Error(`FT doesn't list ${p.fundSel.value.slice(4).replace("|", " or ")} for ${p.fundName}; choose its fund by hand`);
          // Now it's a known fund, so a retry doesn't add it again.
          p.fundSel.append(el("option", { value: isin, textContent: isin }));
          p.fundSel.value = isin;
        }
      }
      for (const g of groups.values()) {
        if (g.sel.value !== "new" || !g.files.some(p => ready.includes(p))) continue;
        msg(`Creating account ${g.name.value.trim()}…`);
        const { id } = await api("POST", "accounts", {
          kind: "invest", name: g.name.value.trim(), owner: g.owner.value.trim(),
          provider: "Hargreaves Lansdown", account_type: g.type.value.trim(),
        });
        g.sel.append(el("option", { value: String(id), textContent: g.name.value.trim() }));
        g.sel.value = String(id);
        g.sel.onchange();
      }
      for (const g of groups.values()) if (g.sel.value !== "new") hlRemember(g.memoKey, Number(g.sel.value));
      const existing = await api("GET", "transactions");
      for (const p of ready) {
        const g = groups.get(`${p.accountLabel}|${p.clientKey}`);
        const accountId = Number(g.sel.value), isin = p.fundSel.value;
        for (const r of p.rows) {
          const dup = existing.some(t => t.account_id === accountId && t.isin === isin && (
            (r.ref && (t.notes || "").includes(r.ref)) ||
            (t.date === r.date && t.action === r.action && Math.abs(t.units - r.units) < 1e-6)));
          if (dup) { skipped++; continue; }
          await api("POST", "transactions", {
            date: r.date, account_id: accountId, isin, action: r.action,
            units: r.units, amount_gbp: r.amount_gbp, notes: r.notes,
          });
          added++;
        }
      }
      preview.textContent = "";
      msg(`Done: added ${added} transaction${added === 1 ? "" : "s"}` +
        (skipped ? `, skipped ${skipped} already saved` : "") +
        (unchosen.length ? `. Not added, as no fund was chosen: ${unchosen.map(p => p.fundName).join(", ")}` : "") +
        ". Open the Dashboard to see them.", unchosen.length ? "error" : "ok");
    } catch (e) {
      msg(`Stopped after adding ${added}: ${e.message}. Import the files again to finish: rows already added are skipped.`, "error");
      go.disabled = cancel.disabled = false;
    }
  };
}

function showPlan(kind, plan, preview) {
  preview.textContent = "";
  const usedNew = plan.newAccounts.filter(a => plan.rows.some(r => r.accountKey === a.name.toLowerCase()));
  const fundsToAdd = runMode === "server" ? plan.missingFunds.filter(i => plan.rows.some(r => r.isin === i)) : [];
  const plural = n => `${n} ${kind === "transactions"
    ? (n === 1 ? "transaction" : "transactions")
    : (n === 1 ? "savings entry" : "savings entries")}`;

  const list = el("ul");
  list.append(el("li", { textContent: `${plural(plan.rows.length)} ready to add` }));
  if (usedNew.length) list.append(el("li", { textContent:
    `${usedNew.length} new account${usedNew.length === 1 ? "" : "s"}: ` +
    usedNew.map(a => `${a.name} (${a.owner}, ${a.account_type}${a.provider ? ", " + a.provider : ""})`).join("; ") }));
  if (fundsToAdd.length) list.append(el("li", { textContent:
    `${fundsToAdd.length} new fund${fundsToAdd.length === 1 ? "" : "s"}, with price history downloaded: ${fundsToAdd.join(", ")}` }));
  if (plan.duplicates) list.append(el("li", { textContent: `${plan.duplicates} row${plan.duplicates === 1 ? "" : "s"} skipped: already saved, or repeated in the file` }));
  if (plan.problems.length) list.append(el("li", { textContent: `${plan.problems.length} row${plan.problems.length === 1 ? "" : "s"} with problems, listed below, which won't be added` }));
  preview.append(el("h3", { textContent: "Preview" }), list);

  if (plan.problems.length) {
    const t = el("table", { className: "data" });
    const h = t.createTHead().insertRow();
    h.append(el("th", { textContent: "Row" }), el("th", { textContent: "Problem" }));
    const b = t.createTBody();
    for (const p of plan.problems.slice(0, 200)) {
      const r = b.insertRow();
      r.insertCell().textContent = p.line;
      r.insertCell().textContent = p.message;
    }
    preview.append(el("div", { className: "table-wrap" }, t));
  }

  if (!plan.rows.length) return;
  const go = el("button", { type: "button", className: "btn primary", textContent: `Add ${plural(plan.rows.length)}` });
  const cancel = el("button", { type: "button", className: "btn", textContent: "Cancel" });
  cancel.onclick = () => { preview.textContent = ""; msg(""); };
  preview.append(el("div", { className: "buttons" }, go, cancel));

  go.onclick = async () => {
    go.disabled = cancel.disabled = true;
    let done = 0;
    try {
      for (const isin of fundsToAdd) {
        msg(`Adding fund ${isin} and downloading its prices…`);
        await api("POST", "funds", { isin });
      }
      const ids = new Map();
      for (const a of usedNew) {
        msg(`Creating account ${a.name}…`);
        const { isNew, ...body } = a;
        ids.set(a.name.toLowerCase(), (await api("POST", "accounts", body)).id);
      }
      for (const r of plan.rows) {
        const { accountKey, ...body } = r;
        body.account_id = r.account_id ?? ids.get(accountKey);
        await api("POST", kind, body);
        if (++done % 25 === 0) msg(`Added ${done} of ${plan.rows.length}…`);
      }
      preview.textContent = "";
      msg(`Done: added ${plural(done)}${usedNew.length ? ` and ${usedNew.length} account${usedNew.length === 1 ? "" : "s"}` : ""}. ` +
        "Open the Dashboard to see them.", "ok");
    } catch (e) {
      msg(`Stopped after ${done} of ${plan.rows.length}: ${e.message}. ` +
        "Fix the file and import it again: rows already added will be skipped.", "error");
      go.disabled = cancel.disabled = false;
    }
  };
}

function buildBackup() {
  document.getElementById("form-title").textContent = "Backup";
  const help = document.getElementById("form-help");
  const form = document.getElementById("form");
  form.textContent = "";
  form.classList.remove("hidden");
  form.onsubmit = ev => ev.preventDefault();
  msg("");
  help.textContent = runMode === "browser"
    ? "Your accounts and entries are saved in this browser only. Nothing is uploaded. Download a backup now and then, " +
      "and use it to move your entries to another device or browser: open the dashboard there and restore the file."
    : "Your data is in data/tracker.db on this computer. Copy that file to back it up. " +
      "You can also download your entries as a backup file, which can be restored into the hosted dashboard.";

  const dl = document.createElement("button");
  dl.type = "button"; dl.className = "btn primary"; dl.textContent = "Download backup";
  dl.onclick = async () => {
    try {
      let backup;
      if (runMode === "browser") backup = (await import("./local-api.js")).exportBackup();
      else {
        const [acc, tx, sav, fl] = await Promise.all(["accounts", "transactions", "savings", "funds"].map(x => api("GET", x)));
        backup = { format: "fund-tracker-backup", version: 1, exported_at: new Date().toISOString(),
          accounts: acc, transactions: tx, savings: sav,
          fund_labels: Object.fromEntries(fl.filter(f => f.label).map(f => [f.isin, f.label])) };
      }
      const blob = new Blob([JSON.stringify(backup, null, 1)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `fund-tracker-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      msg("Backup downloaded. Keep it somewhere safe, as it lists your holdings.", "ok");
    } catch (e) { msg(e.message, "error"); }
  };
  const wrap = document.createElement("div");
  wrap.className = "buttons";
  wrap.appendChild(dl);

  if (runMode === "browser") {
    const pick = document.createElement("input");
    pick.type = "file"; pick.accept = "application/json,.json"; pick.className = "hidden";
    const restore = document.createElement("button");
    restore.type = "button"; restore.className = "btn"; restore.textContent = "Restore from a backup file…";
    restore.onclick = () => pick.click();
    pick.onchange = async () => {
      const file = pick.files[0];
      pick.value = "";
      if (!file) return;
      if (!confirm("Replace everything saved in this browser with the backup? This can't be undone.")) return;
      try {
        const local = await import("./local-api.js");
        const counts = local.importBackup(JSON.parse(await file.text()));
        msg(`Restored ${counts.accounts} accounts, ${counts.transactions} transactions and ${counts.savings} savings entries.`, "ok");
      } catch (e) { msg(e instanceof SyntaxError ? "That file isn't valid JSON." : e.message, "error"); }
    };
    wrap.append(restore, pick);
  }
  form.appendChild(wrap);
}

async function refresh() {
  if (TABS[tab].custom) { buildForm(); return; }
  [accounts, funds] = await Promise.all([api("GET", "accounts"), api("GET", "funds")]);
  rows = tab === "accounts" ? accounts : tab === "funds" ? funds : await api("GET", TABS[tab].url);
  buildForm();
  buildFilters();
  buildList();
}

async function show() { runMode = await mode(); buildTabs(); refresh(); }
window.addEventListener("hashchange", () => {
  const h = location.hash.slice(1);
  if (h in TABS && h !== tab) { tab = h; editing = null; show(); }
});
show();
