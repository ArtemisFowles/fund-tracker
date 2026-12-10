"""Holdings maths, on a small in-memory database."""
import sqlite3
import sys
import unittest
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import db  # noqa: E402
import holdings  # noqa: E402

ISIN = "GB00B0CNH056"


def setup():
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.executescript(db.SCHEMA)
    conn.execute("INSERT INTO funds (isin, name, added_on) VALUES (?, 'Test fund', '2024-01-01')", (ISIN,))
    # Prices on weekdays only: Fri 5 Jan 2024 = £2, Mon 8 Jan = £3, Tue 9 Jan = £4
    for d, p in [("2024-01-05", 2.0), ("2024-01-08", 3.0), ("2024-01-09", 4.0)]:
        conn.execute("INSERT INTO prices VALUES (?, ?, ?, 'test', 'now')", (ISIN, d, p))
    conn.execute("INSERT INTO accounts (id, name, owner, account_type, kind) VALUES (1, 'ISA', 'Matt', 'ISA', 'invest')")
    conn.execute("INSERT INTO accounts (id, name, owner, account_type, kind) VALUES (2, 'Saver', 'Matt', 'Easy access', 'savings')")
    return conn


def series(data, hid):
    h = next(h for h in data["holdings"] if h["id"] == hid)
    return dict(zip(data["dates"], zip(h["value"], h["paid"])))


class FundTests(unittest.TestCase):
    def test_units_value_and_paid(self):
        conn = setup()
        # Buy on a Saturday: uses Friday's price carried forward.
        conn.execute("INSERT INTO transactions (date, account_id, isin, action, units) VALUES ('2024-01-06', 1, ?, 'buy', 10)", (ISIN,))
        # Sell 4 units on Tuesday at £4, logged with the actual amount received.
        conn.execute("INSERT INTO transactions (date, account_id, isin, action, units, amount_gbp) VALUES ('2024-01-09', 1, ?, 'sell', 4, 15.5)", (ISIN,))
        s = series(holdings.build(conn, date(2024, 1, 10)), f"f1:{ISIN}")
        self.assertEqual(s["2024-01-05"], (0, 0))
        self.assertEqual(s["2024-01-06"], (20.0, 20.0))   # 10 x £2
        self.assertEqual(s["2024-01-07"], (20.0, 20.0))   # Sunday: price carried forward
        self.assertEqual(s["2024-01-08"], (30.0, 20.0))   # 10 x £3
        self.assertEqual(s["2024-01-09"], (24.0, 4.5))    # 6 x £4; paid 20 - 15.5
        self.assertEqual(s["2024-01-10"], (24.0, 4.5))


class SavingsTests(unittest.TestCase):
    def add(self, conn, d, kind, amount):
        conn.execute("INSERT INTO savings_entries (date, account_id, entry_type, amount_gbp) VALUES (?, 2, ?, ?)", (d, kind, amount))

    def test_opening_balance_counts_as_paid_in(self):
        conn = setup()
        self.add(conn, "2024-01-05", "balance", 1000)
        self.add(conn, "2024-01-07", "deposit", 500)      # moves the balance
        self.add(conn, "2024-01-09", "balance", 1510)     # interest of £10
        s = series(holdings.build(conn, date(2024, 1, 10)), "s2")
        self.assertEqual(s["2024-01-05"], (1000, 1000))
        self.assertEqual(s["2024-01-07"], (1500, 1500))
        self.assertEqual(s["2024-01-08"], (1500, 1500))
        self.assertEqual(s["2024-01-10"], (1510, 1500))

    def test_deposit_then_withdrawal(self):
        conn = setup()
        self.add(conn, "2024-01-05", "deposit", 2000)
        self.add(conn, "2024-01-08", "withdrawal", 300)
        self.add(conn, "2024-01-08", "balance", 1705)     # same-day update already includes the withdrawal
        s = series(holdings.build(conn, date(2024, 1, 9)), "s2")
        self.assertEqual(s["2024-01-06"], (2000, 2000))
        self.assertEqual(s["2024-01-08"], (1705, 1700))
        self.assertEqual(s["2024-01-09"], (1705, 1700))


if __name__ == "__main__":
    unittest.main()
