# Hub sheet schema — cash flow sync

Adopted contract for the cash flow sync. v2 is the forecast the sync reads (`CONFIG.forecastLayout` is `v2`). The legacy workbook is only for the migration and for `runProjectIdValidation`. Part 1 (`qb_projects`, `project_id_suggestions`) and Part 2 (`runCashflowSync`, including `forecast_status`) are built. `project_id_validation` compares the reviewed ids to legacy forecast history.

The live forecast workbook stays read-only. The v2 migration may create one new spreadsheet per run (`Cash Flow Forecast v2 — TEST <date>`) and store its id in `V2_TEST_FORECAST_ID`. It does not edit the legacy workbook, `FORECAST_SPREADSHEET_ID`, or an existing v2 file. Every other write below is a machine-owned hub tab. `client_map` is human-maintained and read-only. `Sheet7` is ignored. The Retainers tab is out of scope for the cash flow sync.

The retainer section is still the last section. It adds columns E–J on `client_map`. Cash flow still reads only columns A–D.

`writeTab` appends `synced_at` after the columns listed below. Letter addresses are the columns before that timestamp.

## Adopted decisions

1. **Config file.** The recipe id is `recipe-cashflow-sync`. `scripts/validate-recipes.js` requires the file name to be the id without the `recipe-` prefix, so the config file is `recipes/cashflow-sync.json`. `recipes/cash-flow.json` is the same use case under the old id and will be removed when this recipe is added, so the two configs do not diverge.
2. **Tab names.** Machine-owned forecast tabs are `raw_forecast`, `forecast_exceptions`, `forecast_status`, `project_id_suggestions`, and `forecast_migration_check`. Every other `*forecast*` write is rejected, as is any write to `client_map` or to an existing forecast workbook. `forecast_migration_check` is written by the v2 migration tool, not by a recipe.
3. **One key column, two write modes.** Every raw and exception row carries `row_key`. The recipe default is `replace`. `raw_cash` is the exception: `upsert` on `row_key`, and `row_key` is `as_of`. The schema gains `write.upsert_tabs: ["raw_cash"]`.
4. **Amount check is the month total.** A forecast cell is the expected cash for one client, one project, and one month. Several invoices often share that cell. `amount_mismatch` compares the sum of high-confidence invoice totals for that project and cash month with the cell. Default tolerance is **$1.00** absolute (`match.amount_tolerance` on the recipe). One mismatch row per project-month. Individual invoices still appear on `paid_this_period` and `overdue`.
5. **Low confidence is a review row.** `project_id` and exact normalized `name` matches are `high`. `fuzzy` is always `low`. A low-confidence candidate is stored on the exception so a person can see it, and it is not used for the amount check.
6. **Completed-project rows with a blank Client are skipped by the sync.** In the sample, the second header (column A `Client`, column B `Completed Projects`) is followed by project rows whose Client cell is empty. The parser does not copy a client down across that header. Those rows are omitted from `raw_forecast`. `parseLegacyCashFlow(rows, { includeBlankClient: true })` is the one caller that keeps them. The v2 migration sets that option so a blank-Client row with an amount in a carried month (from 2026-01) stays on the new grid and the month totals still match. The sync leaves the option off. The migration does not infer a client.
7. **Alerts stay on the hub.** `overdue`, `missing_from_forecast`, `amount_mismatch`, and `project_not_in_forecast` are written through `alerts.js`. `paid_this_period` is not. `project_not_in_forecast` is a warning for an active QuickBooks project created within `CONFIG.newProjectWindowDays` (60) whose id is on no v2 forecast row. `lib-notify` is not called. `lib-alerts` dedupes on recipe + alert type + customer + project + period, and it keeps a row whose status is anything other than `new`. The exceptions tab is one row per invoice (or per project-month for amount mismatches). The alert message lists document numbers when several invoices share a key.

Schedule: day 11 at 06:00 `America/Los_Angeles` (`CONFIG.schedules.cashFlow`), plus the menu. Lookback is 1 month. The closed month is the previous calendar month in that timezone. A run on 11 Oct 2026 uses September 2026, `as_of` `2026-09-30`.

## What the sample actually contains

Tab `Cash Flow Forecast` in the local anonymized workbook. Counts below are from that file.

| Piece | Where it is |
| --- | --- |
| Title | Row 1, column A |
| `Last Updated:` | Row 2, column A. The date is an Excel serial (46280 → 2026-09-15) |
| Color legend | Rows 2–4, columns C and D. See the legend table below |
| Year labels | Row 1 only: `2022` in column H, then `2023`, `2024`, `2025`, `2026`, `2027` at each January. Merged horizontally and down through row 5 (`H1:J5`, `K1:V5`, …) |
| Header | Row 6. Column A is `Client`. Months start at column H (`October` … `September`), 60 month columns, Oct 2022 through Sep 2027 |
| Active projects | Rows 8–65. 58 rows with a project. Four client names have a trailing space. One later row has a client and no project |
| Completed band | Row 69 is a second `Client` header. Column B says `Completed Projects`. About 208 project rows follow, every Client cell blank. Its month labels stop at Feb 2026; nine amount cells sit further right, under the primary header |
| Summary | `TOTAL`, `Starting Cash Balance`, `Cash In`, `Cash Out (Payroll)`, `Cash Out (Other)`, `Ending Balance` |

There is no `QB Project ID` column. Amounts are numeric cells with format `"$"#,##0.00`, not currency strings. The small fixture in `test/fixtures/cash-flow-forecast-grid.json` still has the year on the row above the header and values like `$1,234.50`. The parser accepts both.

Legend fills on the swatch cells:

| Label on the sample | RGB |
| --- | --- |
| Paid | `#38761D` |
| Pending Signature | `#E69138` |
| Overdue | `#CC0000` |
| Retainer Replenishment/Invoiced Monthly | `#3C78D8` |
| Invoiced, not yet due or scheduled payment | `#000000` |

