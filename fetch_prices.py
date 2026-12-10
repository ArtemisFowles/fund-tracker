#!/usr/bin/env python3
"""Daily fund price fetcher.

Reads the list of tracked funds (ISINs) from funds.csv, fetches prices from
Financial Times Markets and stores them, in pounds, in a local SQLite file.

* First run for a fund: downloads about six years of daily history.
* Later runs: fetches everything after the last stored date, so days missed
  while the computer was off are filled in automatically.
* Prices quoted in pence (GBX) are converted to pounds once, on the way in.
* Prices belong to the fund and are stored once per fund per day.

Standard library only: runs on any Python 3.9+ with nothing to install.

Usage:
    python fetch_prices.py                 # update every fund in funds.csv
    python fetch_prices.py --isin GB00B0CNH056   # update just one fund
    python fetch_prices.py --lookup GB00B0CNH056 # show what FT knows, store nothing
    python fetch_prices.py --status        # show what is stored
"""

from __future__ import annotations

import argparse
import csv
import html
import json
import logging
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_DB = HERE / "data" / "tracker.db"
DEFAULT_FUNDS = HERE / "funds.csv"
DEFAULT_LOG = HERE / "data" / "fetch_prices.log"

HISTORY_YEARS = 6
# FT returns several years in one response, but asking in chunks keeps each
# response small and means one bad chunk does not lose the rest.
CHUNK_DAYS = 366

FT_TEARSHEET = "https://markets.ft.com/data/funds/tearsheet/summary?s={isin}:{ccy}"
FT_HISTORY = (
    "https://markets.ft.com/data/equities/ajax/get-historical-prices"
    "?startDate={start}&endDate={end}&symbol={xid}"
)
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
)
ISIN_RE = re.compile(r"^[A-Z]{2}[A-Z0-9]{9}[0-9]$")

log = logging.getLogger("fetch_prices")


class FetchError(Exception):
    pass


# --------------------------------------------------------------------------
# Database
# --------------------------------------------------------------------------

SCHEMA = """
CREATE TABLE IF NOT EXISTS funds (
    isin            TEXT PRIMARY KEY,
    name            TEXT,
    label           TEXT,
    ft_xid          TEXT,
    quote_currency  TEXT,
    added_on        TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS prices (
    isin        TEXT NOT NULL REFERENCES funds(isin),
    date        TEXT NOT NULL,          -- YYYY-MM-DD
    price_gbp   REAL NOT NULL,          -- always pounds
    source      TEXT NOT NULL,
    fetched_at  TEXT NOT NULL,
    PRIMARY KEY (isin, date)
);
"""


def connect(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path)
    conn.executescript(SCHEMA)
    return conn


def upsert_fund(conn, isin, label=None, name=None, xid=None, ccy=None):
    conn.execute(
        """INSERT INTO funds (isin, label, name, ft_xid, quote_currency, added_on)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(isin) DO UPDATE SET
             label = COALESCE(excluded.label, funds.label),
             name = COALESCE(excluded.name, funds.name),
             ft_xid = COALESCE(excluded.ft_xid, funds.ft_xid),
             quote_currency = COALESCE(excluded.quote_currency, funds.quote_currency)""",
        (isin, label, name, xid, ccy, date.today().isoformat()),
    )


def get_fund(conn, isin):
    row = conn.execute(
        "SELECT isin, name, label, ft_xid, quote_currency FROM funds WHERE isin = ?",
        (isin,),
    ).fetchone()
    if not row:
        return None
    return dict(zip(("isin", "name", "label", "ft_xid", "quote_currency"), row))


def last_price_date(conn, isin) -> date | None:
    row = conn.execute("SELECT MAX(date) FROM prices WHERE isin = ?", (isin,)).fetchone()
    return date.fromisoformat(row[0]) if row and row[0] else None


def store_prices(conn, isin, prices: dict[date, float], source: str) -> int:
    """Insert prices (in pounds). Returns how many dates were new."""
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    before = conn.execute("SELECT COUNT(*) FROM prices WHERE isin = ?", (isin,)).fetchone()[0]
    conn.executemany(
        """INSERT INTO prices (isin, date, price_gbp, source, fetched_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(isin, date) DO UPDATE SET
             price_gbp = excluded.price_gbp, source = excluded.source,
             fetched_at = excluded.fetched_at""",
        [(isin, d.isoformat(), p, source, now) for d, p in sorted(prices.items())],
    )
    after = conn.execute("SELECT COUNT(*) FROM prices WHERE isin = ?", (isin,)).fetchone()[0]
    return after - before


