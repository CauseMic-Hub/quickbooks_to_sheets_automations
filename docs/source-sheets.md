# Source sheets

Parse every sheet by **label**, never by a fixed row number. Titles, the "Last Updated:" line, legend blocks, and notes shift the header down over time, and the row count grows. Find the header, then read columns by their header text.

`/samples` holds anonymized CSV/XLSX exports of these sheets. Read them locally. Do not commit them.

The forecast workbook (`FORECAST_SPREADSHEET_ID`) and every per-client retainer workbook are **read-only**. The only write target is the hub.

Ignore scratch tabs such as `Sheet7`.

## Cash Flow Forecast

Workbook: the forecast spreadsheet. Tab: `Cash Flow Forecast`.

Layout, top to bottom:

1. A title cell, then a `Last Updated:` cell.
2. A color legend block. The labels are `Paid`, `Pending Signature`, `Overdue`, `Retainer Replenishment`, and `Invoiced not paid`. Cell background color on the grid encodes status. The legend is not data.
3. A header row found by `Client` in column A.

Header columns, in order:

| Column | Label |
| --- | --- |
| A | Client |
| B | Project |
| C | Contract Status |
| D | Contract Type | Values include Retainer, Subscription, Value Based, and others. |
| E | Total Contract Value |
| F | Payment Terms |
| G | Notes |
| H onward | One column per month, from Oct 2022 onward |

The header shows **month names only**. The year sits in merged cells on the row above. A values read usually returns the year in the first column of the merge and blanks in the rest. Forward-fill those blanks to the right, then pair each month name with that year to build a `YYYY-MM` key.

Month labels may include extra whitespace. Trim them before mapping. `Oct` and `October` are the same month.

Each data cell is the expected cash-in amount for that client, project, and month, stored as a currency string (`$1,234.50`, `-$216.00`). `-` and a blank cell are null. A row is one client plus one project. Projects usually have many invoices, so an invoice number is not on this grid and is not the row key.

When a `QB Project ID` column is present, prefer it for matching. Otherwise fuzzy-match on normalized client, project, month, and amount, and flag uncertain rows for review.

Canonical record: `forecast_cell` in `src/schemas`.

## Retainers

Same forecast workbook. Tab: `Retainers`. This tab is the source of truth for rate, contract value, total paid, and earned to date. Each project has exactly one hourly rate, in the Rate column.

Header row found by `Client` in column A:

| Column | Label |
| --- | --- |
| A | Client |
| B | Project |
| C | Status | On Track, At Risk, and other labels. |
| D | Rate | The project's only hourly rate. |
| E | Notes |
| F | Total Contract Value |
| G | Total Paid |
| H | Earned To Date |
| I | Unearned (Contract Value) |
| J | Unearned (Paid) |
| K | Before 9/1/2024 | A single pre-period bucket, not a month column. |
| L onward | Monthly earned-dollar columns |

Years again sit in merged cells above the month labels. Forward-fill them the same way as the cash flow grid. Month labels may have trailing spaces (`April `). Trim before building `YYYY-MM`. `-` in a month cell means the retainer was not active that month, and parses as null.

Canonical record: `retainer_row` in `src/schemas`. The monthly earned amounts are a separate series keyed like `forecast_cell.month`; they are not extra fields on `retainer_row`.

## Per-client retainer workbooks

Read-only. One spreadsheet per client. One tab per project.

Skip any tab whose name starts with `COMPLETED` (any case). Those projects are finished.

Each project tab contains, top to bottom:

1. A title.
2. A free-text **Contract Notes** block (rate, max hours). Find it by that label.
3. A **Retainer** table. Header: `Date | Invoice | Description | Unit | Rate | Current Retainer | Notes`. Rows include invoices, journal-entry rollovers, and refunds.
4. An **Hours Worked** table with the same columns. One row per month, dated the 10th of the following month. `Description` looks like `September 2026`. `Invoice` is a QuickBooks invoice number or `NONE`.
5. Totals, then **Current Retainer Remaining**.

Find each table by its section label, then by its header row. There are two `Date` headers on the tab; the second one belongs to Hours Worked.

Rollovers between projects are `JE` rows. They are entered by hand. Never automate them.

## Currency and months

Use `src/transforms/sheet-parse.js`:

- `findHeaderRow` — first row whose chosen column equals a label (trimmed). Pass `startRow` to reach the next table on the same tab.
- `forwardFill` — copy merged year cells across the blank columns to their right.
- `monthKey` / `monthColumns` — trim month names and emit `YYYY-MM`. Non-month headers, including `Before 9/1/2024`, are left out.
- `parseCurrency` — `$1,234.50` and `-$216.00` become numbers. `-` and blank become null.
