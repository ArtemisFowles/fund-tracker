#!/usr/bin/env python3
"""Fund tracker dashboard: a small local web server.

    python server.py              # open http://localhost:8765
    python server.py --lan        # also reachable from other devices on your home wifi

Standard library only. All data stays in data/tracker.db on this computer.
"""

from __future__ import annotations

import argparse
import json
import logging
import mimetypes
import re
import socket
import sqlite3
import threading
import webbrowser
from datetime import date
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

import db
import fetch_prices
import holdings

HERE = Path(__file__).resolve().parent
WEB = HERE / "web"
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

log = logging.getLogger("server")


class BadRequest(Exception):
    pass


# --------------------------------------------------------------------------
# Validation
# --------------------------------------------------------------------------

def _text(body, key, required=True, max_len=200):
    v = body.get(key)
    v = v.strip() if isinstance(v, str) else v
    if v in (None, ""):
        if required:
            raise BadRequest(f"{key} is required")
        return None
    if not isinstance(v, str) or len(v) > max_len:
        raise BadRequest(f"{key} must be text")
    return v


def _date(body, key, required=True):
    v = _text(body, key, required)
    if v is None:
        return None
    if not DATE_RE.match(v):
        raise BadRequest(f"{key} must be a date like 2025-04-06")
    try:
        date.fromisoformat(v)
    except ValueError:
        raise BadRequest(f"{key} is not a real date") from None
    return v


def _number(body, key, required=True, positive=False, min_zero=False):
    v = body.get(key)
    if v in (None, ""):
        if required:
            raise BadRequest(f"{key} is required")
        return None
    try:
        v = float(v)
    except (TypeError, ValueError):
        raise BadRequest(f"{key} must be a number") from None
    if v != v or v in (float("inf"), float("-inf")):
        raise BadRequest(f"{key} must be a number")
    if positive and v <= 0:
        raise BadRequest(f"{key} must be more than 0")
    if min_zero and v < 0:
        raise BadRequest(f"{key} can't be negative")
    return v


def _choice(body, key, choices):
    v = _text(body, key)
    if v not in choices:
        raise BadRequest(f"{key} must be one of: {', '.join(choices)}")
    return v


def account_fields(body):
    kind = _choice(body, "kind", ("invest", "savings"))
    return {
        "name": _text(body, "name"),
        "owner": _text(body, "owner"),
        "provider": _text(body, "provider", required=False),
        "account_type": _text(body, "account_type"),
        "kind": kind,
        "interest_rate": _number(body, "interest_rate", required=False, min_zero=True)
        if kind == "savings" else None,
        "maturity_date": _date(body, "maturity_date", required=False) if kind == "savings" else None,
        "closed_on": _date(body, "closed_on", required=False),
        "notes": _text(body, "notes", required=False, max_len=1000),
    }


def transaction_fields(conn, body):
    f = {
        "date": _date(body, "date"),
        "account_id": int(_number(body, "account_id")),
        "isin": (_text(body, "isin") or "").upper(),
        "action": _choice(body, "action", ("buy", "sell")),
        "units": _number(body, "units", positive=True),
        "amount_gbp": _number(body, "amount_gbp", required=False, min_zero=True),
        "notes": _text(body, "notes", required=False, max_len=1000),
    }
    acc = conn.execute("SELECT kind FROM accounts WHERE id=?", (f["account_id"],)).fetchone()
    if not acc or acc["kind"] != "invest":
        raise BadRequest("choose an investment account")
    if not conn.execute("SELECT 1 FROM funds WHERE isin=?", (f["isin"],)).fetchone():
        raise BadRequest("add the fund on the Funds tab first")
    return f


def savings_fields(conn, body):
    f = {
        "date": _date(body, "date"),
        "account_id": int(_number(body, "account_id")),
        "entry_type": _choice(body, "entry_type", ("balance", "deposit", "withdrawal")),
        "amount_gbp": _number(body, "amount_gbp", min_zero=True),
        "notes": _text(body, "notes", required=False, max_len=1000),
    }
    acc = conn.execute("SELECT kind FROM accounts WHERE id=?", (f["account_id"],)).fetchone()
    if not acc or acc["kind"] != "savings":
        raise BadRequest("choose a savings account")
    return f


TABLES = {
    # url name: (table, columns builder, order by)
    "accounts": ("accounts", lambda conn, b: account_fields(b), "owner, account_type, name"),
    "transactions": ("transactions", transaction_fields, "date DESC, id DESC"),
    "savings": ("savings_entries", savings_fields, "date DESC, id DESC"),
}


# --------------------------------------------------------------------------
# HTTP handler
# --------------------------------------------------------------------------

