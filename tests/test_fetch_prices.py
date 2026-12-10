"""Offline tests: no network needed. Run with: python -m unittest"""
import json
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import fetch_prices as fp  # noqa: E402


def ft_row(long_date, short_date, price):
    return (
        '<tr><td class="mod-ui-table__cell--text">'
        f'<span class="mod-ui-hide-small-below">{long_date}</span>'
        f'<span class="mod-ui-hide-medium-above">{short_date}</span></td>'
        f"<td>{price}</td><td>{price}</td><td>{price}</td><td>{price}</td>"
        '<td><span class="mod-ui-hide-small-below">0</span>'
        '<span class="mod-ui-hide-medium-above">0.00</span></td></tr>'
    )


HISTORY = json.dumps({"data": {}, "html": "".join([
    ft_row("Wednesday, December 09, 2026", "Wed, Dec 09, 2026", "553.70"),
    ft_row("Tuesday, December 08, 2026", "Tue, Dec 08, 2026", "1,554.90"),
])})

TEARSHEET = (
    '<h1 class="mod-tearsheet-overview__header__name mod-tearsheet-overview__header__name--large">'
    "Legal &amp; General Global 100 Index Trust I Class Accumulation</h1>"
    '<div data-mod-config="{&quot;xid&quot;:&quot;74137470&quot;}"></div>'
    "<span>Price (GBX)</span>"
)


class ParseTests(unittest.TestCase):
    def test_history(self):
        got = fp.parse_history(HISTORY)
        self.assertEqual(got, {date(2026, 12, 9): 553.70, date(2026, 12, 8): 1554.90})

    def test_history_bad_payload(self):
        with self.assertRaises(fp.FetchError):
            fp.parse_history("<html>blocked</html>")

    def test_tearsheet(self):
        info = fp.parse_tearsheet("GB00B0CNH056", TEARSHEET)
        self.assertEqual(info.xid, "74137470")
        self.assertEqual(info.quote_currency, "GBX")
        self.assertEqual(info.name, "Legal & General Global 100 Index Trust I Class Accumulation")

    def test_pence_to_pounds(self):
        self.assertAlmostEqual(fp.to_pounds(553.70, "GBX"), 5.537)
        self.assertEqual(fp.to_pounds(5.537, "GBP"), 5.537)
        with self.assertRaises(fp.FetchError):
            fp.to_pounds(10, "USD")


class StoreTests(unittest.TestCase):
    def test_store_is_idempotent(self):
        with tempfile.TemporaryDirectory() as tmp:
            conn = fp.connect(Path(tmp) / "t.db")
            fp.upsert_fund(conn, "GB00B0CNH056", "L&G", "name", "1", "GBX")
            prices = {date(2026, 12, 8): 5.5, date(2026, 12, 9): 5.6}
            self.assertEqual(fp.store_prices(conn, "GB00B0CNH056", prices, "ft"), 2)
            self.assertEqual(fp.store_prices(conn, "GB00B0CNH056", prices, "ft"), 0)
            self.assertEqual(fp.last_price_date(conn, "GB00B0CNH056"), date(2026, 12, 9))
            conn.close()

    def test_funds_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "funds.csv"
            p.write_text("isin,label\nGB00B0CNH056,L&G\nnot-an-isin,x\n\n", encoding="utf-8")
            self.assertEqual(fp.read_funds_file(p), [("GB00B0CNH056", "L&G")])


if __name__ == "__main__":
    unittest.main()