# --------------------------------------------------------------------------
# HTTP
# --------------------------------------------------------------------------

def http_get(url: str, retries: int = 3, timeout: int = 30) -> str:
    last_err = None
    for attempt in range(1, retries + 1):
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read().decode("utf-8", errors="replace")
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            last_err = e
            if isinstance(e, urllib.error.HTTPError) and 400 <= e.code < 500 and e.code != 429:
                break  # not worth retrying
            if attempt < retries:
                time.sleep(2 ** attempt)
    raise FetchError(f"GET {url} failed: {last_err}")


# --------------------------------------------------------------------------
# FT parsing
# --------------------------------------------------------------------------

@dataclass
class FundInfo:
    isin: str
    name: str
    xid: str
    quote_currency: str  # GBX (pence) or GBP etc.


def parse_tearsheet(isin: str, page: str) -> FundInfo:
    """Pull the fund name, FT internal id and quote currency from a tearsheet."""
    text = html.unescape(page)
    xid = re.search(r'"xid"\s*:\s*"(\d+)"', text)
    if not xid:
        raise FetchError(f"{isin}: FT page has no fund id - is the ISIN right?")
    name = re.search(r'mod-tearsheet-overview__header__name[^"]*"\s*>([^<]+)<', text)
    ccy = re.search(r"Price \(([A-Z]{3})\)", text)
    return FundInfo(
        isin=isin,
        name=name.group(1).strip() if name else isin,
        xid=xid.group(1),
        quote_currency=ccy.group(1) if ccy else "GBP",
    )


def lookup_fund(isin: str) -> FundInfo:
    # FT symbols are ISIN:currency. UK funds are almost always ":GBP" even when
    # the price itself is shown in pence.
    for ccy in ("GBP", "GBX", "EUR", "USD"):
        try:
            page = http_get(FT_TEARSHEET.format(isin=isin, ccy=ccy))
        except FetchError:
            continue
        if '"xid"' in html.unescape(page):
            return parse_tearsheet(isin, page)
    raise FetchError(f"{isin}: not found on FT Markets")


_ROW_RE = re.compile(r"<tr>(.*?)</tr>", re.S)
_CELL_RE = re.compile(r"<td[^>]*>(.*?)</td>", re.S)
_LONG_DATE_RE = re.compile(r'mod-ui-hide-small-below">([^<]+)<')


def parse_history(payload: str) -> dict[date, float]:
    """Parse FT's historical-prices JSON into {date: close price as quoted}."""
    try:
        body = json.loads(payload)["html"]
    except (ValueError, KeyError) as e:
        raise FetchError(f"unexpected history response: {e}") from e
    out: dict[date, float] = {}
    for row in _ROW_RE.findall(body):
        cells = _CELL_RE.findall(row)
        if len(cells) < 5:
            continue
        m = _LONG_DATE_RE.search(cells[0])
        if not m:
            continue
        try:
            d = datetime.strptime(m.group(1).strip(), "%A, %B %d, %Y").date()
            close = float(re.sub(r"<[^>]+>", "", cells[4]).replace(",", "").strip())
        except ValueError:
            continue
        out[d] = close
    return out


def to_pounds(price: float, quote_currency: str) -> float:
    ccy = quote_currency.upper()
    if ccy in ("GBX", "GBP.", "GBPENCE"):
        return round(price / 100.0, 6)
    if ccy == "GBP":
        return price
    raise FetchError(f"price quoted in {quote_currency}; only GBP/GBX are handled")


def fetch_history(xid: str, start: date, end: date) -> dict[date, float]:
    out: dict[date, float] = {}
    chunk_start = start
    while chunk_start <= end:
        chunk_end = min(chunk_start + timedelta(days=CHUNK_DAYS - 1), end)
        url = FT_HISTORY.format(
            start=chunk_start.strftime("%Y/%m/%d"),
            end=chunk_end.strftime("%Y/%m/%d"),
            xid=xid,
        )
        out.update(parse_history(http_get(url)))
        chunk_start = chunk_end + timedelta(days=1)
    return {d: p for d, p in out.items() if start <= d <= end}


