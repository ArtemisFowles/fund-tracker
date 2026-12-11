// Run with: node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import { matchDisposals, taxForYear, taxYearOf, isTaxable, computeCgt, ratesOn } from "../web/cgt.js";

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.01, `${msg}: ${a} != ${b}`);

test("pool uses average cost", () => {
  const { disposals, pool } = matchDisposals([
    { date: "2025-01-10", action: "buy", units: 1000, cash: 1000 },
    { date: "2025-03-10", action: "buy", units: 1000, cash: 2000 },
    { date: "2025-06-10", action: "sell", units: 500, cash: 1500 },
  ]);
  near(disposals[0].cost, 750, "cost"); near(disposals[0].gain, 750, "gain");
  near(pool.units, 1500, "units left"); near(pool.cost, 2250, "cost left");
});

test("a rebuy within 30 days is matched before the pool", () => {
  const { disposals, pool } = matchDisposals([
    { date: "2024-01-01", action: "buy", units: 100, cash: 100 },
    { date: "2025-05-01", action: "sell", units: 100, cash: 300 },
    { date: "2025-05-20", action: "buy", units: 100, cash: 280 },
  ]);
  near(disposals[0].cost, 280, "matched with the rebuy"); near(disposals[0].gain, 20, "gain");
  near(pool.units, 100, "units left"); near(pool.cost, 100, "original cost stays in the pool");
});

test("same-day buy is matched first", () => {
  const { disposals } = matchDisposals([
    { date: "2024-01-01", action: "buy", units: 100, cash: 100 },
    { date: "2025-05-01", action: "buy", units: 50, cash: 150 },
    { date: "2025-05-01", action: "sell", units: 50, cash: 160 },
  ]);
  near(disposals[0].gain, 10, "gain");
});

test("selling more than held is flagged", () => {
  const { disposals } = matchDisposals([
    { date: "2025-01-01", action: "buy", units: 10, cash: 10 },
    { date: "2025-02-01", action: "sell", units: 15, cash: 30 },
  ]);
  near(disposals[0].short, 5, "short");
});

test("tax: higher-rate and basic-rate payers", () => {
  near(taxForYear(2026, [{ date: "2026-06-01", gain: 10000 }], 60000).tax, 1680, "£7,000 at 24%");
  near(taxForYear(2026, [{ date: "2026-06-01", gain: 10000 }], 30000).tax, 1260, "£7,000 at 18%");
  // £45,000 income: band left 37,700 − 32,430 = 5,270 at 18%, 1,730 at 24%.
  near(taxForYear(2026, [{ date: "2026-06-01", gain: 10000 }], 45000).tax, 5270 * 0.18 + 1730 * 0.24, "split");
  near(taxForYear(2026, [{ date: "2026-06-01", gain: 2500 }], 60000).tax, 0, "under the allowance");
  near(taxForYear(2026, [{ date: "2026-06-01", gain: 10000 }], null).tax, 1680, "income unknown = higher rate");
});

test("losses: same year in full, brought forward only down to the allowance", () => {
  const a = taxForYear(2026, [{ date: "2026-06-01", gain: 10000 }, { date: "2026-07-01", gain: -4000 }], 60000);
  near(a.taxable, 3000, "net 6,000 less 3,000"); near(a.tax, 720, "tax");
  const b = taxForYear(2026, [{ date: "2026-06-01", gain: 5000 }], 60000, 10000);
  near(b.lossesUsed, 2000, "used"); near(b.lossesCF, 8000, "carried on"); near(b.tax, 0, "tax");
  const c = taxForYear(2026, [{ date: "2026-06-01", gain: -1500 }], 60000, 500);
  near(c.lossesCF, 2000, "new loss added");
});

test("tax years and rates", () => {
  assert.equal(taxYearOf("2026-04-05"), 2025);
  assert.equal(taxYearOf("2026-04-06"), 2026);
  assert.equal(ratesOn("2024-10-29").higher, 0.20);
  assert.equal(ratesOn("2024-10-30").higher, 0.24);
});

test("ISAs and pensions are excluded", () => {
  assert.equal(isTaxable({ kind: "invest", account_type: "General" }), true);
  assert.equal(isTaxable({ kind: "invest", account_type: "Stocks & Shares ISA" }), false);
  assert.equal(isTaxable({ kind: "invest", account_type: "SIPP" }), false);
  assert.equal(isTaxable({ kind: "invest", account_type: "Workplace pension" }), false);
  assert.equal(isTaxable({ kind: "savings", account_type: "Easy access" }), false);
});

test("computeCgt: per person, ISA ignored, if-sold figure", () => {
  const accounts = [
    { id: 1, owner: "Alex", kind: "invest", account_type: "General" },
    { id: 2, owner: "Alex", kind: "invest", account_type: "ISA" },
  ];
  const transactions = [
    { date: "2024-04-05", account_id: 1, isin: "X", action: "buy", units: 1000, amount_gbp: 1000 },
    { date: "2024-04-05", account_id: 2, isin: "X", action: "buy", units: 5000, amount_gbp: 5000 },
  ];
  const out = computeCgt({ accounts, transactions, priceOn: () => 1, priceNow: () => 11, incomes: { Alex: 60000 }, today: "2026-12-11" });
  const p = out.people[0];
  near(p.value, 11000, "value of the taxable account only"); near(p.unrealised, 10000, "gain");
  near(p.current.tax, 0, "nothing sold yet"); near(p.ifSold.tax, 1680, "if sold");
});
