// Capital gains tax estimate for funds held outside ISAs and pensions (UK).
//
// This is an estimate to help with planning, not tax advice. It follows the
// HMRC share-matching rules: a sale is matched first with units bought the
// same day, then with units bought in the next 30 days, and otherwise with
// the "Section 104 pool" (all other units of that fund, at their average
// cost). Pools are per person and per fund, across all of that person's
// taxable accounts.
//
// Not included (each would change the result; see the notes on the page):
//  * Notional distributions on accumulation units, which add to the cost
//    (so gains here can be overstated), and equalisation, which reduces it.
//  * Dealing costs, unless they are inside the amount you logged.
//  * Losses brought in from before the first transaction recorded here.

// Tax rules by tax year (the year it starts: 2026 means 6 Apr 2026 – 5 Apr 2027).
// aea: annual exempt amount; pa: personal allowance; band: basic-rate band.
const YEARS = {
  2019: { aea: 12000, pa: 12500, band: 37500 },
  2020: { aea: 12300, pa: 12500, band: 37500 },
  2021: { aea: 12300, pa: 12570, band: 37700 },
  2022: { aea: 12300, pa: 12570, band: 37700 },
  2023: { aea: 6000, pa: 12570, band: 37700 },
  2024: { aea: 3000, pa: 12570, band: 37700 },
};
const LATEST = { aea: 3000, pa: 12570, band: 37700 };   // 2025/26 onwards (frozen)
export function rulesFor(year) { return YEARS[year] || (year > 2024 ? LATEST : YEARS[2019]); }

// Rates for gains on funds and shares, by the date of the sale.
export function ratesOn(date) {
  return date < "2024-10-30" ? { basic: 0.10, higher: 0.20 } : { basic: 0.18, higher: 0.24 };
}

export function taxYearOf(date) {
  const y = Number(date.slice(0, 4));
  return date.slice(5) >= "04-06" ? y : y - 1;
}
export const taxYearLabel = y => `${y}/${String((y + 1) % 100).padStart(2, "0")}`;

// Accounts that pay CGT: anything that isn't an ISA or a pension.
const SHELTERED = /\b(isa|lisa|jisa|sipp|pension|ssas|lifetime|junior)\b/i;
export const isTaxable = account => account.kind === "invest" && !SHELTERED.test(account.account_type || "");

// ---------------------------------------------------------------------------
// Matching sales to purchases
// ---------------------------------------------------------------------------
const day = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 864e5;

/**
 * events: [{date, action: "buy"|"sell", units, cash}] for one person and one fund,
 * where cash is what was paid (buy) or received (sell).
 * Returns { disposals: [{date, units, proceeds, cost, gain, short}], pool: {units, cost} }.
 */
