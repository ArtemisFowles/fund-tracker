"""The hosted site build: one fund failing must not empty the dashboard."""
import json
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import fetch_prices  # noqa: E402
import publish_site  # noqa: E402

GOOD, BAD = "GB00BD3RZ582", "GB00B3X7QG63"


def fake_update(conn, isin, label, today):
    if isin == BAD:
        raise fetch_prices.FetchError(f"{isin}: not found on FT Markets")
    fetch_prices.upsert_fund(conn, isin, label, "Good fund", "1", "GBP")
    fetch_prices.store_prices(conn, isin, {date(2026, 12, 9): 2.5}, "ft")
    return 1


class BuildTests(unittest.TestCase):
    def run_build(self, previous=None):
        out = Path(tempfile.mkdtemp()) / "site"
        with mock.patch.object(fetch_prices, "update_fund", fake_update):
            result = publish_site.build([(GOOD, None), (BAD, "Mine")], out, date(2026, 12, 10), previous)
        return result, json.loads((out / "prices.json").read_text())

    def test_bad_fund_left_out_good_fund_published(self):
        result, prices = self.run_build()
        self.assertEqual(result, {"ok": [GOOD], "kept": [], "missing": [BAD]})
        self.assertEqual([f["isin"] for f in prices["funds"]], [GOOD])
        self.assertEqual(prices["problems"][0]["isin"], BAD)

    def test_bad_fund_keeps_previous_prices(self):
        previous = {BAD: {"isin": BAD, "name": "Old", "dates": ["2026-12-01"], "prices": [1.0]}}
        result, prices = self.run_build(previous)
        self.assertEqual(result["kept"], [BAD])
        kept = next(f for f in prices["funds"] if f["isin"] == BAD)
        self.assertEqual((kept["dates"], kept["label"]), (["2026-12-01"], "Mine"))
        self.assertIn("2026-12-01", prices["problems"][0]["message"])

    def test_asset_urls_are_versioned(self):
        out = Path(tempfile.mkdtemp())
        (out / "app.js").write_text('import { x } from "./api.js";\\nfetch("prices.json");', encoding="utf-8")
        (out / "api.js").write_text("", encoding="utf-8")
        publish_site.stamp_assets(out, "abc")
        text = (out / "app.js").read_text(encoding="utf-8")
        self.assertIn('"./api.js?v=abc"', text)
        self.assertIn('"prices.json"', text)


if __name__ == "__main__":
    unittest.main()
