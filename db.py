"""Shared SQLite schema for the price script and the dashboard.

Everything lives in one local file, data/tracker.db by default.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_DB = HERE / "data" / "tracker.db"

SCHEMA = """
PRAGMA foreign_keys = ON;

-- Funds and their prices. A price belongs to the fund, stored once per day.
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

-- Accounts hold either funds (kind 'invest') or cash (kind 'savings').
CREATE TABLE IF NOT EXISTS accounts (
    id              INTEGER PRIMARY KEY,
    name            TEXT NOT NULL,
    owner           TEXT NOT NULL,      -- e.g. Matt
    provider        TEXT,               -- bank or platform, e.g. Hargreaves Lansdown
    account_type    TEXT NOT NULL,      -- e.g. ISA, SIPP, Easy access, Fixed term
    kind            TEXT NOT NULL CHECK (kind IN ('invest', 'savings')),
    interest_rate   REAL,               -- savings only, % a year
    maturity_date   TEXT,               -- fixed-term savings only
    closed_on       TEXT,
    notes           TEXT
);

-- Fund purchases and sales, in units.
CREATE TABLE IF NOT EXISTS transactions (
    id          INTEGER PRIMARY KEY,
    date        TEXT NOT NULL,
    account_id  INTEGER NOT NULL REFERENCES accounts(id),
    isin        TEXT NOT NULL REFERENCES funds(isin),
    action      TEXT NOT NULL CHECK (action IN ('buy', 'sell')),
    units       REAL NOT NULL CHECK (units > 0),
    amount_gbp  REAL,                   -- optional: what was actually paid or received
    notes       TEXT
);

-- Savings: balance updates carry forward; deposits and withdrawals are money in and out.
CREATE TABLE IF NOT EXISTS savings_entries (
    id          INTEGER PRIMARY KEY,
    date        TEXT NOT NULL,
    account_id  INTEGER NOT NULL REFERENCES accounts(id),
    entry_type  TEXT NOT NULL CHECK (entry_type IN ('balance', 'deposit', 'withdrawal')),
    amount_gbp  REAL NOT NULL CHECK (amount_gbp >= 0),
    notes       TEXT
);

CREATE INDEX IF NOT EXISTS ix_tx_account ON transactions(account_id);
CREATE INDEX IF NOT EXISTS ix_sav_account ON savings_entries(account_id);
"""


def connect(db_path: Path = DEFAULT_DB) -> sqlite3.Connection:
    db_path = Path(db_path)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA)
    return conn
