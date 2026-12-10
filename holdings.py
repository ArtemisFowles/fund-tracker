"""Turn transactions, savings entries and prices into daily series.

Every series sits on one shared daily date axis, so the dashboard can add any
selection of them together instantly.

A "holding" is one fund in one investment account, or one savings account.
For each holding and each day we work out:

* value  - units held x that day's price, or the savings balance;
* paid   - net money paid in so far (money in minus money out).

Gain on any day is value - paid.

Rules
-----
Funds
    Units held is the running total of buys minus sells. Prices carry forward
    over weekends and holidays. Money paid in for a buy is amount_gbp if it was
    logged, otherwise units x that day's price; a sale takes the same off.
Savings
    A balance update sets the balance. Deposits and withdrawals logged after
    the latest balance update move the balance until the next update (one on
    the same day as an update is taken as already counted in it). Paid in is
    deposits minus withdrawals. If the account's first entry is a balance
    update, that opening balance counts as paid in.
"""

from __future__ import annotations

import sqlite3
from bisect import bisect_right
from collections import defaultdict
from datetime import date, timedelta

HISTORY_DAYS_IF_EMPTY = 366


def date_axis(conn: sqlite3.Connection, today: date) -> list[date]:
    starts = [
        r[0] for r in (
            conn.execute("SELECT MIN(date) FROM prices").fetchone(),
            conn.execute("SELECT MIN(date) FROM transactions").fetchone(),
            conn.execute("SELECT MIN(date) FROM savings_entries").fetchone(),
        ) if r[0]
    ]
    start = date.fromisoformat(min(starts)) if starts else today - timedelta(days=HISTORY_DAYS_IF_EMPTY)
    return [start + timedelta(days=i) for i in range((today - start).days + 1)]


def price_series(conn, isin: str, dates: list[date]) -> list[float | None]:
    """Daily prices on the axis, carried forward; None before the first known price."""
    rows = conn.execute(
        "SELECT date, price_gbp FROM prices WHERE isin = ? ORDER BY date", (isin,)
    ).fetchall()
    if not rows:
        return [None] * len(dates)
    known = [date.fromisoformat(r[0]) for r in rows]
    vals = [r[1] for r in rows]
    out = []
    for d in dates:
        i = bisect_right(known, d) - 1
        out.append(vals[i] if i >= 0 else None)
    return out


def price_on(prices: list[float | None], idx: int) -> float | None:
    """Price for a transaction: that day's, or the first one after if none yet."""
    if prices[idx] is not None:
        return prices[idx]
    for p in prices[idx:]:
        if p is not None:
            return p
    return None


def _index(dates: list[date]):
    start = dates[0]
    last = len(dates) - 1

    def idx(d: str) -> int:
        i = (date.fromisoformat(d) - start).days
        return min(max(i, 0), last)
    return idx


def fund_holdings(conn, dates, prices_by_isin):
    idx = _index(dates)
    n = len(dates)
    groups = defaultdict(list)
    for t in conn.execute(
        "SELECT date, account_id, isin, action, units, amount_gbp FROM transactions ORDER BY date, id"
    ):
        groups[(t["account_id"], t["isin"])].append(t)

    out = []
    for (account_id, isin), txs in groups.items():
        prices = prices_by_isin[isin]
        unit_delta = [0.0] * n
        paid_delta = [0.0] * n
        missing_price = False
        for t in txs:
            i = idx(t["date"])
            sign = 1 if t["action"] == "buy" else -1
            unit_delta[i] += sign * t["units"]
            cash = t["amount_gbp"]
            if cash is None:
                p = price_on(prices, i)
                if p is None:
                    missing_price = True
                    p = 0.0
                cash = t["units"] * p
            paid_delta[i] += sign * cash
        units = paid = 0.0
        value_s, paid_s, units_s = [], [], []
        for i in range(n):
            units += unit_delta[i]
            paid += paid_delta[i]
            p = prices[i] if prices[i] is not None else price_on(prices, i)
            value_s.append(round(units * (p or 0.0), 2))
            paid_s.append(round(paid, 2))
            units_s.append(round(units, 6))
        out.append({
            "id": f"f{account_id}:{isin}",
            "account_id": account_id,
            "isin": isin,
            "value": value_s,
            "paid": paid_s,
            "units_now": units_s[-1],
            "warning": "no price yet for this fund" if missing_price else None,
        })
    return out


def savings_holdings(conn, dates):
    idx = _index(dates)
    n = len(dates)
    groups = defaultdict(list)
    for e in conn.execute(
        "SELECT date, account_id, entry_type, amount_gbp FROM savings_entries ORDER BY date, id"
    ):
        groups[e["account_id"]].append(e)

    out = []
    for account_id, entries in groups.items():
        by_day = defaultdict(list)
        for e in entries:
            by_day[idx(e["date"])].append(e)
        opening_counts = entries[0]["entry_type"] == "balance"
        balance = paid = 0.0
        value_s, paid_s = [], []
        seen_any = False
        for i in range(n):
            day = by_day.get(i, [])
            if day:
                bal_updates = [e for e in day if e["entry_type"] == "balance"]
                flows = [e for e in day if e["entry_type"] != "balance"]
                net = sum(e["amount_gbp"] if e["entry_type"] == "deposit" else -e["amount_gbp"]
                          for e in flows)
                paid += net
                if bal_updates:
                    balance = bal_updates[-1]["amount_gbp"]
                    if not seen_any and opening_counts:
                        paid += balance - net  # opening balance counts as money in
                else:
                    balance += net
                seen_any = True
            value_s.append(round(balance, 2))
            paid_s.append(round(paid, 2))
        out.append({
            "id": f"s{account_id}",
            "account_id": account_id,
            "isin": None,
            "value": value_s,
            "paid": paid_s,
            "units_now": None,
            "warning": None,
        })
    return out


def build(conn: sqlite3.Connection, today: date | None = None) -> dict:
    today = today or date.today()
    dates = date_axis(conn, today)

    funds = [dict(r) for r in conn.execute(
        "SELECT isin, name, label, quote_currency FROM funds ORDER BY COALESCE(label, name)"
    )]
    prices_by_isin = {f["isin"]: price_series(conn, f["isin"], dates) for f in funds}
    for f in funds:
        last = conn.execute(
            "SELECT date, price_gbp FROM prices WHERE isin=? ORDER BY date DESC LIMIT 1",
            (f["isin"],),
        ).fetchone()
        f["latest_date"], f["latest_price"] = (last[0], last[1]) if last else (None, None)
        f["prices"] = prices_by_isin[f["isin"]]

    accounts = [dict(r) for r in conn.execute(
        "SELECT * FROM accounts ORDER BY owner, account_type, name"
    )]
    holdings = fund_holdings(conn, dates, prices_by_isin) + savings_holdings(conn, dates)

    return {
        "dates": [d.isoformat() for d in dates],
        "today": today.isoformat(),
        "accounts": accounts,
        "funds": funds,
        "holdings": holdings,
    }