Amount cells in this export are uncolored. The black fills in the month grid are the summary rows, which are not forecast data. Color status is the stretch goal and will be tested with synthetic fills, not with this file.

`src/schemas/forecast-cell.schema.json` labels differ slightly (`Invoiced not paid`, `Retainer Replenishment`). The stretch goal reads the legend cells. It does not hard-code the doc wording.

## Forecast parsing

Implemented in `src/apps-script/shared` on top of `src/apps-script/shared/sheet-parse.js`. The script reads values only. It does not write the forecast.

Read `Cash Flow Forecast!A1:BZ` with `valueRenderOption=UNFORMATTED_VALUE`. Numbers stay numbers. `parseCurrency` already accepts a number, `$1,234.50`, `-$216.00`, and parentheses. Blank, `-`, and `N/A` are null and are not written. `0` is a real amount and is written.

Steps:

1. `findHeaderRow(rows, 'Client')` takes the first row whose column A trims to `Client`. That is the primary header. Titles, the last-updated line, and the legend can move.
2. **Year row.** Walk upward from the header. Use the nearest row that contains a four-digit year in any month column. In the fixture that is the row above the header. In the sample it is row 1, because the merge stores the year on the top-left cell and the row above the header is empty. Coerce `2022`, `2022.0`, and `"2022"` to `"2022"` before `monthKey`. `forwardFill` then copies each year across the blank month columns to its right. `monthColumns` trims `October`, `Oct`, and `April ` into `YYYY-MM`. Non-month headers (`Client`, `Notes`, `Before 9/1/2024`) are skipped.
3. **Identity columns, by header text on that header row.** `Client`, `Project`, `Contract Status`, `Contract Type`, `Total Contract Value`, `Payment Terms`, `Notes`. `QB Project ID` is optional and may sit in any column. Absent means `qb_project_id` is null. A second header row is a section banner, not a new year axis. Month identity always comes from the primary header plus the year row.
4. **Which rows are projects.** From the header downward, skip a blank row. Stop at a summary label in column A after trimming and collapsing case: `total`, `starting cash balance`, `cash in`, `cash out (payroll)`, `cash out (other)`, `ending balance`. Skip a repeated header (`Client` in column A). Skip a row with an empty Project. Trim Client and Project. Do not forward-fill Client across a header or a blank-client block. A project row with an empty Client is skipped and counted.
5. **Cells.** For each kept row and each month column, parse the amount. Write a `forecast_cell` only when the amount is non-null. Canonical fields stay `client`, `project`, `contract_type`, `month`, `expected_amount`. The hub row adds the columns below. `background_color` stays off the record until the stretch goal.

`monthKey` today rejects `"2022.0"`. The build will accept a numeric year and a trailing `.0`.

## Hub columns

`writeTab` appends `synced_at`. Column order is the order below. `row_key` is on the raw and exception rows. `qb_projects`, `qb_project_picklist`, `project_id_suggestions`, and `forecast_status` use the columns in their own tables.

### `qb_projects` — replace

Built. One row per QuickBooks project, including inactive projects. `refreshQbProjects` writes this tab. `runProjectIdSuggestions` calls that refresh, then writes suggestions.

| Column | Letter | Value |
| --- | --- | --- |
| `customer` | A | Parent customer display name |
| `project_name` | B | Project display name |
| `project_id` | C | QuickBooks project id |
| `parent_customer_id` | D | QuickBooks id of the parent customer |
| `active` | E | `true` or `false` |
| `synced_at` | F | Writer timestamp |

### `qb_project_picklist` — replace

Built. The first data row is always `Manual (no QuickBooks project)`, from `QB_PROJECT_MANUAL_LABEL` in `config.js`. Its `project_id` is the token `manual`. Active projects follow, sorted by customer then project name, case-insensitive. `refreshQbProjects` writes this tab in the same run as `qb_projects`. The v2 forecast imports columns A and B. It does not write this tab.

| Column | Letter | Value |
| --- | --- | --- |
| `label` | A | `<customer> — <project_name> (<project_id>)`. Em dash with spaces. The id is the last parentheses |
| `project_id` | B | QuickBooks project id |
| `customer` | C | Parent customer display name |
| `project_name` | D | Project display name |
| `synced_at` | E | Writer timestamp |

### `project_id_suggestions` — replace

Built. One row per forecast client and project. `confirmed` is a checkbox and is false for new rows; carried forward by `row_key` for existing rows. A `row_key` that is no longer on the forecast is left off the tab. `_sync_log` records `dropped_confirmations=N` on that run.

| Column | Letter | Value |
| --- | --- | --- |
| `client` | A | Forecast client, trimmed |
| `project` | B | Forecast project, trimmed. Blank when the forecast project cell is empty |
| `source_tabs` | C | `cash_flow`, `retainers`, or `both` |
| `suggested_project_id` | D | Blank when the score is under `CONFIG.projectIdMatch.minScore` (0.72) |
| `suggested_customer` | E | |
| `suggested_project_name` | F | |
| `score` | G | Lower of the client score and the project score |
| `confidence` | H | `high`, `low`, or blank |
| `reason` | I | `no match` when nothing clears the threshold |
| `confirmed` | J | Checkbox. False for new rows; carried forward by `row_key` for existing rows |
| `confirmed_project_id` | K | A person can type an id. The token `manual` (any case, trimmed) marks the row manual. Carried forward by `row_key`. Blank on a new row |
| `row_key` | L | Folded client, a pipe, folded project. Years stay in this key |
| `synced_at` | M | Writer timestamp |

### Which id a row uses

Two rules. They are not interchangeable.

| Rule | Function | Used by | Result |
| --- | --- | --- | --- |
| Reviewed only | `reviewedProjectId` | v2 migration, the QB Project ID cell | A typed `confirmed_project_id` wins, including `manual`. Else a ticked `confirmed` uses `suggested_project_id`. Else the cell stays blank. A high-confidence suggestion is not copied. |
| Validation | `effectiveProjectId` | `project_id_validation` only | Same typed-id and ticked-suggestion steps, and then an unticked high-confidence suggestion (`unreviewed_suggestion`). A low suggestion with the box clear has no id. |

