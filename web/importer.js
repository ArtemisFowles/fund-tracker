// CSV import: read a spreadsheet of fund transactions or savings entries,
// check every row, show a preview, then add the good rows.
//
// Accounts are matched by name. A name that doesn't exist yet becomes a new
// account, using the owner, platform/bank and account type on that row.
// Rows that exactly match an entry already saved are skipped, so the same
// file can be imported twice without doubling up.

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------
export const TEMPLATES = {
  transactions: {
    file: "fund-transactions-template.csv",
    header: ["date", "account", "owner", "platform", "account_type", "isin", "action", "units", "amount_gbp", "notes"],
    examples: [
      ["2024-04-08", "Stocks & Shares ISA", "Alex", "Example Platform", "ISA", "GB00BD3RZ582", "buy", "52.3184", "10000.00", "Monthly saving"],
      ["2024-05-08", "Stocks & Shares ISA", "Alex", "Example Platform", "ISA", "GB00BD3RZ582", "buy", "12.1050", "", "Amount left blank: units × price is used"],
      ["2025-01-15", "Stocks & Shares ISA", "Alex", "Example Platform", "ISA", "GB00BD3RZ582", "sell", "10", "2150.40", ""],
    ],
  },
  savings: {
    file: "savings-entries-template.csv",
    header: ["date", "account", "owner", "bank", "account_type", "entry", "amount_gbp", "interest_rate", "maturity_date", "notes"],
    examples: [
      ["2024-04-01", "Easy saver", "Alex", "Example Bank", "Easy access", "balance", "5000.00", "3.5", "", "Opening balance"],
      ["2024-06-01", "Easy saver", "Alex", "Example Bank", "Easy access", "deposit", "250.00", "", "", ""],
      ["2025-01-10", "1 year bond", "Sam", "Example Bank", "Fixed term", "deposit", "10000.00", "4.6", "2026-01-10", ""],
    ],
  },
};

const csvCell = v => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
export function templateCsv(kind) {
  const t = TEMPLATES[kind];
  return [t.header, ...t.examples].map(r => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

// ---------------------------------------------------------------------------
// CSV parsing (quotes, commas and new lines inside quotes, BOM, ; or tab)
// ---------------------------------------------------------------------------
export function parseCsv(text) {
  text = text.replace(/^﻿/, "");
  const firstLine = text.split(/\r?\n/, 1)[0];
  const delim = [",", ";", "\t"].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === delim) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim() !== ""));
}

// ---------------------------------------------------------------------------
// Reading values the way spreadsheets write them
// ---------------------------------------------------------------------------
const ALIASES = {
  date: ["date", "trade date", "transaction date"],
  account: ["account", "account name"],
  owner: ["owner", "person", "name of owner"],
  provider: ["platform", "bank", "provider", "bank or platform"],
  account_type: ["account type", "account_type", "type"],
  isin: ["isin", "fund", "fund isin"],
  action: ["action", "buy or sell", "buy/sell", "side"],
  units: ["units", "quantity", "qty", "units bought or sold"],
  amount_gbp: ["amount", "amount_gbp", "amount £", "amount (£)", "amount gbp", "value", "value £", "value (£)", "cost", "consideration"],
  entry: ["entry", "entry type", "entry_type"],
  interest_rate: ["interest rate", "interest_rate", "rate", "rate %", "aer"],
  maturity_date: ["maturity date", "maturity_date", "matures", "maturity"],
  notes: ["notes", "note", "comment", "description"],
};
const norm = h => h.trim().toLowerCase().replace(/_/g, " ").replace(/\s+/g, " ");

function columnMap(header) {
  const map = {};
  header.forEach((h, i) => {
    const n = norm(h);
    for (const [key, names] of Object.entries(ALIASES)) {
      if (map[key] == null && names.map(norm).includes(n)) map[key] = i;
    }
  });
  return map;
}

