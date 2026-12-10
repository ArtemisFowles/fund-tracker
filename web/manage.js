// Accounts & entries page: one tab per kind of record, each with a form and a list.

const gbp2 = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", minimumFractionDigits: 2 });
const today = () => new Date().toISOString().slice(0, 10);

let accounts = [];
let funds = [];
const accName = id => accounts.find(a => a.id === id)?.name ?? `#${id}`;
const fundName = isin => { const f = funds.find(x => x.isin === isin); return f ? (f.label || f.name) : isin; };
const distinct = key => [...new Set(accounts.map(a => a[key]).filter(Boolean))].sort();

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || `failed (${res.status})`);
  return out;
}

// Field types: text, number, date, select (options fn), datalist (suggestions fn)
const TABS = {
  accounts: {
    title: "Accounts",
    help: "An account is somewhere money is held: an ISA or SIPP holding funds, or a savings account holding cash. " +
      "Use the same owner and account type names across banks so the dashboard can total them.",
    url: "/api/accounts",
    key: "id",
    fields: [
      { name: "kind", label: "Holds", type: "select", options: () => [["invest", "Funds (invested)"], ["savings", "Cash (savings)"]] },
      { name: "name", label: "Account name", type: "text", placeholder: "e.g. Matt's Stocks & Shares ISA" },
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
    url: "/api/transactions",
    key: "id",
    fields: [
      { name: "date", label: "Date", type: "date", default: today },
      { name: "account_id", label: "Account", type: "select", options: () => accounts.filter(a => a.kind === "invest").map(a => [a.id, `${a.name} (${a.owner})`]), number: true },
      { name: "isin", label: "Fund", type: "select", options: () => funds.map(f => [f.isin, `${f.label || f.name} · ${f.isin}`]) },
      { name: "action", label: "Buy or sell", type: "select", options: () => [["buy", "Buy"], ["sell", "Sell"]] },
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
    url: "/api/savings",
    key: "id",
    fields: [
      { name: "date", label: "Date", type: "date", default: today },
      { name: "account_id", label: "Account", type: "select", options: () => accounts.filter(a => a.kind === "savings").map(a => [a.id, `${a.name} (${a.owner})`]), number: true },
      { name: "entry_type", label: "Entry", type: "select", options: () => [["balance", "Balance update"], ["deposit", "Deposit"], ["withdrawal", "Withdrawal"]] },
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
    help: "Add a fund by its ISIN (on your Hargreaves Lansdown holdings page or contract note). " +
      "The price history downloads straight away, which takes a few seconds; after that the daily script keeps it up to date.",
    url: "/api/funds",
    key: "isin",
    fields: [
      { name: "isin", label: "ISIN", type: "text", placeholder: "e.g. GB00B0CNH056", lockOnEdit: true },
      { name: "label", label: "Short name (optional)", type: "text", required: false },
    ],
    columns: [
      ["Fund", f => f.label || f.name], ["ISIN", f => f.isin], ["Full name", f => f.name || ""],
      ["Prices", f => f.price_count, "num"], ["From", f => f.first_date || ""], ["Latest", f => f.latest_date || ""],
    ],
  },
};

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

function buildForm() {
  const t = TABS[tab];
  document.getElementById("form-title").textContent = editing ? `Edit: ${t.title.toLowerCase()}` : `Add: ${t.title.toLowerCase()}`;
  document.getElementById("form-help").textContent = t.help;
  const form = document.getElementById("form");
  form.textContent = "";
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
    const val = editing ? editing[f.name] : f.default?.();
    if (val != null) input.value = val;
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
    cancel.onclick = () => { editing = null; buildForm(); };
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
      editing = null;
      await refresh();
      msg(done, "ok");
    } catch (e) {
      msg(e.message, "error");
    } finally {
      save.disabled = false;
    }
  };
}

function buildList() {
  const t = TABS[tab];
  const table = document.getElementById("list");
  table.textContent = "";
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
  for (const row of rows) {
    const r = body.insertRow();
    for (const [, fn, cls] of t.columns) { const c = r.insertCell(); c.textContent = fn(row) ?? ""; if (cls) c.className = cls; }
    const c = r.insertCell();
    c.style.whiteSpace = "nowrap";
    const edit = document.createElement("button");
    edit.className = "btn small"; edit.textContent = "Edit";
    edit.onclick = () => { editing = row; buildForm(); window.scrollTo({ top: 0, behavior: "smooth" }); };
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

async function refresh() {
  [accounts, funds] = await Promise.all([api("GET", "/api/accounts"), api("GET", "/api/funds")]);
  rows = tab === "accounts" ? accounts : tab === "funds" ? funds : await api("GET", TABS[tab].url);
  buildForm();
  buildList();
}

function show() { buildTabs(); refresh(); }
window.addEventListener("hashchange", () => {
  const h = location.hash.slice(1);
  if (h in TABS && h !== tab) { tab = h; editing = null; show(); }
});
show();