class App:
    def __init__(self, db_path: Path):
        self.conn = db.connect(db_path)
        self.lock = threading.Lock()
        self.db_path = db_path


class Handler(BaseHTTPRequestHandler):
    app: App
    allowed_hosts: set[str]
    server_version = "FundTracker"

    def log_message(self, fmt, *args):
        log.debug("%s %s", self.address_string(), fmt % args)

    # -- helpers ------------------------------------------------------------

    def send_json(self, data, status=HTTPStatus.OK):
        body = json.dumps(data, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_error_json(self, status, message):
        self.send_json({"error": message}, status)

    def host_ok(self) -> bool:
        # Refuse requests addressed to any other name (guards against DNS rebinding).
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0].strip("[]").lower()
        return host in self.allowed_hosts

    def read_body(self):
        # JSON only: a browser can't send that cross-site without permission,
        # so other websites can't write to your data.
        if not (self.headers.get("Content-Type") or "").startswith("application/json"):
            raise BadRequest("expected JSON")
        length = int(self.headers.get("Content-Length") or 0)
        if length > 100_000:
            raise BadRequest("request too large")
        try:
            body = json.loads(self.rfile.read(length) or b"{}")
        except ValueError:
            raise BadRequest("invalid JSON") from None
        if not isinstance(body, dict):
            raise BadRequest("expected a JSON object")
        return body

    def route(self, method):
        if not self.host_ok():
            self.send_error_json(HTTPStatus.FORBIDDEN, "unknown host")
            return
        path = urlparse(self.path).path
        try:
            if path.startswith("/api/"):
                with self.app.lock:
                    self.api(method, path[5:].strip("/").split("/"))
            elif method == "GET":
                self.static(path)
            else:
                self.send_error_json(HTTPStatus.METHOD_NOT_ALLOWED, "not allowed")
        except BadRequest as e:
            self.send_error_json(HTTPStatus.BAD_REQUEST, str(e))
        except sqlite3.IntegrityError as e:
            self.send_error_json(HTTPStatus.CONFLICT, f"not saved: {e}")
        except fetch_prices.FetchError as e:
            self.send_error_json(HTTPStatus.BAD_GATEWAY, str(e))
        except Exception:  # noqa: BLE001
            log.exception("error handling %s %s", method, path)
            self.send_error_json(HTTPStatus.INTERNAL_SERVER_ERROR, "something went wrong; see the console")

    do_GET = lambda self: self.route("GET")  # noqa: E731
    do_POST = lambda self: self.route("POST")  # noqa: E731
    do_PUT = lambda self: self.route("PUT")  # noqa: E731
    do_DELETE = lambda self: self.route("DELETE")  # noqa: E731

    # -- static files ---------------------------------------------------------

    def static(self, path):
        if path in ("", "/"):
            path = "/index.html"
        target = (WEB / path.lstrip("/")).resolve()
        if WEB not in target.parents or not target.is_file():
            self.send_error_json(HTTPStatus.NOT_FOUND, "not found")
            return
        body = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype.endswith("javascript"):
            ctype += "; charset=utf-8"
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:",
        )
        self.end_headers()
        self.wfile.write(body)

    # -- API ------------------------------------------------------------------

    def api(self, method, parts):
        conn = self.app.conn
        name = parts[0]

        if name == "mode" and method == "GET":
            self.send_json({"mode": "server"})
            return

        if name == "data" and method == "GET":
            self.send_json({**holdings.build(conn), "mode": "server"})
            return

        if name == "funds":
            self.funds_api(method, parts)
            return

        if name == "refresh" and method == "POST":
            self.send_json(self.refresh_prices())
            return

        if name in TABLES:
            table, fields, order = TABLES[name]
            item_id = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else None
            if method == "GET" and item_id is None:
                rows = conn.execute(f"SELECT * FROM {table} ORDER BY {order}").fetchall()
                self.send_json([dict(r) for r in rows])
            elif method == "POST" and item_id is None:
                f = fields(conn, self.read_body())
                cols = ", ".join(f)
                cur = conn.execute(
                    f"INSERT INTO {table} ({cols}) VALUES ({', '.join('?' * len(f))})",
                    tuple(f.values()),
                )
                conn.commit()
                self.send_json({"id": cur.lastrowid}, HTTPStatus.CREATED)
            elif method == "PUT" and item_id is not None:
                f = fields(conn, self.read_body())
                sets = ", ".join(f"{k} = ?" for k in f)
                cur = conn.execute(f"UPDATE {table} SET {sets} WHERE id = ?", (*f.values(), item_id))
                conn.commit()
                if not cur.rowcount:
                    self.send_error_json(HTTPStatus.NOT_FOUND, "not found")
                    return
                self.send_json({"id": item_id})
            elif method == "DELETE" and item_id is not None:
                if table == "accounts":
                    used = conn.execute(
                        "SELECT (SELECT COUNT(*) FROM transactions WHERE account_id=?)"
                        " + (SELECT COUNT(*) FROM savings_entries WHERE account_id=?)",
                        (item_id, item_id),
                    ).fetchone()[0]
                    if used:
                        raise BadRequest(
                            f"this account has {used} entries; delete those first, "
                            "or set a closed date instead")
                conn.execute(f"DELETE FROM {table} WHERE id = ?", (item_id,))
                conn.commit()
                self.send_json({"deleted": item_id})
            else:
                self.send_error_json(HTTPStatus.METHOD_NOT_ALLOWED, "not allowed")
            return

        self.send_error_json(HTTPStatus.NOT_FOUND, "no such API")

    def funds_api(self, method, parts):
        conn = self.app.conn
        isin = parts[1].upper() if len(parts) > 1 else None
        if method == "GET" and not isin:
            rows = conn.execute(
                """SELECT f.isin, f.name, f.label, f.quote_currency,
                          COUNT(p.date) AS price_count, MIN(p.date) AS first_date,
                          MAX(p.date) AS latest_date
                   FROM funds f LEFT JOIN prices p ON p.isin = f.isin
                   GROUP BY f.isin ORDER BY COALESCE(f.label, f.name)"""
            ).fetchall()
            self.send_json([dict(r) for r in rows])
        elif method == "POST" and not isin:
            body = self.read_body()
            new_isin = (_text(body, "isin") or "").upper()
            if not fetch_prices.ISIN_RE.match(new_isin):
                raise BadRequest("that doesn't look like an ISIN (e.g. GB00BD3RZ582)")
            label = _text(body, "label", required=False)
            added = fetch_prices.update_fund(conn, new_isin, label, date.today())
            self.send_json({"isin": new_isin, "prices_added": added}, HTTPStatus.CREATED)
        elif method == "PUT" and isin:
            label = _text(self.read_body(), "label", required=False)
            conn.execute("UPDATE funds SET label = ? WHERE isin = ?", (label, isin))
            conn.commit()
            self.send_json({"isin": isin})
        elif method == "DELETE" and isin:
            if conn.execute("SELECT 1 FROM transactions WHERE isin=?", (isin,)).fetchone():
                raise BadRequest("this fund has transactions; delete those first")
            conn.execute("DELETE FROM prices WHERE isin = ?", (isin,))
            conn.execute("DELETE FROM funds WHERE isin = ?", (isin,))
            conn.commit()
            self.send_json({"deleted": isin})
        else:
            self.send_error_json(HTTPStatus.METHOD_NOT_ALLOWED, "not allowed")

    def refresh_prices(self):
        conn = self.app.conn
        results = []
        for (isin,) in conn.execute("SELECT isin FROM funds ORDER BY isin").fetchall():
            try:
                results.append({"isin": isin, "added": fetch_prices.update_fund(conn, isin, None, date.today())})
            except fetch_prices.FetchError as e:
                results.append({"isin": isin, "error": str(e)})
        return {"results": results}