const pad = n => String(n).padStart(2, "0");
export function readDate(v) {
  v = (v || "").trim();
  let y, m, d, mt;
  if ((mt = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) [, y, m, d] = mt;
  else if ((mt = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/))) {
    [, d, m, y] = mt;               // UK order: day/month/year
    if (y.length === 2) y = `20${y}`;
  } else if ((mt = v.match(/^(\d{1,2}) ([A-Za-z]{3,9}) (\d{4})$/))) {
    const i = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(mt[2].slice(0, 3).toLowerCase());
    if (i < 0) return null;
    [d, m, y] = [mt[1], i + 1, mt[3]];
  } else return null;
  const iso = `${y}-${pad(m)}-${pad(d)}`;
  const t = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== iso ? null : iso;
}

export function readNumber(v) {
  v = (v || "").trim().replace(/[£,\s%]/g, "");
  if (v === "" || v === "-") return null;
  const neg = /^\(.*\)$/.test(v);
  const n = Number(v.replace(/[()]/g, ""));
  return Number.isFinite(n) ? (neg ? -n : n) : NaN;
}

function readAction(v) {
  v = (v || "").trim().toLowerCase();
  if (["buy", "b", "bought", "purchase", "purchased"].includes(v)) return "buy";
  if (["sell", "s", "sold", "sale"].includes(v)) return "sell";
  return null;
}
function readEntry(v) {
  v = (v || "").trim().toLowerCase();
  if (["balance", "balance update", "bal"].includes(v)) return "balance";
  if (["deposit", "paid in", "in", "payment in"].includes(v)) return "deposit";
  if (["withdrawal", "withdraw", "paid out", "out", "payment out"].includes(v)) return "withdrawal";
  return null;
}

// ---------------------------------------------------------------------------
// Checking a file against what is already saved
// ---------------------------------------------------------------------------
const sameNum = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(a - b) < 1e-6);

/**
 * kind: "transactions" | "savings"
 * existing: { accounts, funds, transactions?, savings? } from the API
 * Returns { rows: [...good], newAccounts: [...], problems: [{line, message}], duplicates, missingFunds }
 */
