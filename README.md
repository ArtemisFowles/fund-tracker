# Fund tracker

A personal tracker for family funds and savings. All holdings data stays on
your own computer: the `data/` folder and `funds.csv` are git-ignored.

Status: **step 1, the daily price script, is done.** The dashboard comes next.
See [docs/BRIEF.md](docs/BRIEF.md) for the full design.

## Daily price script

`fetch_prices.py` fetches each fund's price from Financial Times Markets by
ISIN, converts pence to pounds, and stores it in `data/tracker.db` (SQLite).

* The first run for a fund downloads six years of daily history.
* Each later run fetches everything since the last stored price, so days missed
  while the computer was off fill in by themselves.
* It needs Python 3.9 or newer and nothing else. No packages to install.

### Setup

1. Install Python from python.org (on Windows, tick "Add python.exe to PATH").
2. Copy `funds.example.csv` to `funds.csv` and list one fund per line:

   ```
   isin,label
   GB00B0CNH056,L&G Global 100 Index Trust I Acc
   ```

3. Check an ISIN before adding it (this stores nothing):

   ```bash
   python fetch_prices.py --lookup GB00B0CNH056
   ```

4. Run it once by hand:

   ```bash
   python fetch_prices.py
   ```

5. See what is stored:

   ```bash
   python fetch_prices.py --status
   ```

Each run is also logged to `data/fetch_prices.log`. The script exits with
code 1 if any fund failed, so the scheduler can show a failed run.

### Run it every day

**Windows (Task Scheduler).** Run this once in Command Prompt from the
project folder. It runs the script at 07:30 every day:

```bash
schtasks /Create /SC DAILY /ST 07:30 /TN "Fund tracker prices" /TR "\"%LocalAppData%\Programs\Python\Python313\python.exe\" \"%CD%\fetch_prices.py\""
```

Adjust the Python path to match your install (`where python` shows it). In
Task Scheduler, open the task's Settings tab and tick "Run task as soon as
possible after a scheduled start is missed", so the price still gets fetched
if the computer was asleep at 07:30.

**Mac or Linux (cron).** Run `crontab -e` and add:

```
30 7 * * * cd /path/to/fund-tracker && /usr/bin/python3 fetch_prices.py >/dev/null 2>&1
```

Fund prices are set once a day, and FT shows them the following morning, so a
morning run picks up the previous working day's price.

### Price store

| table    | columns |
|----------|---------|
| `funds`  | `isin`, `name` (from FT), `label` (yours), `ft_xid`, `quote_currency`, `added_on` |
| `prices` | `isin`, `date`, `price_gbp`, `source`, `fetched_at` — one row per fund per day |

### Tests

```bash
python -m unittest discover -s tests
```

The tests run offline against sample FT responses.

## Why FT Markets

Trustnet blocks automated visits, and Morningstar's price API needs an
authorised key. FT finds each fund by ISIN, returns six years of daily prices
in one request, and labels whether prices are in pence (GBX) or pounds. If FT
changes its pages, `parse_tearsheet` and `parse_history` are the only parts
to fix.