`parseQbProjectIdCell` returns `{ manual: true }` for the Manual label. That sentinel is not an id and is not null. A manual row is left out of id, name, and fuzzy matching. It is not missing an id, so the migration does not add a `needs_id` review row for it. An unticked row with a high-confidence suggestion stays blank and gets a `needs_id` review whose message is `suggested: <picklist label>`.

### `project_id_validation` — replace

Built. One row per `project_id_suggestions` row whose `source_tabs` is `cash_flow` or `both`. Retainer-only rows are skipped. The tool does not write `project_id_suggestions` or any forecast workbook.

Cash is the payment-line amount applied to an invoice, in the payment's month, on that invoice's project. A payment line linked to a credit memo, a refund, or a journal entry is ignored. A $0 invoice is skipped. Payment lines whose invoice has no project are totaled by parent customer in `parent_unassigned_cash`.

`strong` is `matched_within_1` at least 70% of `forecast_months` and `total_diff_pct` within 10. `partial` is `matched_within_1` at least 30%. Tolerance is `CONFIG.amountTolerance` ($1). These thresholds are the starting values in `CONFIG.projectIdValidation`.

Verdict, first match: `invalid_id`, `duplicate_id`, `confirmed_blank`, `no_forecast_history`, `no_qbo_activity`, `alternative_better`, `strong`, `partial`, `mismatch`. A row with no effective id is reported with a blank verdict.

`needs_review` is independent of `verdict`. `review_reason` is semicolon-separated: `exact_name_sibling`, `deleted_sibling`, `year_token_mismatch`, `fy_vs_calendar`, `alternative_better`, `split_history`, `duplicate_forecast_key`.

| Column | Letter | Value |
| --- | --- | --- |
| `client` | A | Forecast client |
| `project` | B | Forecast project |
| `row_key` | C | Same fold as `project_id_suggestions` |
| `mapping_source` | D | `confirmed_id`, `confirmed_suggestion`, `confirmed_blank`, `unreviewed_suggestion`, or blank |
| `mapped_project_id` | E | Effective id. Blank when the row is not scored |
| `qbo_customer` | F | Parent customer on `qb_projects` |
| `qbo_project_name` | G | |
| `qbo_active` | H | `true` or `false`. Blank when the id is not on `qb_projects` |
| `forecast_months` | I | Past months with a non-zero forecast amount, through the last closed month |
| `qbo_months` | J | Months with non-zero payment-line cash for the id |
| `matched_months` | K | Months where both are non-zero and within tolerance |
| `matched_within_1` | L | Forecast months matched by unused QBO cash in the same month or one month either side |
| `forecast_total` | M | Forecast sum over the overlapping month span, zeros included |
| `qbo_total` | N | QBO sum over that same span |
| `total_diff_pct` | O | `(qbo_total - forecast_total) / abs(forecast_total) * 100`, one decimal. Blank when the ranges do not overlap |
| `first_forecast_month` | P | `YYYY-MM` |
| `last_forecast_month` | Q | |
| `first_qbo_month` | R | |
| `last_qbo_month` | S | |
| `best_alt_project_id` | T | Sibling under the same parent that scores higher, or the sibling that explains `split_history` |
| `best_alt_project_name` | U | |
| `best_alt_matched_within_1` | V | That sibling's own `matched_within_1` |
| `combined_matched_within_1` | W | Mapped id plus that sibling, when `split_history` is set. Blank otherwise |
| `parent_unassigned_cash` | X | Payment lines in the history window whose invoice has no project, for this parent customer |
| `verdict` | Y | See the order above |
| `needs_review` | Z | `true` or `false` |
| `review_reason` | AA | Semicolon-separated codes. Blank when `needs_review` is false |
| `note` | AB | `not_scored`, `duplicate_forecast_key`, or a sibling id when two different siblings explain the row |
| `synced_at` | AC | Writer timestamp |

### `project_id_validation_detail` — replace

One row per `row_key` and month where the forecast amount or the QBO cash is non-zero. `month` is the first of that month, stored as a date.

| Column | Letter | Value |
| --- | --- | --- |
| `row_key` | A | |
| `mapped_project_id` | B | |
| `month` | C | First of the month, as a date |
| `forecast_amount` | D | Number. `0` when that month has no forecast cell |
| `qbo_cash` | E | Number. `0` when that month has no payment-line cash |
| `difference` | F | `qbo_cash - forecast_amount` |
| `synced_at` | G | Writer timestamp |

### `forecast_status` — replace

Built. This is the contract with the v2 forecast's `qb_status` tab. The automation writes the hub tab. The v2 workbook's `qb_status` tab holds only:

```text
=IMPORTRANGE(<hub id>, "forecast_status!A:F")
```

`A:F` is exactly these six columns, in this order. `synced_at` is column G and is outside the import.

| Column | Letter | Value |
| --- | --- | --- |
| `qb_project_id` | A | QuickBooks project id |
| `month` | B | First day of the month, stored as a date value, not text |
| `status` | C | `paid`, `overdue`, or `invoiced` |
| `amount` | D | Number |
| `doc_number` | E | QuickBooks document number |
| `note` | F | Short note. Blank when there is nothing to say |

One row per project per month that has QuickBooks activity. `paid` uses the payment month. `overdue` and `invoiced` use the due-date month. A project-month with no QuickBooks activity is absent. `raw_invoices.status` still uses `open` for an invoice that is not paid and not overdue. `forecast_status` maps that case to `invoiced`.

Paid rows on this tab run from `2026-01-01` through `2026-12-31`. `raw_invoices`, `raw_payments`, and the exception list stay on the one-month lookback.

The v2 Paid conditional format uses `#6AA84F`. The legacy swatch `#38761D` is still how a legacy fill is recognized. It is too dark for the new grid.

