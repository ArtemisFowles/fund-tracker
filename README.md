# Fund tracker

A personal tracker for family funds and savings. All holdings data stays on
your own computer: the `data/` folder and `funds.csv` are git-ignored.

Two parts, both plain Python with nothing to install:

1. **Daily price script** (`fetch_prices.py`): fetches fund prices every day.
2. **Dashboard** (`server.py`): a local web page showing your holdings over time.

See [docs/BRIEF.md](docs/BRIEF.md) for the full design.

## Dashboard

```bash
python server.py
```

This opens http://localhost:8765 in your browser. On Windows you can
double-click `start_dashboard.bat` instead. Close the window (or press Ctrl+C)
to stop it.

**First time:** go to *Accounts & entries* and, in this order:

1. **Funds:** add each fund by ISIN. Its six-year price history downloads
   straight away.
2. **Accounts:** add each account, with its owner, bank or platform, and type
   (ISA, SIPP, Easy access, Fixed term…). Choose *Funds* for investment
   accounts and *Cash* for savings. Savings can have an interest rate and a
   maturity date.
3. **Fund transactions:** each buy or sell, in units. The amount in pounds is
   optional. If you leave it blank, units × that day's price counts as paid in.
4. **Savings entries:** balance updates (they carry forward), plus deposits and
   withdrawals so interest shows as gain.

**The dashboard shows:**

* Tick-box filters for owner, account type, bank or platform, account and fund
  (including *Cash savings*). Everything redraws instantly, and your choices
  are remembered.
* Time ranges from 1 month to all time, and *Split by* to stack the value
  chart by owner, account type, bank, account, fund, or invested vs savings.
* Value now, net paid in, gain overall and gain in the chosen period, and the
  split between invested and savings.
* Value over time, with paid in as a dashed line so the gap is your gain.
* Growth compared with fund prices: each ticked fund's plain price and your
  selection's time-weighted growth, all starting at 100.
* A holdings table per account and fund, a warning for savings maturing in the
  next 60 days, and a warning if prices stop updating.

### Phone access (home wifi only)

```bash
python server.py --lan
```

The address to type into your phone is printed when it starts (for example
`http://192.168.1.20:8765`). Anyone on your home wifi could open it, as
there is no login, so only use `--lan` on a network you trust. Windows may ask
whether to allow Python through the firewall: allow it on *private* networks
only. Access from outside the house is a separate decision (see the brief).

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

Funds added from the dashboard are updated too, so you don't need to add them
to `funds.csv` as well.

## Your data

Everything is in one file, `data/tracker.db` (SQLite). Back it up now and
then, for example by copying it to a USB stick. It is never uploaded anywhere
and is ignored by git.

| table             | what it holds |
|-------------------|---------------|
| `funds`           | `isin`, `name` (from FT), `label` (yours), `ft_xid`, `quote_currency` |
| `prices`          | `isin`, `date`, `price_gbp`: one row per fund per day |
| `accounts`        | `name`, `owner`, `provider`, `account_type`, `kind` (invest/savings), `interest_rate`, `maturity_date`, `closed_on` |
| `transactions`    | `date`, `account_id`, `isin`, `action` (buy/sell), `units`, `amount_gbp` (optional) |
| `savings_entries` | `date`, `account_id`, `entry_type` (balance/deposit/withdrawal), `amount_gbp` |

## How the numbers are worked out

* **Units held** = all buys minus all sells up to that day.
* **Fund value** = units held × that day's price. Prices carry forward over
  weekends and holidays.
* **Savings balance** = the latest balance update, plus deposits and minus
  withdrawals logged after it.
* **Paid in** = money in minus money out. For funds that's the amount you
  logged, or units × price on the day. For savings it's deposits minus
  withdrawals, and an opening balance counts as money in.
* **Gain** = value − paid in.
* **Time-weighted growth** (comparison chart) strips out money paid in and
  taken out, so it compares fairly with a fund's own price.

### Tests

```bash
python -m unittest discover -s tests
```

The tests run offline: sample FT responses, and the holdings maths on a small
made-up database.

## Why FT Markets

Trustnet blocks automated visits, and Morningstar's price API needs an
authorised key. FT finds each fund by ISIN, returns six years of daily prices
in one request, and labels whether prices are in pence (GBX) or pounds. If FT
changes its pages, `parse_tearsheet` and `parse_history` are the only parts
to fix.