# --------------------------------------------------------------------------
# Main jobs
# --------------------------------------------------------------------------

def read_funds_file(path: Path) -> list[tuple[str, str | None]]:
    if not path.exists():
        raise SystemExit(
            f"No funds list at {path}. Copy funds.example.csv to funds.csv and edit it."
        )
    funds = []
    with path.open(newline="", encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            isin = (row.get("isin") or "").strip().upper()
            if not isin or isin.startswith("#"):
                continue
            if not ISIN_RE.match(isin):
                log.warning("skipping %r in %s: not a valid ISIN", isin, path.name)
                continue
            funds.append((isin, (row.get("label") or "").strip() or None))
    return funds


def update_fund(conn, isin: str, label: str | None, today: date) -> int:
    fund = get_fund(conn, isin)
    if not fund or not fund["ft_xid"]:
        info = lookup_fund(isin)
        upsert_fund(conn, isin, label, info.name, info.xid, info.quote_currency)
        conn.commit()
        fund = get_fund(conn, isin)
        log.info("%s: found on FT as %r (quoted in %s)", isin, info.name, info.quote_currency)
    elif label:
        upsert_fund(conn, isin, label)

    last = last_price_date(conn, isin)
    if last is None:
        start = today.replace(year=today.year - HISTORY_YEARS)
        log.info("%s: first run, downloading history from %s", isin, start)
    else:
        # Re-fetch a few days back in case FT revised a recent price.
        start = last - timedelta(days=5)
    raw = fetch_history(fund["ft_xid"], start, today)
    if not raw and last is None:
        raise FetchError(f"{isin}: FT returned no price history")
    prices = {d: to_pounds(p, fund["quote_currency"]) for d, p in raw.items()}
    added = store_prices(conn, isin, prices, source="ft")
    conn.commit()
    newest = max(prices) if prices else last
    log.info(
        "%s: %d new price(s); latest %s = £%.4f",
        isin, added, newest,
        conn.execute("SELECT price_gbp FROM prices WHERE isin=? AND date=?",
                     (isin, newest.isoformat())).fetchone()[0] if newest else float("nan"),
    )
    return added


def show_status(conn):
    rows = conn.execute(
        """SELECT f.isin, COALESCE(f.label, f.name), COUNT(p.date), MIN(p.date), MAX(p.date),
                  (SELECT price_gbp FROM prices WHERE isin=f.isin ORDER BY date DESC LIMIT 1)
           FROM funds f LEFT JOIN prices p ON p.isin = f.isin
           GROUP BY f.isin ORDER BY 2"""
    ).fetchall()
    if not rows:
        print("No funds stored yet.")
    for isin, name, n, first, last, price in rows:
        price_s = f"£{price:.4f}" if price is not None else "-"
        print(f"{isin}  {name}\n    {n} prices, {first} to {last}, latest {price_s}")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--db", type=Path, default=DEFAULT_DB, help="SQLite price store")
    ap.add_argument("--funds", type=Path, default=DEFAULT_FUNDS, help="CSV of ISINs to track")
    ap.add_argument("--log", type=Path, default=DEFAULT_LOG, help="log file")
    ap.add_argument("--isin", action="append", help="only update this ISIN (repeatable)")
    ap.add_argument("--lookup", metavar="ISIN", help="show FT's details for an ISIN and exit")
    ap.add_argument("--status", action="store_true", help="show what is stored and exit")
    args = ap.parse_args(argv)

    args.log.parent.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
        handlers=[logging.StreamHandler(sys.stdout),
                  logging.FileHandler(args.log, encoding="utf-8")],
    )

    if args.lookup:
        info = lookup_fund(args.lookup.strip().upper())
        print(f"{info.isin}: {info.name}\n  FT id {info.xid}, quoted in {info.quote_currency}")
        return 0

    conn = connect(args.db)
    if args.status:
        show_status(conn)
        return 0

    if args.isin:
        funds = [(i.strip().upper(), None) for i in args.isin]
    else:
        funds = read_funds_file(args.funds)
    if not funds:
        log.warning("no funds to update")
        return 0

    failures = 0
    today = date.today()
    for isin, label in funds:
        try:
            update_fund(conn, isin, label, today)
        except FetchError as e:
            failures += 1
            log.error("%s", e)
    log.info("done: %d fund(s), %d failed", len(funds), failures)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