export function matchDisposals(events) {
  const sorted = [...events].sort((a, b) => a.date.localeCompare(b.date));
  // Same-day trades count as one buy and one sell.
  const byDay = new Map();
  for (const e of sorted) {
    if (!byDay.has(e.date)) byDay.set(e.date, { date: e.date, buyUnits: 0, buyCash: 0, sellUnits: 0, sellCash: 0 });
    const d = byDay.get(e.date);
    if (e.action === "buy") { d.buyUnits += e.units; d.buyCash += e.cash; }
    else { d.sellUnits += e.units; d.sellCash += e.cash; }
  }
  const days = [...byDay.values()];
  for (const d of days) { d.buyLeft = d.buyUnits; d.sellLeft = d.sellUnits; d.matchedCost = 0; }
  const unitCost = d => (d.buyUnits ? d.buyCash / d.buyUnits : 0);

  // 1. Same day, then 2. the next 30 days (earliest first).
  for (const d of days) {
    if (!d.sellLeft) continue;
    const same = Math.min(d.sellLeft, d.buyLeft);
    if (same > 0) { d.matchedCost += same * unitCost(d); d.sellLeft -= same; d.buyLeft -= same; }
    for (const b of days) {
      if (!d.sellLeft) break;
      const gap = day(b.date) - day(d.date);
      if (gap < 1 || gap > 30 || !b.buyLeft) continue;
      const n = Math.min(d.sellLeft, b.buyLeft);
      d.matchedCost += n * unitCost(b); d.sellLeft -= n; b.buyLeft -= n;
    }
  }

  // 3. The pool, in date order, with whatever wasn't matched above.
  const pool = { units: 0, cost: 0 };
  const disposals = [];
  for (const d of days) {
    if (d.buyLeft > 0) { pool.units += d.buyLeft; pool.cost += d.buyLeft * unitCost(d); }
    if (!d.sellUnits) continue;
    let cost = d.matchedCost, short = 0;
    if (d.sellLeft > 0) {
      const take = Math.min(d.sellLeft, pool.units);
      const share = pool.units > 0 ? take / pool.units : 0;
      const c = pool.cost * share;
      cost += c; pool.cost -= c; pool.units -= take;
      short = d.sellLeft - take;   // sold more than recorded as held
      if (pool.units < 1e-9) { pool.units = 0; pool.cost = 0; }
    }
    disposals.push({ date: d.date, units: d.sellUnits, proceeds: d.sellCash, cost, gain: d.sellCash - cost, short });
  }
  return { disposals, pool };
}

// ---------------------------------------------------------------------------
// Tax for one person and one tax year
// ---------------------------------------------------------------------------
/**
 * items: [{date, gain}] disposals in the year (gains positive, losses negative)
 * income: the person's taxable income before allowances (salary etc.), or null
 * lossesBF: unused losses brought forward from earlier years
 */
export function taxForYear(year, items, income, lossesBF = 0) {
  const r = rulesFor(year);
  const gains = items.filter(i => i.gain > 0).reduce((t, i) => t + i.gain, 0);
  const losses = 0 - items.filter(i => i.gain < 0).reduce((t, i) => t + i.gain, 0);
  const net = gains - losses;
  let lossesUsed = 0, lossesCF = lossesBF, taxable = 0;
  if (net > r.aea) {
    lossesUsed = Math.min(lossesBF, net - r.aea);   // brought-forward losses only take gains down to the allowance
    taxable = net - r.aea - lossesUsed;
    lossesCF = lossesBF - lossesUsed;
  } else if (net < 0) {
    lossesCF = lossesBF - net;
  }
  // Basic-rate band left after income (gains sit on top of income).
  let pa = r.pa;
  if (income != null && income > 100000) pa = Math.max(0, pa - (income - 100000) / 2);
  const bandLeft = income == null ? 0 : Math.max(0, r.band - Math.max(0, income - pa));
  // Spread the taxable amount over the year's gains so each uses its own date's rates.
  const positive = items.filter(i => i.gain > 0).sort((a, b) => a.date.localeCompare(b.date));
  let band = bandLeft, tax = 0;
  for (const i of positive) {
    const part = gains ? (taxable * i.gain) / gains : 0;
    const rates = ratesOn(i.date);
    const atBasic = Math.min(part, band);
    band -= atBasic;
    tax += atBasic * rates.basic + (part - atBasic) * rates.higher;
  }
  return {
    year, gains, losses, net, aea: r.aea, lossesBF, lossesUsed, lossesCF, taxable,
    tax: Math.round(tax * 100) / 100, bandLeft, allowanceLeft: Math.max(0, r.aea - Math.max(0, net)),
  };
}

// ---------------------------------------------------------------------------
// Everything, per person
// ---------------------------------------------------------------------------
/**
 * accounts, transactions: as saved
 * priceOn(isin, date): fund price in pounds on that date (or null)
 * priceNow(isin): latest price in pounds (or null)
 * incomes: { owner: annual taxable income } (missing = assume higher rate)
 * today: "YYYY-MM-DD"
 */