export function planImport(kind, text, existing) {
  const table = parseCsv(text);
  if (table.length < 2) return { error: "The file has no rows under the header." };
  const cols = columnMap(table[0]);
  const required = kind === "transactions"
    ? ["date", "account", "isin", "action", "units"]
    : ["date", "account", "entry", "amount_gbp"];
  const missing = required.filter(k => cols[k] == null);
  if (missing.length) {
    return { error: `The header row is missing: ${missing.join(", ")}. Start from the template to get the column names right.` };
  }
  const wantKind = kind === "transactions" ? "invest" : "savings";
  const accByName = new Map(existing.accounts.map(a => [a.name.trim().toLowerCase(), a]));
  const fundIsins = new Set(existing.funds.map(f => f.isin));
  const newAccounts = new Map();
  const rows = [], problems = [], missingFunds = new Set();
  let duplicates = 0;
  const seen = new Set();
  const cell = (r, k) => (cols[k] == null ? "" : (r[cols[k]] ?? "").trim());

  table.slice(1).forEach((r, i) => {
    const line = i + 2;
    const errs = [];
    const date = readDate(cell(r, "date"));
    if (!date) errs.push(`date "${cell(r, "date")}" isn't a date (use 2024-04-08 or 08/04/2024)`);

    const accName = cell(r, "account");
    let account = accByName.get(accName.toLowerCase()) || newAccounts.get(accName.toLowerCase());
    if (!accName) errs.push("account is empty");
    else if (account && account.kind !== wantKind) {
      errs.push(`"${accName}" is a ${account.kind === "invest" ? "fund" : "savings"} account`);
    } else if (!account) {
      const owner = cell(r, "owner"), type = cell(r, "account_type");
      if (!owner || !type) errs.push(`"${accName}" is a new account, so the row needs an owner and an account type`);
      else {
        const rate = kind === "savings" ? readNumber(cell(r, "interest_rate")) : null;
        account = {
          name: accName, owner, provider: cell(r, "provider") || null, account_type: type, kind: wantKind,
          interest_rate: Number.isNaN(rate) ? null : rate,
          maturity_date: kind === "savings" ? readDate(cell(r, "maturity_date")) : null,
          isNew: true,
        };
        newAccounts.set(accName.toLowerCase(), account);
      }
    }

    let row;
    if (kind === "transactions") {
      const isin = cell(r, "isin").toUpperCase();
      const action = readAction(cell(r, "action"));
      const units = readNumber(cell(r, "units"));
      const amount = readNumber(cell(r, "amount_gbp"));
      if (!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(isin)) errs.push(`"${cell(r, "isin")}" isn't an ISIN`);
      else if (!fundIsins.has(isin)) missingFunds.add(isin);
      if (!action) errs.push(`action "${cell(r, "action")}" should be buy or sell`);
      if (units == null || Number.isNaN(units) || units === 0) errs.push("units must be a number");
      if (Number.isNaN(amount)) errs.push("amount must be a number or blank");
      row = {
        date, isin, action: action || (units < 0 ? "sell" : "buy"),
        units: units == null || Number.isNaN(units) ? null : Math.abs(units),
        amount_gbp: amount == null || Number.isNaN(amount) ? null : Math.abs(amount),
        notes: cell(r, "notes") || null,
      };
    } else {
      const entry = readEntry(cell(r, "entry"));
      const amount = readNumber(cell(r, "amount_gbp"));
      if (!entry) errs.push(`entry "${cell(r, "entry")}" should be balance, deposit or withdrawal`);
      if (amount == null || Number.isNaN(amount) || amount < 0) errs.push("amount must be a number of 0 or more");
      row = { date, entry_type: entry, amount_gbp: Number.isFinite(amount) ? amount : null, notes: cell(r, "notes") || null };
    }

    if (errs.length) { problems.push({ line, message: errs.join("; ") }); return; }
    row.accountKey = accName.toLowerCase();
    row.account_id = account.isNew ? null : account.id;

    // Skip rows already saved, and repeats within the file.
    const key = kind === "transactions"
      ? [row.date, row.accountKey, row.isin, row.action, row.units].join("|")
      : [row.date, row.accountKey, row.entry_type, row.amount_gbp].join("|");
    const already = !account.isNew && (kind === "transactions"
      ? existing.transactions.some(t => t.account_id === account.id && t.date === row.date && t.isin === row.isin &&
          t.action === row.action && sameNum(t.units, row.units))
      : existing.savings.some(e => e.account_id === account.id && e.date === row.date &&
          e.entry_type === row.entry_type && sameNum(e.amount_gbp, row.amount_gbp)));
    if (already || seen.has(key)) { duplicates++; return; }
    seen.add(key);
    rows.push(row);
  });

  return { rows, newAccounts: [...newAccounts.values()], problems, duplicates, missingFunds: [...missingFunds] };
}

// ---------------------------------------------------------------------------
// Files: try UTF-8, fall back to Windows-1252 (Excel and HL exports use it)
// ---------------------------------------------------------------------------
export async function readFileText(file) {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder("windows-1252").decode(buf);
  }
}

// ---------------------------------------------------------------------------
// Hargreaves Lansdown "Security movements" export (one file per fund)
//
//   Security movements for:, <fund name> , , ,
//   Client Name: ... / Client Number: ...
//   <account name, e.g. HL Fund & Share Account or Stocks & Shares ISA>
//   DATE, TYPE, REFERENCE, UNIT COST (p), QUANTITY, TOTAL COST (£)
//   15/12/2025,Corp.A,E 01401754,0.00,0.0000,-109.94,
//   07/10/2025,Bought,B181368404,417.84,7235.5880,30233.18,
//
// The ISIN isn't in the file, but HL ends the file name with the fund's SEDOL.
// A UK fund's ISIN is GB00 + SEDOL + a check digit, and an Irish fund's is
// IE00 + SEDOL + a check digit, so both are tried. The client name is never
// read or kept; the client number is used only to tell apart two people's
// accounts of the same name, and is only ever kept as a one-way hash.
// ---------------------------------------------------------------------------
export function isinCheckDigit(body) {
  const digits = [...body.toUpperCase()].map(c => parseInt(c, 36)).join("");
  let total = 0;
  [...digits].reverse().forEach((d, i) => {
    const n = Number(d) * (i % 2 === 0 ? 2 : 1);
    total += Math.floor(n / 10) + (n % 10);
  });
  return String((10 - (total % 10)) % 10);
}
export function isinFromSedol(sedol, country = "GB") {
  const body = `${country}00${sedol.toUpperCase()}`;
  return body + isinCheckDigit(body);
}
export const isinsFromSedol = sedol => ["GB", "IE"].map(c => isinFromSedol(sedol, c));

