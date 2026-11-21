# Source sheets

Parse every sheet by **label**, never by a fixed row number. Titles, the "Last Updated:" line, legend blocks, and notes shift the header down over time, and the row count grows. Find the header, then read columns by their header text.

`fixtures/live/` holds private snapshots of the legacy and v2 forecast workbooks (`legacy.json`, `v2.json`). Do not commit them. Export them from **QBO Sync → Developer → Export sample snapshots**. `scripts/pull-samples.js` is an optional alternative.

The live forecast workbook (`FORECAST_SPREADSHEET_ID`) is the v2 layout. The legacy workbook (`LEGACY_FORECAST_SPREADSHEET_ID`) is read by the migration and by Validate project IDs. Both stay **read-only**. The migration's Create step is the one exception: it creates a new spreadsheet and does not edit either of those files. Every other write goes to the hub.

Ignore scratch tabs such as `Sheet7`.

## Cash Flow Forecast (legacy)

The pre-migration workbook. `parseLegacyCashFlow` reads this layout.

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

## Retainers (legacy)

Same legacy workbook. Tab: `Retainers`. `parseLegacyRetainers` reads this layout. This tab is the source of truth for rate, contract value, total paid, and earned to date. Each project has exactly one hourly rate, in the Rate column.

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

## Cash Flow Forecast and Retainers (v2)

The target workbook. `CONFIG.forecastLayout` is `v2`. `parseV2CashFlow` and `parseV2Retainers` read this layout and emit the same canonical records as the legacy parsers.

The header is row 1. Find it by `Client` in column A. There is no title block, no legend, and no merged year row.

Identity columns, by header label:

| Column | Cash Flow Forecast | Retainers |
| --- | --- | --- |
| A | Client | Client |
| B | Project | Project |
| C | QB Project ID | QB Project ID |

Retainers also has `Replenish Threshold`, `Replenish Amount`, and `Project Lead`. A pre-2026 earned bucket, when present, is `Earned Before 2026 ($)`. It is not a month column.

Every other header that is a real date is a month. The value is the first of that month, as a Sheets date serial in `values` (or `YYYY-MM-DD` text). Pair it to `YYYY-MM` with `dateMonthKey`. Do not forward-fill a year.

`QB Project ID` is read onto the canonical record with `parseQbProjectIdCell`. A blank cell is null. These forms become the id:

- A finite number, stored as its integer. `42.9` becomes `42`.
- Text that trims to digits only. Those digits are kept, including a leading zero.
- Text that ends in `(digits)`, including the hub picklist label `Customer — Project (id)`. A project name may itself contain parentheses. The id is the last parentheses.
- The Manual label `Manual (no QuickBooks project)` returns `{ manual: true }`. That is not an id. The row is excluded from id, name, and fuzzy matching, and it is not counted as `unparsed_project_id`.
- Anything else is null. Non-blank text that does not parse is counted on `_sync_log` as `unparsed_project_id` and the row is matched by name, the same as a blank id.

The suggestion run does not check the confirmed box even when this id is present.

The migration workbook is a new file, not this live workbook. Its tabs, in order, are `README`, `Cash Flow Forecast`, `Summary`, `Legend`, `Retainers (legacy, not migrated)`, hidden `qb_status`, and hidden `qb_projects_picklist`. Month headers on Cash Flow Forecast and Summary are real first-of-month dates formatted `mmm yyyy`, from 2026-01 through the last legacy month. `qb_status` is `=IMPORTRANGE(<hub id>, "forecast_status!A:F")`. `qb_projects_picklist` is `=IMPORTRANGE(<hub id>, "qb_project_picklist!A:B")`. The QB Project ID dropdown reads `qb_projects_picklist!A2:A` and warns instead of rejecting. Paid, overdue, and invoiced colors use `INDIRECT` against `qb_status` because a conditional-format formula cannot read another tab directly. Pending Signature colors amount cells whose Contract Status is Pending Signature. Other legend colors are copied fills.

Other legacy labels (`Contract Status`, `Contract Type`, `Rate`, `Total Paid`, and the rest) are read by header text when the column exists, and left null when it does not.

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

Use `src/apps-script/shared/sheet-parse.js`:

- `findHeaderRow` — first row whose chosen column equals a label (trimmed). Pass `startRow` to reach the next table on the same tab.
- `forwardFill` — copy merged year cells across the blank columns to their right.
- `monthKey` / `monthColumns` — trim month names and emit `YYYY-MM`. Non-month headers, including `Before 9/1/2024`, are left out.
- `dateMonthKey` — a v2 first-of-month date serial, or `YYYY-MM-DD`, becomes `YYYY-MM`. A month name returns null.
- `parseCurrency` — `$1,234.50` and `-$216.00` become numbers. `-`, blank, and `N/A` become null. Other text, including `#REF!`, throws.