### `forecast_migration_check` — replace

Built. Written by **QBO Sync → Forecast v2 → Preview v2 migration** and by **Create v2 test copy**. It is a review aid for the person comparing the legacy grid to the new workbook. Rows here are not alerts.

`difference` is `v2_value - legacy_value`, in dollars, rounded to cents. `status` is `ok` or `review`.

| Column | Letter | Value |
| --- | --- | --- |
| `check` | A | `month_total`, `summary`, `summary_logic`, `row_counts`, `blank_client_total`, `id_status`, `needs_id`, `blank_client`, `formula`, `inactive_id`, `duplicate_id`, `color`, `uncarried_tab`, `amount`, or `outside_band` |
| `v2_row` | B | 1-based row on the new Cash Flow Forecast tab. Blank on a count row |
| `legacy_row` | C | 1-based row on the legacy tab |
| `client` | D | Trimmed. Blank when the legacy Client cell is blank |
| `project` | E | Trimmed |
| `month` | F | `YYYY-MM` when the check is for one month |
| `legacy_value` | G | Number or blank |
| `v2_value` | H | Number or blank |
| `difference` | I | `v2_value - legacy_value` when both are numbers. `0` on a count row |
| `status` | J | `ok` or `review` |
| `message` | K | One sentence, or a `name=count` list |
| `synced_at` | L | Writer timestamp |

Month totals cover every carried month, from 2026-01 through the last legacy month. A carried blank-Client row is included so those totals can be zero. `color` rows compare a legacy paid, overdue, or invoiced fill with `forecast_status`. They are never written to `alerts`.

### `raw_invoices` — replace

Open and overdue invoices of any age, plus invoices paid in the lookback (including ones issued earlier, found through payments in the window). Paid invoices outside the lookback are left out.

| Column | Letter | Value |
| --- | --- | --- |
| `source_system` | A | `qbo` |
| `source_id` | B | Invoice id |
| `doc_number` | C | |
| `customer` | D | |
| `project` | E | Null when the invoice has no project |
| `project_id` | F | |
| `txn_date` | G | `YYYY-MM-DD` |
| `due_date` | H | |
| `total` | I | Invoice total |
| `balance` | J | Open amount. `0` means paid |
| `status` | K | `paid`, `overdue`, or `open` (`deriveInvoiceStatus`, as of `period_end`) |
| `paid_date` | L | Latest linked payment date when paid, else blank |
| `paid_month` | M | `YYYY-MM` of `paid_date`, else blank |
| `due_month` | N | `YYYY-MM` of `due_date`, else blank |
| `row_key` | O | `source_id` |
| `synced_at` | P | |

### `raw_payments` — replace

Payments whose transaction date falls in the lookback.

| Column | Letter | Value |
| --- | --- | --- |
| `source_system` | A | `qbo` |
| `source_id` | B | |
| `customer` | C | |
| `project_id` | D | From the payment, else the single project shared by every linked invoice |
| `date` | E | `YYYY-MM-DD` |
| `amount` | F | |
| `linked_invoice_ids` | G | Comma-separated invoice `source_id`s |
| `row_key` | H | `source_id` |
| `synced_at` | I | |

### `raw_cash` — upsert on `as_of`

Balance Sheet and Profit & Loss for the closed month. A later run for the same month replaces that row and leaves other months in place.

| Column | Letter | Value |
| --- | --- | --- |
| `as_of` | A | Last day of the closed month, `YYYY-MM-DD` |
| `ending_cash` | B | Balance Sheet cash |
| `payroll_out` | C | Profit & Loss payroll, positive |
| `other_out` | D | Other P&L expenses, positive |
| `row_key` | E | Same value as `as_of` |
| `synced_at` | F | |

### `raw_forecast` — replace

One row per non-empty forecast amount. This is the inspectable parse.

| Column | Letter | Value |
| --- | --- | --- |
| `client` | A | Trimmed |
| `project` | B | Trimmed |
| `qb_project_id` | C | Blank until the forecast has that column and the cell is filled |
| `contract_status` | D | |
| `contract_type` | E | |
| `total_contract_value` | F | Number or blank |
| `payment_terms` | G | |
| `notes` | H | |
| `month` | I | `YYYY-MM` |
| `expected_amount` | J | Number, including `0` |
| `source_row` | K | 1-based row on the forecast tab |
| `row_key` | L | `normalize(client) + "\|" + normalize(project) + "\|" + month` |
| `synced_at` | M | |

The canonical `forecast_cell` record gains optional `qb_project_id` and `contract_status`. `background_color` is already optional and stays unset in the first build.

### `forecast_exceptions` — replace

| Column | Letter | Value |
| --- | --- | --- |
| `exception_type` | A | `paid_this_period`, `overdue`, `missing_from_forecast`, `amount_mismatch` |
| `match_method` | B | `project_id`, `name`, `fuzzy`, or blank when nothing matched |
| `confidence` | C | `high` or `low` |
| `source_system` | D | `qbo` |
| `source_id` | E | Invoice id. Blank on a project-month amount row that covers several invoices |
| `doc_number` | F | One number, or a comma-separated list on an amount row |
| `customer` | G | QuickBooks customer |
| `project` | H | QuickBooks project name |
| `project_id` | I | |
| `forecast_client` | J | Matched forecast client, or the low-confidence candidate |
| `forecast_project` | K | |
| `qb_project_id` | L | Forecast id when that is how it matched |
| `month` | M | Cash month, `YYYY-MM` |
| `invoice_amount` | N | Invoice total, or the sum of totals for an amount row |
| `forecast_amount` | O | Cell amount. Blank when the month cell is absent |
| `difference` | P | `invoice_amount - forecast_amount` when both exist |
| `payment_ids` | Q | Comma-separated payment ids for a paid invoice |
| `message` | R | One sentence a person can read |
| `row_key` | S | See below |
| `synced_at` | T | |