# --------------------------------------------------------------------------

def lan_addresses() -> list[str]:
    addrs = set()
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("192.0.2.1", 80))  # no packet is sent; just picks the LAN interface
            addrs.add(s.getsockname()[0])
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            addrs.add(info[4][0])
    except OSError:
        pass
    return sorted(a for a in addrs if not a.startswith("127."))


def main(argv=None):
    ap = argparse.ArgumentParser(description="Fund tracker dashboard")
    ap.add_argument("--db", type=Path, default=db.DEFAULT_DB)
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--lan", action="store_true",
                    help="allow other devices on your home network (e.g. your phone)")
    ap.add_argument("--no-browser", action="store_true", help="don't open a browser tab")
    args = ap.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    Handler.app = App(args.db)
    hosts = {"localhost", "127.0.0.1", "::1"}
    bind = "127.0.0.1"
    lan = []
    if args.lan:
        bind = "0.0.0.0"
        lan = lan_addresses()
        hosts |= set(lan) | {socket.gethostname().lower(), f"{socket.gethostname().lower()}.local"}
    Handler.allowed_hosts = hosts

    server = ThreadingHTTPServer((bind, args.port), Handler)
    url = f"http://localhost:{args.port}"
    print(f"Fund tracker running at {url}")
    for a in lan:
        print(f"  on your home wifi: http://{a}:{args.port}")
    print("Press Ctrl+C to stop.")
    if not args.no_browser:
        threading.Timer(0.5, webbrowser.open, (url,)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
