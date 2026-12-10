#!/usr/bin/env python3
"""Build the static (GitHub Pages) version of the dashboard.

Fetches about six years of prices for each fund and writes a folder that any
static host can serve:

    _site/
      index.html, manage.html, *.js, style.css   (copied from web/)
      prices.json                                 (fund prices, in pounds)

The funds come from --funds or the FUND_ISINS environment variable: ISINs
separated by commas or new lines, each optionally followed by "=short name",
for example:

    FUND_ISINS="GB00BD3RZ582=Global All Cap, GB00B3X7QG63"

Only prices are published. Accounts, transactions and savings entries never
leave the browser of the person using the site.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import re
import shutil
import sys
import tempfile
from datetime import date, datetime, timezone
from pathlib import Path

import fetch_prices

HERE = Path(__file__).resolve().parent
WEB = HERE / "web"

log = logging.getLogger("publish_site")


def parse_funds(spec: str) -> list[tuple[str, str | None]]:
    funds = []
    for part in re.split(r"[,\n;]+", spec or ""):
        part = part.strip()
        if not part or part.startswith("#"):
            continue
        isin, _, label = part.partition("=")
        isin = isin.strip().upper()
        if not fetch_prices.ISIN_RE.match(isin):
            raise SystemExit(f"not an ISIN: {isin!r}")
        funds.append((isin, label.strip() or None))
    return funds


ASSET_REF = re.compile(r"""(["'])(\./)?([\w-]+\.(?:js|css))\1""")


def stamp_assets(out: Path, version: str | None = None) -> str:
    """Add ?v=<build> to every script and stylesheet reference.

    GitHub Pages lets browsers keep files for 10 minutes, so without this a
    browser can mix old and new scripts straight after an update.
    """
    version = version or (os.environ.get("GITHUB_SHA", "")[:10]
                          or datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S"))
    local = {p.name for p in out.iterdir()}

    def stamp(m):
        quote, dot, name = m.group(1), m.group(2) or "", m.group(3)
        return f"{quote}{dot}{name}?v={version}{quote}" if name in local else m.group(0)

    for p in out.iterdir():
        if p.suffix in (".html", ".js"):
            p.write_text(ASSET_REF.sub(stamp, p.read_text(encoding="utf-8")), encoding="utf-8")
    return version


def load_previous(path: Path | None) -> dict:
    """Funds from the last published prices.json, keyed by ISIN (empty if none)."""
    if not path or not path.exists():
        return {}
    try:
        return {f["isin"]: f for f in json.loads(path.read_text(encoding="utf-8")).get("funds", [])}
    except (ValueError, KeyError, TypeError, AttributeError):
        log.warning("couldn't read the previous prices file %s; ignoring it", path)
        return {}


def annotate(level: str, message: str) -> None:
    """Show a message on the workflow run's summary page when running in GitHub Actions."""
    if os.environ.get("GITHUB_ACTIONS"):
        print(f"::{level} title=Fund prices::{message}")


def build(funds, out: Path, today: date, previous: dict | None = None) -> dict:
    """Fetch prices and write the site. Returns {"ok": [...], "kept": [...], "missing": [...]}.

    A fund whose fetch fails keeps the prices it had in the last published
    site, so one problem fund never empties the dashboard.
    """
    previous = previous or {}
    result = {"ok": [], "kept": [], "missing": []}
    payload = {"generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "funds": [], "problems": []}
    with tempfile.TemporaryDirectory() as tmp:
        conn = fetch_prices.connect(Path(tmp) / "prices.db")
        for isin, label in funds:
            try:
                fetch_prices.update_fund(conn, isin, label, today)
            except fetch_prices.FetchError as e:
                old = previous.get(isin)
                if old and old.get("dates"):
                    old = {**old, "label": label or old.get("label")}
                    payload["funds"].append(old)
                    payload["problems"].append({"isin": isin, "message": f"{e}; showing prices up to {old['dates'][-1]}"})
                    result["kept"].append(isin)
                    log.warning("%s; kept the previous prices (to %s)", e, old["dates"][-1])
                    annotate("warning", f"{isin} could not be updated, so its prices stop at {old['dates'][-1]}: {e}")
                else:
                    payload["problems"].append({"isin": isin, "message": str(e)})
                    result["missing"].append(isin)
                    log.error("%s; left out of the site", e)
                    annotate("warning", f"{isin} has no prices and is left out of the dashboard: {e}. "
                                        "Check the ISIN in the FUND_ISINS variable.")
                continue
            f = fetch_prices.get_fund(conn, isin)
            rows = conn.execute(
                "SELECT date, price_gbp FROM prices WHERE isin = ? ORDER BY date", (isin,)
            ).fetchall()
            payload["funds"].append({
                "isin": isin,
                "name": f["name"],
                "label": label,
                "quote_currency": f["quote_currency"],
                "dates": [r[0] for r in rows],
                "prices": [r[1] for r in rows],
            })
            result["ok"].append(isin)
        conn.close()

    if out.exists():
        shutil.rmtree(out)
    shutil.copytree(WEB, out)
    stamp_assets(out)
    (out / "prices.json").write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    (out / ".nojekyll").write_text("", encoding="utf-8")
    log.info("site written to %s: %d updated, %d kept from last time, %d left out",
             out, len(result["ok"]), len(result["kept"]), len(result["missing"]))
    return result


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Build the static dashboard site")
    ap.add_argument("--funds", default=os.environ.get("FUND_ISINS", ""),
                    help="ISINs, comma separated (default: $FUND_ISINS)")
    ap.add_argument("--out", type=Path, default=HERE / "_site")
    ap.add_argument("--previous", type=Path,
                    help="the last published prices.json, used for any fund that can't be fetched")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s", stream=sys.stdout)

    funds = parse_funds(args.funds)
    if not funds:
        log.warning("no funds given: set the FUND_ISINS repository variable")
    result = build(funds, args.out, date.today(), load_previous(args.previous))
    if funds and not result["ok"]:
        # Nothing could be fetched (FT down or blocking): keep yesterday's site.
        log.error("no fund could be updated; not publishing")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