export function isHLExport(text) {
  return /^\s*"?security movements for/i.test(text.replace(/^﻿/, ""));
}

export function accountTypeFromHL(label) {
  const l = label.toLowerCase();
  if (l.includes("lifetime")) return "Lifetime ISA";
  if (l.includes("junior")) return "Junior ISA";
  if (l.includes("isa")) return "ISA";
  if (l.includes("sipp")) return "SIPP";
  if (l.includes("fund & share") || l.includes("fund and share")) return "General account";
  return label;
}

export function parseHL(text, filename = "") {
  const table = parseCsv(text).map(r => r.map(c => c.trim()));
  const out = { fundName: "", sedol: null, isin: null, isinCandidates: [], accountLabel: "", clientKey: "", rows: [], skipped: [], problems: [] };
  out.fundName = (table[0] || []).slice(1).filter(Boolean).join(", ");
  const sedol = filename.match(/-([a-z0-9]{7})(?:\s*\(\d+\))?\.csv$/i);
  if (sedol) {
    out.sedol = sedol[1].toUpperCase();
    out.isinCandidates = isinsFromSedol(out.sedol);
    out.isin = out.isinCandidates[0];
  }

  let headerAt = -1;
  table.forEach((r, i) => {
    const first = r[0] || "";
    if (/^client number/i.test(first)) out.clientKey = first.replace(/\D/g, "");
    if (/^date$/i.test(first) && /type/i.test(r[1] || "")) headerAt = i;
  });
  if (headerAt < 0) { out.problems.push({ line: "–", message: "couldn't find the DATE, TYPE, … header row" }); return out; }
  // The account name is the last non-client line before the header.
  for (let i = headerAt - 1; i > 0; i--) {
    const first = table[i][0] || "";
    if (first && !/^client|^security movements/i.test(first)) { out.accountLabel = first; break; }
  }
  const h = table[headerAt].map(c => c.toLowerCase());
  const col = re => h.findIndex(c => re.test(c));
  const ci = { date: col(/^date/), type: col(/^type/), ref: col(/^ref/), qty: col(/^quantity|^qty/), total: col(/^total/) };
  if (ci.qty < 0 || ci.total < 0) { out.problems.push({ line: headerAt + 1, message: "the header has no QUANTITY or TOTAL COST column" }); return out; }

  for (let i = headerAt + 1; i < table.length; i++) {
    const r = table[i], line = i + 1;
    const type = r[ci.type] || "", ref = r[ci.ref] || "";
    const date = readDate(r[ci.date]);
    const qty = readNumber(r[ci.qty]);
    const total = readNumber(r[ci.total]);
    if (!date) { out.problems.push({ line, message: `date "${r[ci.date]}" isn't a date` }); continue; }
    if (qty == null || Number.isNaN(qty) || qty === 0) {
      out.skipped.push({ line, type, message: `${type || "entry"} on ${date} doesn't change the number of units` });
      continue;
    }
    let action = null;
    if (/^(bought|buy|purchase)|transfer in|trans(fer)?\.? ?in|re-?reg/i.test(type)) action = "buy";
    else if (/^(sold|sell|sale)|transfer out|trans(fer)?\.? ?out/i.test(type)) action = "sell";
    else if (qty < 0) action = "sell";
    if (!action) { out.problems.push({ line, message: `"${type}" on ${date} changes units by ${qty}; add it by hand on the Fund transactions tab` }); continue; }
    out.rows.push({
      date, action, units: Math.abs(qty),
      amount_gbp: total == null || Number.isNaN(total) ? null : Math.abs(total),
      ref, notes: `HL ${type}${ref ? " " + ref : ""}`,
    });
  }
  return out;
}