`row_key` is `exception_type|source_id|month` for an invoice row, and `exception_type|project_id or customer|project|month` for an amount row.

`cash_flow_status` is appended by `lib-run-log`. `alerts` and `_sync_log` keep their current columns.

### `client_map` — read-only, created by finance

Header row 1. One tab for both recipes. A row may be a QuickBooks Online override, a QuickBooks Time override, or both. The automation trims cells. An extra free-text `notes` column, if someone adds one, is ignored.

| Column | Letter | Used by | Value |
| --- | --- | --- | --- |
| `qbo_customer` | A | cash flow | QuickBooks customer display name |
| `qbo_project` | B | cash flow | QuickBooks project name. Blank means the override applies when the invoice has no project |
| `forecast_client` | C | both | Client cell on the forecast tab being matched, before normalization |
| `forecast_project` | D | both | Project cell. Cash flow requires this. Retainers allow it blank when the Retainers Project cell is empty |
| `qbtime_customer` | E | retainers | QuickBooks Time customer (top-level jobcode name) |
| `qbtime_project` | F | retainers | QuickBooks Time project (child jobcode). Blank means hours logged on the customer with no project |
| `threshold` | G | retainers | Remaining-dollar threshold for this project. Blank uses the recipe default, 5000 |
| `replenish_amount` | H | retainers | Suggested replenishment dollars. Shown on the status row. Not added into the balance |
| `hold` | I | retainers | `true`, `TRUE`, `yes`, or `1` sets state `hold`. Blank and anything else are not a hold |
| `lead_slack` | J | retainers | Copied to `alerts.lead` for this project. Blank if unset |

Cash flow uses a row only when `qbo_customer`, `forecast_client`, and `forecast_project` are non-empty. Duplicate QuickBooks keys after normalization are not applied; the invoice falls through to fuzzy and is `low`. A retainer-only row leaves A and B blank, so cash flow ignores it.

Retainer rules for columns E–J are in the last section.

## Matching

`src/apps-script/shared/match.js`. Inputs are canonical invoices, payments, forecast cells, and `client_map` rows. No network and no sheet calls.

**Names.** `normalize` trims, lowercases, collapses internal whitespace, and strips `.` `,` `'` `"`. `&` stays `&`. `Harbor Clinic` and `harbor  clinic` match. `h ` in the sample becomes `h`.

**Cash month.** Paid invoices use the `YYYY-MM` of `paid_date`. Open and overdue invoices use the due-date month. A paid invoice whose linked payments fall in more than one month is `low`, and the month is the latest payment. A missing date for the chosen rule is `low` and the invoice is `missing_from_forecast` rather than assigned a guessed month.

**Which forecast row.**

| Order | Condition | `match_method` | `confidence` |
| --- | --- | --- | --- |
| 1 | The forecast cell's row has a non-empty `qb_project_id` equal to the invoice `project_id` | `project_id` | `high`. Two rows with the same id are `low` and are not used for amounts |
| 2 | Else `client_map` rewrites the QuickBooks customer and project, then normalized client and project equal exactly one forecast row | `name` | `high` |
| 3 | Else exactly one forecast row scores at least 0.85 token overlap on client and on project, and the next candidate is at least 0.15 behind | `fuzzy` | `low` |
| 4 | Else | blank | `low` |

A `high` match with no amount in that month is `missing_from_forecast`. A `low` or blank match is also `missing_from_forecast`, with the candidate filled in only in case 3.

**Exception types.**

| Type | When | Alert |
| --- | --- | --- |
| `paid_this_period` | Invoice is `paid` and `paid_date` is inside the lookback. Includes the forecast row and month when confidence is `high` | No |
| `overdue` | `status` is `overdue` (`balance > 0` and `due_date` before `as_of`) | Yes |
| `missing_from_forecast` | Open, overdue, or paid-in-period, and there is no high-confidence cell for the cash month | Yes |
| `amount_mismatch` | One or more high-confidence invoices share a project and cash month, and `abs(sum(total) - expected_amount) > amount_tolerance` | Yes |

An invoice can be both `overdue` and `missing_from_forecast`. A month that mismatches is `amount_mismatch` and still lists each paid invoice as `paid_this_period`.

## Fetch shape

`lib-qbo-fetch` is called as it exists today. The recipe does not reimplement query or report mapping.

| Call | Selection |
| --- | --- |
| Projects | All customers, active and inactive. Keep `IsProject` rows |
| Open invoices | `Balance > '0'`, no transaction-date filter |
| Payments | `TxnDate` from the first day of the closed month through `as_of` |
| Paid invoices | Invoices linked from those payments, including invoices issued before the window |
| Balance Sheet | As of `as_of` |
| Profit & Loss | `start_date` / `end_date` equal to the closed month |

Reports combine into one `cash_snapshot` through the existing mapper.

## Formulas the forecast can use later

The v2 `qb_status` tab does not use these. It imports `forecast_status!A:F`. The examples below are optional lookups, and they still name the old `qb_projects` letters. `project_id` is now column C and there is no `match_key` column.

These are examples for finance to paste. The automation does not write them. `IMPORTRANGE` needs a one-time permission on the forecast file. Replace `HUB_ID` with `HUB_SPREADSHEET_ID`.

QB Project ID, from the customer and project on that forecast row (columns A and B), looking up `qb_projects` `match_key` (F) and `project_id` (C):

```
=IFERROR(XLOOKUP(
  LOWER(TRIM(A8))&"|"&LOWER(TRIM(B8)),
  IMPORTRANGE("HUB_ID","qb_projects!F:F"),
  IMPORTRANGE("HUB_ID","qb_projects!C:C")
),"")
```

Paid invoice totals for that project id in October 2026. `raw_invoices` total is I, project id is F, status is K, paid month is M:

```
=SUMIFS(
  IMPORTRANGE("HUB_ID","raw_invoices!I:I"),
  IMPORTRANGE("HUB_ID","raw_invoices!F:F"), $L8,
  IMPORTRANGE("HUB_ID","raw_invoices!K:K"), "paid",
  IMPORTRANGE("HUB_ID","raw_invoices!M:M"), "2026-10"
)
```