export function computeCgt({ accounts, transactions, priceOn, priceNow, incomes = {}, today }) {
  const taxableAcc = new Map(accounts.filter(isTaxable).map(a => [a.id, a]));
  const thisYear = taxYearOf(today);
  const people = new Map();
  const warnings = [];

  const groups = new Map();
  for (const t of transactions) {
    const a = taxableAcc.get(t.account_id);
    if (!a) continue;
    let cash = t.amount_gbp;
    if (cash == null) {
      const p = priceOn(t.isin, t.date);
      if (p == null) { warnings.push(`No price for ${t.isin} on ${t.date}, so that ${t.action} counts as £0.`); cash = 0; }
      else cash = t.units * p;
    }
    const k = `${a.owner}|${t.isin}`;
    if (!groups.has(k)) groups.set(k, { owner: a.owner, isin: t.isin, events: [] });
    groups.get(k).events.push({ date: t.date, action: t.action, units: t.units, cash });
  }

  for (const g of groups.values()) {
    if (!people.has(g.owner)) people.set(g.owner, { owner: g.owner, disposals: [], holdings: [] });
    const person = people.get(g.owner);
    const { disposals, pool } = matchDisposals(g.events);
    for (const d of disposals) {
      person.disposals.push({ ...d, isin: g.isin });
      if (d.short > 1e-6) warnings.push(`${g.owner}: a sale of ${g.isin} on ${d.date} is ${+d.short.toFixed(4)} units more than recorded as held, so part of its cost is missing.`);
    }
    if (pool.units > 1e-9) {
      const price = priceNow(g.isin);
      const value = price == null ? null : pool.units * price;
      person.holdings.push({ isin: g.isin, units: pool.units, cost: pool.cost, value, gain: value == null ? null : value - pool.cost });
      if (price == null) warnings.push(`No current price for ${g.isin}, so it's left out of the "if sold today" figures.`);
    }
  }

  const out = [];
  for (const person of people.values()) {
    const income = Number.isFinite(incomes[person.owner]) ? incomes[person.owner] : null;
    const years = [...new Set([...person.disposals.map(d => taxYearOf(d.date)), thisYear])].sort();
    let lossesBF = 0;
    const history = [];
    let current = null, ifSold = null;
    for (const y of years) {
      if (y > thisYear) continue;
      const items = person.disposals.filter(d => taxYearOf(d.date) === y).map(d => ({ date: d.date, gain: d.gain }));
      const res = taxForYear(y, items, income, lossesBF);
      if (y === thisYear) {
        current = res;
        const hypothetical = person.holdings.filter(h => h.gain != null).map(h => ({ date: today, gain: h.gain }));
        ifSold = taxForYear(y, [...items, ...hypothetical], income, lossesBF);
      }
      if (items.length) history.push(res);
      lossesBF = res.lossesCF;
    }
    const unrealised = person.holdings.reduce((t, h) => t + (h.gain || 0), 0);
    const r = ratesOn(today);
    out.push({
      owner: person.owner, income,
      rateNote: income == null ? `income not set: assumes ${Math.round(r.higher * 100)}%`
        : ifSold.bandLeft > 0 ? `basic-rate band left £${Math.round(ifSold.bandLeft).toLocaleString("en-GB")}, then ${Math.round(r.higher * 100)}%`
        : `higher rate: ${Math.round(r.higher * 100)}%`,
      holdings: person.holdings.sort((a, b) => (b.value || 0) - (a.value || 0)),
      value: person.holdings.reduce((t, h) => t + (h.value || 0), 0),
      cost: person.holdings.reduce((t, h) => t + h.cost, 0),
      unrealised,
      current, ifSold,
      extraTaxIfSold: Math.max(0, ifSold.tax - current.tax),
      history: history.reverse(),
      disposals: person.disposals.sort((a, b) => b.date.localeCompare(a.date)),
    });
  }
  out.sort((a, b) => a.owner.localeCompare(b.owner));
  return { people: out, taxYear: thisYear, warnings: [...new Set(warnings)], taxableAccounts: [...taxableAcc.values()] };
}
