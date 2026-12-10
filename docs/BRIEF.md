# Fund tracker design brief

## Purpose
A personal investment tracker for Matt's family funds. It records daily fund prices, keeps about six years of price history, and shows the value of Matt's and his wife's holdings in pounds over time, per account and combined.

## Two pieces of code
1. **Daily price script.** Runs once a day on a schedule (Task Scheduler on Windows, or cron on Mac/Linux). It fetches the latest price for each tracked fund and appends it to the price store. *(Built: `fetch_prices.py`.)*
2. **Dashboard.** A small web app that reads the price store and the transactions list, calculates holdings, and draws the charts. *(Built: `server.py` and `web/`.)*

## Funds and price data
- Each fund is identified by its ISIN, because every share class has its own code and its own price.
- The first fund is Legal & General Global 100 Index Trust, accumulation units. Matt believes he holds the A class, but the exact ISIN still needs confirming from his Hargreaves Lansdown holdings page or a contract note. FT lists no A class for this fund. Its accumulation classes are:
  - R Acc: GB0031978918
  - I Acc: GB00B0CNH056
  - C Acc: GB00BG0QP265
  - F Acc: GB00B7Y7LN50
  - L Acc: GB00BHRWJG66
- Prices are taken by ISIN from a data provider rather than from Hargreaves Lansdown's own pages. **Decided: Financial Times Markets** (Trustnet blocks automated access; Morningstar's API needs a key).
- On the first run the script downloads about six years of history for each fund. After that it adds each new price.
- All prices are stored in pounds. Many UK sources quote pence, so they are converted once on the way in.
- Prices belong to the fund and are stored once, however many accounts hold it.

## Transactions
- Matt logs each purchase and sale in units, not pounds.
- Each transaction has: date, fund (ISIN), account, buy or sell, and number of units.
- Units held on any day is the running total of buys minus sells up to that day.
- Value on any day is units held multiplied by that day's price, always shown in pounds.

## Accounts, owners and types
- Each account has an owner (Matt or his wife) and a type (for example ISA, SIPP, general account).
- The same fund can sit in several accounts with different unit counts.
- Views needed: a chart per account, a total per owner, a total per account type (for example all ISAs across both people), and a household total across everything.

## Savings and other non-invested holdings
- Savings accounts and other holdings that are not invested in the stock market are tracked alongside the funds, so the dashboard can show total financial holdings, not only invested holdings.
- Each savings account has an owner (Matt, his wife or others), a bank or provider, an account type (for example easy access, fixed term, cash ISA) and a name.
- Several people and several banks are supported, and each account sits in the same owner and account-type structure as the fund accounts.
- Instead of units and a fund price, a savings account has a balance. Matt logs balance updates with a date and amount in pounds, and the balance carries forward until the next update.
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
Keep all holdings data on Matt's own machine. Nothing is uploaded anywhere. The repository holds code only; `data/` and `funds.csv` are git-ignored.

## Open decisions
- **Phone access.** If the dashboard runs on his computer, his phone can only reach it on the same home wifi. Options are home-network access only, or hosting it somewhere with a login. *Home wifi works now with `python server.py --lan`; access from outside the house is still open.*
- **Exact ISINs.** Matt to confirm for each fund he holds.