`$L8` is the QB Project ID cell from the XLOOKUP. The same SUMIFS with customer (D) and project (E) covers rows that have no project id.

Ending cash for the closed month, `raw_cash` `as_of` (A) and `ending_cash` (B):

```
=XLOOKUP("2026-09-30",
  IMPORTRANGE("HUB_ID","raw_cash!A:A"),
  IMPORTRANGE("HUB_ID","raw_cash!B:B")
)
```

Open balance still outstanding for a project, balance column J, status not paid:

```
=SUMIFS(
  IMPORTRANGE("HUB_ID","raw_invoices!J:J"),
  IMPORTRANGE("HUB_ID","raw_invoices!F:F"), $L8,
  IMPORTRANGE("HUB_ID","raw_invoices!K:K"), "<>paid"
)
```

## Stretch, after the first run works

A separate HTTP Request calls `spreadsheets.get` with `includeGridData=true` and a fields mask limited to `sheets.data.rowData.values.effectiveFormat.backgroundColor` plus the legend range. `effectiveFormat.backgroundColor` is red, green, and blue in 0–1. Each legend swatch is read by its label text, not by a fixed row, and mapped to `paid`, `pending_signature`, `overdue`, `retainer_replenishment`, or `invoiced_unpaid`.

No fill, white, and any color that is not a legend swatch are unknown. Unknown does not raise `status_mismatch`. A high-confidence pair where QuickBooks says `paid` and the cell's legend status is something else does. That exception type is not alerted in the stretch unless you ask for it.

## Recipe config sketch

```json
{
  "id": "recipe-cashflow-sync",
  "schedule": { "cron": "0 6 1 * *", "timezone": "America/Los_Angeles" },
  "lookback": { "unit": "months", "count": 1 },
  "sources": ["qbo"],
  "match": { "amount_tolerance": 1 },
  "hub": {
    "spreadsheet_id_env": "HUB_SPREADSHEET_ID",
    "reads": ["client_map"],
    "tabs": {
      "projects": "qb_projects",
      "invoices": "raw_invoices",
      "payments": "raw_payments",
      "cash": "raw_cash",
      "forecast": "raw_forecast",
      "exceptions": "forecast_exceptions",
      "status": "cash_flow_status"
    }
  },
  "write": {
    "mode": "replace",
    "key_column": "row_key",
    "upsert_tabs": ["raw_cash"]
  },
  "alerts": ["overdue", "missing_from_forecast", "amount_mismatch", "project_not_in_forecast"]
}
```

`recipes/schema.json` and the validator will grow `match`, `write.upsert_tabs`, the two forecast tab names, and the three alert ids. Retainer alert ids are in the last section.

## Retainers — recipe-retainer-hours

Proposal for the retainer hours recipe. Nothing in this section is built yet. The forecast workbook, including the Retainers tab, stays read-only. Per-client retainer workbooks are not read and not written.

This section follows `AGENTS.md`, `docs/source-sheets.md`, `docs/lib.md`, the anonymized forecast workbook's Retainers tab, and the anonymized per-client workbook (`Retainers_INTERNAL.xlsx`).

### Decisions to approve

1. **Names.** The n8n workflow is `recipe-retainer-hours`. The config file stays `recipes/retainers.json` with `"id": "recipe-retainers"`, which is what the validator requires for that filename. Say if you would rather rename the file to `recipes/retainer-hours.json` and set the id to `recipe-retainer-hours`.
2. **Schedule.** `0 7 3 * *`, `America/Los_Angeles`, plus a Manual Trigger. That is 07:00 Pacific on the 3rd calendar day. It is not the 3rd business day. A weekend or holiday 3rd still runs. Business-day adjustment is later.
3. **Lookback.** The prior calendar month in `America/Los_Angeles`. A run on 3 Oct 2026 covers September 2026.
4. **Tab names.** `raw_time_monthly` (upsert), `retainer_status` (replace), `retainer_entries` (replace). `retainer_entries` is not in the current tab pattern (`raw_*`, `*_exceptions`, `*_status`, …). The build will allow that name the same way cash flow allows `raw_forecast`. `retainer_status` is this projection, not the run log. `lib-run-log` appends `_sync_log` only.
5. **No fuzzy match.** QuickBooks Time matches a Retainers row by an exact normalized name, or by one `client_map` override. Zero matches and two matches are alerts. Nothing is guessed.
6. **Already entered means a number, including 0.** On the Retainers month grid, a numeric cell (including `0`) is filled. Blank and `-` are not filled. `-` stays "not active that month" and parses as null. A filled month sets `month_already_entered`, and `month_amount` is not added to earned-to-date.
7. **One state, this order.** `hold`, else `negative` when `projected_remaining < 0`, else `below_threshold` when `projected_remaining < threshold`, else `ok`. Equal to the threshold is `ok`. A hold that is also negative alerts only as `hold`.
8. **Notes are informational.** A Notes value containing `unlikely to replenish` (any case) sets `no_replenish` and is copied onto the row. It does not change `state`.
9. **Zero-hour months are still rows.** Every active retainer gets a `retainer_status` row and a `retainer_entries` row, including 0 billable hours. Invoice is blank even when the sample would say `NONE`.
10. **Paste amount is blank when the month is filled.** `month_amount` is still on the row. The copy-into-the-grid column is blank when `month_already_entered` is true, so a paste does not overwrite the Retainers cell.
11. **Default threshold is 5000** on `recipes/retainers.json` (`threshold`). A non-blank `client_map.threshold` replaces it, including 0. The recipe schema will allow this field.
12. **QuickBooks Time credential.** `docs/lib.md` says the live credential list was not checked. If `{{cred:qbtime}}` is not on the instance, the build is fixture-tested and not pushed.

### What the Retainers sample contains

Tab `Retainers` in the anonymized forecast workbook. 22 project rows, then six total rows.

