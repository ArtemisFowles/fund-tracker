# Fund tracker

A personal tracker for family funds and savings: fund prices by ISIN, units
bought and sold, savings balances, and charts of value against money paid in.

It runs two ways, from the same dashboard code:

| | Hosted (GitHub Pages) | On your computer |
|---|---|---|
| Open it | from any browser, phone included | `python server.py` |
| Fund prices | a daily GitHub Action publishes them with the site | `fetch_prices.py`, on a schedule |
| Your entries | saved in each browser only, moved with backup files | `data/tracker.db` |
| Uploaded anywhere? | only fund prices, which are public anyway | nothing |

See [docs/BRIEF.md](docs/BRIEF.md) for the design.

## Hosted on GitHub Pages

Once, in the repository's **Settings**:

1. **Pages** → *Build and deployment* → *Source*: **GitHub Actions**.
2. **Secrets and variables → Actions → Variables** → *New repository
   variable*: name `FUND_ISINS`, value your funds' ISINs separated by commas.
   Each can have a short name after `=`, for example
   `GB00BD3RZ582=Global All Cap, GB00B3X7QG63`.
3. **Actions** → *Publish dashboard* → **Run workflow**, or push to `main`.

Funds registered abroad have their own country prefix, for example IE00… for
Irish funds. If the dashboard says FT can't find a GB00… ISIN, try the IE00…
version of the same code.

The site appears at `https://<your-username>.github.io/fund-tracker/`. The
workflow (`.github/workflows/pages.yml`) runs every morning to add the
previous day's prices. It fetches about six years of history each time, so
nothing is stored in the repository. To change your funds, edit `FUND_ISINS`
and run the workflow again.

**Where your data goes.** The published site holds the code and fund prices
only. Accounts, transactions and savings entries are saved in the browser you
type them into (its local storage) and are never sent anywhere. So:

* Each device or browser has its own copy. Use *Accounts & entries →
  Backup* to download a backup file and restore it on another device.
* Clearing the browser's site data deletes your entries. The dashboard
  reminds you if you haven't made a backup for 30 days. On an iPhone, add the
  page to your Home Screen so Safari doesn't clear its data after a few weeks
  without a visit.
* A backup file lists your holdings, so keep it somewhere private.
* The site address is public, and anyone can see which funds have prices
  there, though not what you hold.

To move from the local version: on your computer open *Backup* → *Download
backup*, then on the hosted site choose *Restore from a backup file*.

## Importing from a spreadsheet

*Accounts & entries → Import CSV* adds many fund transactions or savings
entries at once, in both versions.

1. Choose what's in the file and click **Download template**.
2. Fill it in with Excel, Numbers or Google Sheets, one row per entry, and
   save or download it as CSV.
3. Click **Choose CSV file**. A preview lists what will be added, any new
   accounts, and any rows with problems (with the row number and reason).
   Nothing is saved until you click **Add**.

Fund transactions columns: `date, account, owner, platform, account_type,
isin, action, units, amount_gbp, notes`. Savings columns: `date, account,
owner, bank, account_type, entry, amount_gbp, interest_rate, maturity_date,
notes`.

* Accounts are matched by name. A name that doesn't exist yet becomes a new
  account, so give its owner and account type on at least its first row.
* Dates can be `2024-04-08`, `08/04/2024` (day first) or `8 Apr 2024`.
  Amounts can include `£` and commas. `action` is buy or sell. `entry` is
  balance, deposit or withdrawal.
* `amount_gbp` is optional for fund transactions: leave it blank to use units
  × that day's price.
* Rows that match an entry already saved are skipped, so importing the same
  file again, or a longer version of it later, adds only the new rows.
* Hosted version: each fund must already be in `FUND_ISINS`. Locally, new
  ISINs are added and their prices downloaded during the import.

### Hargreaves Lansdown downloads

You can choose HL's own *Security movements* CSV files directly, several at
once (one per fund, from each fund's page in your account). No template
needed:

* **Fund:** HL ends each file name with the fund's SEDOL, from which the ISIN
  is worked out (GB00… for UK funds, IE00… for Irish ones), so the fund is
  picked for you. Keep the downloaded file names
  as they are, or choose the fund in the preview.
* **Account:** for each HL account in the files (for example *Stocks & Shares
  ISA*), choose one of your accounts or create it. Your choice is remembered
  for next time. If you import both your own and a partner's files, each
  person's accounts are kept apart.
* **Rows:** *Bought* and *Sold* rows become buys and sells, with HL's total
  cost as the amount. Entries that don't change your units, such as *Corp.A*,
  are left out. HL's reference is saved in the notes, so downloading a newer
  file later and importing it adds only the new rows.
* **Privacy:** the client name in the file is never read. The client number
  is used only to tell accounts apart, and only a one-way hash of it is
  remembered, in your browser.

## On your computer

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
* Share of holdings: a donut chart of the ticked holdings by fund (or by
  account type, owner, account, bank or invested vs savings), with each
  slice's value and percentage.
* **Subtle** (top right): shows every amount of money divided by 100, for
  when others can see the screen. Percentages and units don't change, nothing
  stored changes, and the setting is remembered in that browser.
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
only. For access from anywhere, use the hosted version instead.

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
   GB00BD3RZ582,Vanguard Global All Cap Acc
   ```

3. Check an ISIN before adding it (this stores nothing):

   ```bash
   python fetch_prices.py --lookup GB00BD3RZ582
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

## Your data (local version)

Everything is in one file, `data/tracker.db` (SQLite). Back it up now and
then, for example by copying it to a USB stick. It is never uploaded anywhere
and is ignored by git, along with `funds.csv`.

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
* The hosted version does the same sums in the browser (`web/local-api.js`
  mirrors `holdings.py`).
* **Time-weighted growth** (comparison chart) strips out money paid in and
  taken out, so it compares fairly with a fund's own price.

### Capital gains tax (estimate)

The dashboard estimates UK capital gains tax for fund accounts that aren't
ISAs, SIPPs or pensions (decided by the account type). The code is in
`web/cgt.js`.

* Each sale's cost follows HMRC's matching rules: units bought the same day
  first, then units bought in the next 30 days, then the average cost of all
  other units of that fund held (the "Section 104 pool"). Pools are per
  person, across all of their taxable accounts.
* Each tax year gets that year's annual exempt amount (£3,000 from 2024/25).
  Losses offset gains in the same year, and leftover losses carry forward,
  reducing later gains down to the allowance.
* Rates are 18% within the basic-rate band left after income and 24% above
  it (10% and 20% before 30 October 2024). Enter each person's yearly income
  on the dashboard. It's saved in that browser only; with none, 24% is
  assumed. Subtle mode hides the income boxes.
* **Tax if all sold today** adds the gain on everything held at today's
  prices to this tax year's sales.
* Not included: notional distributions on accumulation units (these raise
  your cost, so gains may be overstated), equalisation, dealing costs that
  aren't in the logged amount, and anything that widens the basic-rate band,
  such as pension contributions. It's a planning estimate, not tax advice.

### Tests

```bash
python -m unittest discover -s tests
node --test tests/*.test.mjs
```

The tests run offline: sample FT responses, the holdings maths on a small
made-up database, and the tax rules on worked examples.

## Why FT Markets

Trustnet blocks automated visits, and Morningstar's price API needs an
authorised key. FT finds each fund by ISIN, returns six years of daily prices
in one request, and labels whether prices are in pence (GBX) or pounds. If FT
changes its pages, `parse_tearsheet` and `parse_history` are the only parts
to fix.
