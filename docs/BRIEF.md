# Fund tracker design brief

## Purpose
A personal investment tracker for a household's funds and savings. It records daily fund prices, keeps about six years of price history, and shows the value of each person's holdings in pounds over time, per account and combined.

## Two pieces of code
1. **Daily price script.** Fetches the latest price for each tracked fund and adds it to the price store. Locally it runs on a schedule (Task Scheduler on Windows, or cron on Mac/Linux); for the hosted version a daily GitHub Action does it. *(Built: `fetch_prices.py`, `publish_site.py`.)*
2. **Dashboard.** A small web app that reads the prices and the transactions, calculates holdings and draws the charts. *(Built: `web/`, served locally by `server.py` or hosted on GitHub Pages.)*

## Funds and price data
- Each fund is identified by its ISIN, because every share class has its own code and its own price. The exact ISIN of each holding should be confirmed from the platform's holdings page or a contract note.
- Prices are taken by ISIN from a data provider rather than from the investment platform's own pages, whose layout can change or block automated visits. **Decided: Financial Times Markets** (Trustnet blocks automated access; Morningstar's API needs a key).
- The first run downloads about six years of history for each fund. After that each new price is added.
- All prices are stored in pounds. Many UK sources quote pence, so they are converted once on the way in.
- Prices belong to the fund and are stored once, however many accounts hold it.

## Transactions
- Each purchase and sale is logged in units, not pounds.
- Each transaction has: date, fund (ISIN), account, buy or sell, and number of units. The amount in pounds is optional.
- Units held on any day is the running total of buys minus sells up to that day.
- Value on any day is units held multiplied by that day's price, always shown in pounds.

## Accounts, owners and types
- Each account has an owner and a type (for example ISA, SIPP, general account).
- The same fund can sit in several accounts with different unit counts.
- Views needed: a chart per account, a total per owner, a total per account type (for example all ISAs across everyone), and a household total.

## Savings and other non-invested holdings
- Savings accounts and other holdings that are not invested in the stock market are tracked alongside the funds, so the dashboard can show total financial holdings, not only invested holdings.
- Each savings account has an owner, a bank or provider, an account type (for example easy access, fixed term, cash ISA) and a name.
- Several people and several banks are supported, and each account sits in the same owner and account-type structure as the fund accounts.
- Instead of units and a fund price, a savings account has a balance. Balance updates have a date and an amount in pounds, and the balance carries forward until the next update.
- Deposits and withdrawals can be logged too, so money paid in is separate from interest earned.
- Optionally record the interest rate and, for fixed-term accounts, the maturity date, so the dashboard can flag accounts coming up for renewal.
- The dashboard filters by owner, bank and account type, and offers a total financial holdings view that adds invested and non-invested money together, plus a split showing how much is invested and how much is in savings.

## Dashboard features
- Tick boxes to select and unselect accounts, owners, account types and individual funds, with the chart and totals redrawing instantly.
- Charts show value in pounds over time, and also total paid in versus current value, so gain or loss is visible.
- Option to compare against the plain fund price over the same period.
- A simple page to enter and edit transactions.
- Savings accounts appear in the same filters and totals as funds, so selecting everything gives total financial holdings.

## Privacy
- Holdings data is never uploaded. Locally it lives in `data/tracker.db`, which git ignores.
- The hosted version publishes only code and fund prices. Entries are saved in the browser where they are typed, and move between devices as backup files.
- The list of funds is kept in a repository setting (`FUND_ISINS`), not in the code.

## Decisions
- **Phone access.** Hosted on GitHub Pages, with entries kept in the browser (decided). Running locally with `python server.py --lan` still works on home wifi.
- **Price source.** Financial Times Markets (decided).