| Piece | Where it is |
| --- | --- |
| Year labels | The row above the header. `2024` sits on `Before 9/1/2024` (column K), then `2025` and `2026` on each January. Empty month cells to the right take that year |
| Header | Column A is `Client`. Then Project, Status, Rate, Notes, Total Contract Value, Total Paid, Earned To Date, Unearned (Contract Value), Unearned (Paid), `Before 9/1/2024`, then months. Two headers are `April ` with a trailing space |
| Status | `On Track` (19) and `At Risk` (3). Both are active |
| Rate | One number per project: 175, 185, 200, 225, or 250. Stored as a number, not `$200` |
| Notes | Blank except Concordance / Ad Hoc Support: "Unlikely to replenish retainer when balance reaches $0. …" |
| Empty project | Museum of the American Revolution has Status and Rate and no Project |
| Trailing spaces | Client `Thorn `. Project `Salesforce NPSP Migration & Implementation ` |
| Month cells | 168 amounts, 105 zeros, 62 dashes, 281 blanks. July 2026 onward is blank on The Conservation Fund. Earlier months there are `0` |
| Totals | Column A starts with `Total` (`Total Invoiced (Paid)`, and five more). The amount is in column B. These are not projects |

`forwardFill` plus `monthColumns` already assigns Sep 2024–Dec 2024 from the year stored on `Before 9/1/2024`, and skips that column because it is not a month name. Do not move the year onto September.

### Reading the Retainers tab

Values only, `valueRenderOption=UNFORMATTED_VALUE`, through `src/apps-script/shared/sheet-parse.js`. Same `normalize` as cash flow: trim, lowercase, collapse internal whitespace, strip `.` `,` `'` `"`. `&` stays `&`.

1. `findHeaderRow(rows, 'Client')`.
2. Year row: the row above that header. Coerce `2024`, `2024.0`, and `"2024"` to `"2024"`. `forwardFill`, then `monthColumns`. `Before 9/1/2024` is not a month.
3. Identity columns by header text: Client, Project, Status, Rate, Notes, Total Contract Value, Total Paid, Earned To Date. Unearned columns are not stored.
4. Skip a blank Client. Skip a row whose trimmed Client starts with `Total`.
5. An active retainer is Status `On Track` or `At Risk` after trim. Any other status is skipped and counted, not alerted.
6. `parseCurrency` on Rate and the dollar columns. A numeric cell stays a number. Each project has one rate.
7. For each month column, keep a side record: `client`, `project`, `month`, `earned_amount`, `filled`. `filled` is true only when the raw cell is a finite number, including 0. Blank and `-` are `filled: false` and `earned_amount: null`.

Canonical `retainer_row` stays `client`, `project`, `status`, `rate`, `notes`, `total_contract_value`, `total_paid`, `earned_to_date`, `unearned_paid`. The month series is not extra fields on that record. `unearned_paid` is parsed and not written to the hub.

### Hours

`lib-qbtime-fetch` for the prior month. Drop rows with `billable` false. Sum `hours` by normalized customer, normalized project, and `YYYY-MM`. Round the sum to 2 decimal places. A missing project is an empty project, not the customer name repeated.

### Name matching

For each aggregated QuickBooks Time customer/project:

| Order | Condition | Result |
| --- | --- | --- |
| 1 | Exactly one `client_map` row has `qbtime_customer` filled and the same normalized customer and project | Use that row's `forecast_client` and `forecast_project`. `match_method` is `map`. If those two names are not exactly one active retainer, alert `unmapped` and do not try a name match |
| 2 | Two or more map rows normalize to that QuickBooks Time pair | Alert `ambiguous_match`. Do not guess |
| 3 | No map row, and exactly one active retainer has the same normalized client and project | `match_method` is `name` |
| 4 | No map row, and two or more active retainers normalize to the same pair | Alert `ambiguous_match` |
| 5 | Otherwise | Alert `unmapped` |

An empty project matches only an empty project. Museum of the American Revolution matches hours whose project is empty and whose customer normalizes to that client. It does not match a named project.

Map settings (`threshold`, `replenish_amount`, `hold`, `lead_slack`) come from the map row in case 1. When case 3 matches by name, settings still come from a map row with the same normalized `forecast_client` and `forecast_project`, if there is exactly one. Two such rows are `ambiguous_match`. None means the defaults: threshold 5000, no replenish amount, not on hold, no lead.

### Projection

For each active retainer, for the prior month:

- `month_hours` is the matched billable sum, or 0.
- `month_amount` is `month_hours × rate`, rounded to 2 decimals. Blank when rate is blank.
- `projected_earned_to_date` is `earned_to_date` (blank counts as 0) plus `month_amount`, unless `filled` is true for that month. Then it stays at earned-to-date and `month_already_entered` is true. The recipe does not compare the grid amount to `month_amount`.
- `projected_remaining` is `total_paid − projected_earned_to_date`. Blank when `total_paid` or `month_amount` is blank.
- `state` follows decision 7. Blank rate or blank `total_paid` leaves `state` blank and alerts `missing_rate`.

`replenish_amount` is copied onto the row and is not part of the math.

### Hub columns

`lib-sheets-write` appends `synced_at`. `row_key` uses `|` and normalized names, same style as `raw_forecast`.

#### `raw_time_monthly` — upsert on `row_key`

Every billable customer/project for the month, including ones that do not match a retainer.

| Column | Letter | Value |
| --- | --- | --- |
| `row_key` | A | `normalize(customer) + "\|" + normalize(project) + "\|" + month` |
| `customer` | B | QuickBooks Time customer, trimmed |
| `project` | C | QuickBooks Time project, trimmed, or blank |
| `month` | D | `YYYY-MM` |
| `billable_hours` | E | Sum, 2 decimals |
| `synced_at` | F | |

#### `retainer_status` — replace

One row per active retainer for the month.

| Column | Letter | Value |
| --- | --- | --- |
| `row_key` | A | `normalize(client) + "\|" + normalize(project) + "\|" + month` |
| `month` | B | Prior month, `YYYY-MM` |
| `client` | C | Retainers Client, trimmed |
| `project` | D | Retainers Project, trimmed, or blank |
| `status` | E | `On Track` or `At Risk` |
| `qbtime_customer` | F | Matched time customer, or blank when hours are 0 and nothing matched by name |
| `qbtime_project` | G | |
| `match_method` | H | `map`, `name`, or blank |
| `rate` | I | |
| `month_hours` | J | 2 decimals |
| `month_amount` | K | 2 decimals, or blank |
| `earned_to_date` | L | |
| `total_paid` | M | |
| `total_contract_value` | N | |
| `month_already_entered` | O | `true` or `false` |
| `grid_earned` | P | The month cell when it is filled, including 0. Blank otherwise |
| `projected_earned_to_date` | Q | |
| `projected_remaining` | R | |
| `threshold` | S | Map value or 5000 |
| `replenish_amount` | T | Map value or blank |
| `hold` | U | `true` or `false` |
| `state` | V | `ok`, `below_threshold`, `negative`, `hold`, or blank |
| `notes` | W | Full Notes text, or blank |
| `no_replenish` | X | `true` when Notes contains `unlikely to replenish` |
| `synced_at` | Y | |

#### `retainer_entries` — replace

One paste-ready row per active retainer. Columns E–J match the per-client Hours Worked table. Column K is the amount to paste into that month on the Retainers tab.

| Column | Letter | Value |
| --- | --- | --- |
| `row_key` | A | Same as `retainer_status` |
| `client` | B | |
| `project` | C | |
| `month` | D | Worked month, `YYYY-MM` |
| `date` | E | The 10th of the following month, `YYYY-MM-DD`. September 2026 → `2026-10-10` |
| `invoice` | F | Blank |
| `description` | G | Worked month in words: `September 2026` |
| `unit` | H | `month_hours`, 2 decimals |
| `rate` | I | |
| `total` | J | `month_amount` |
| `month_amount` | K | Same number as `total`, for the Retainers month column. Blank when `month_already_entered` is true |
| `synced_at` | L | |

In the sample, Hours Worked `Description` is an Excel date serial of the 1st of the worked month (45383 → 2024-04-01 on a row dated 2024-05-10), not the text `April 2024`. This recipe writes the text form so a person can paste it into a plain-text cell. Dates in the sample are the 10th of the next month, except one row dated 2026-09-09 for a September description. The recipe always uses the 10th of the following month.

The sample's Hours Worked header is `Date | Invoice | Description | Unit | Rate | Total | Notes`. The Retainer table above it uses `Current Retainer` in place of `Total`. `docs/source-sheets.md` describes both tables with `Current Retainer`. The hub follows the sample's Hours Worked header.

### Alerts

Through `lib-alerts` only. `lib-notify` is not called.

| `alert_type` | When | `customer` / `project` | `severity` |
| --- | --- | --- | --- |
| `below_threshold` | `state` is `below_threshold` | Retainers client / project | `warning` |
| `negative` | `state` is `negative` | Retainers client / project | `high` |
| `hold` | `state` is `hold` | Retainers client / project | `info` |
| `unmapped` | No single retainer for this time pair, or the map points at a retainer that is not there | QuickBooks Time customer / project | `warning` |
| `ambiguous_match` | Two map rows or two retainer rows | QuickBooks Time customer / project | `high` |
| `missing_rate` | Active retainer with a blank rate or blank `total_paid` | Retainers client / project | `high` |

`period` is the worked month. `lead` is `lead_slack`, or blank. `message` is one sentence. `status` stays `new` on write. A row a person has moved off `new` is left alone.

`below_threshold` is already a recipe alert id. The schema's alert list will also allow `negative`, `hold`, `unmapped`, `ambiguous_match`, and `missing_rate`. This recipe does not emit the hour-bank id `negative_balance`.

### Recipe config sketch

```json
{
  "id": "recipe-retainers",
  "schedule": { "cron": "0 7 3 * *", "timezone": "America/Los_Angeles" },
  "lookback": { "unit": "months", "count": 1 },
  "sources": ["qbt"],
  "threshold": 5000,
  "hub": {
    "spreadsheet_id_env": "HUB_SPREADSHEET_ID",
    "reads": ["client_map"],
    "tabs": {
      "time_monthly": "raw_time_monthly",
      "status": "retainer_status",
      "entries": "retainer_entries"
    }
  },
  "write": {
    "mode": "replace",
    "key_column": "row_key",
    "upsert_tabs": ["raw_time_monthly"]
  },
  "alerts": ["below_threshold", "negative", "hold", "unmapped", "ambiguous_match", "missing_rate"]
}
```

`recipes/schema.json` will allow `threshold`, `write.upsert_tabs` (shared with the cash-flow proposal), the tab name `retainer_entries`, and those alert ids.

### Later: per-client Hours Worked rows

Not this version. The sample is only the row format. A later recipe could append into each project tab:

1. Skip a tab whose name starts with `COMPLETED`, any case. `isCompletedProjectTab` in `sheet-parse.js` already does this. The sample has `COMPLETED Tech Support` and `COMPLETED 2023 Marketing Suppor` (the spreadsheet's 31-character tab limit cuts the last word).
2. Find the cell `Hours Worked` in column A. That is the second table. The first `Date` header belongs to the Retainer invoices table.
3. The next row is `Date | Invoice | Description | Unit | Rate | Total | Notes`.
4. Data rows follow. The totals row is the first later row with a blank Date and a number in Unit or Total (the sample's Ad Hoc tab totals 54.56 hours and 10912 dollars). Insert the new row directly above that totals row.
5. Do not write `JE` rollover rows. Those are entered by hand, in both the Retainer table and Hours Worked.
6. Do not write the Retainer (invoice) table, Contract Notes, or Current Retainer Remaining.
