# CauseMic QuickBooks → Sheets

This repo is the source of truth for CauseMic's Google Apps Script automations: the clasp project, recipe config, and transform logic. CauseMic is a small nonprofit consulting firm. The automations pull QuickBooks Online and QuickBooks Time into Google Sheets so finance can review the numbers. They do not close the books, and they do not edit human-maintained forecasts or retainer workbooks.

Build cash flow first. Column layouts and the parse-by-label rules are in [docs/source-sheets.md](docs/source-sheets.md).

## Use case A — cash flow

Monthly. Pull invoices (paid, overdue, and open) and payments from QuickBooks Online, plus ending cash and payroll from the Balance Sheet and Profit & Loss reports.

Compare that extract to the hand-maintained cash flow forecast and write an exceptions list for a person to review. The automation may read the forecast. It must never write to it.

Lookback covers paid invoices and payments. Open and overdue invoices are included no matter how old they are. Report figures are as of the end of the lookback period.

## Use case B — retainers

Monthly, around the 3rd business day, because hours are logged late. Pull billable hours by customer, then project, for the prior month from QuickBooks Time.

Combine those hours with the forecast workbook's **Retainers** tab. That tab is the source of truth for rate, contract value, total paid, and earned to date. Project each retainer's remaining balance, and flag a project when it is below threshold or negative.

Each project has exactly one hourly rate, read from the Retainers tab's Rate column.

## Forecast matching

Most projects have multiple invoices, so an invoice number is not a row key. A forecast row is one client plus one project.

Prefer an optional **QB Project ID** column when that column is present. Otherwise fall back to fuzzy matching on normalized client, project, month, and amount. Flag anything uncertain for human review. Do not guess a match.

## Alerts

Alert rows are written to the hub `alerts` tab. Delivery (Slack, on a free workspace) is a later step and must stay swappable. The alert format will likely be redesigned after the first demo.

## Source adapters

Invoicing and time tracking may move to Operating or Bonsai in January. Which system is undecided. Isolate every source behind an adapter that emits canonical records (`src/schemas`). Transforms accept those records only. Adding a source means a new adapter, not a rewrite of `src/apps-script/shared`.

## Architecture

```
adapters (qbo.js now; Operating or Bonsai later)
  → canonical records (src/schemas)
  → pure shared transforms (src/apps-script/shared)
  → sheets-io writes to the hub
  → log / alerts
```

- `src/apps-script/qbo.js` talks to QuickBooks Online and emits canonical records. A later `operating.js` or `bonsai.js` would do the same for that source. Adapters are the only place that know a vendor's field names.
- `src/apps-script/shared` holds pure functions. No `SpreadsheetApp`, `UrlFetchApp`, `PropertiesService`, or other Apps Script globals. No network and no credentials. `node --test` covers them. Shared sheet parsing lives in `src/apps-script/shared/sheet-parse.js`. Each file ends with `if (typeof module !== 'undefined') module.exports = {...}` so Node can `require` it and Apps Script can call the functions.
- `sheets-io.js` writes hub tabs using `replace`, `append`, or `upsert` and the recipe's `key_column`.
- `log.js` appends `_sync_log` and the recipe's `*_status` tab.
- `alerts.js` writes alert rows to the hub `alerts` tab. It does not deliver them. `notify.js` is the swappable delivery step.

`src/apps-script` is the clasp `rootDir`. Tests and fixtures are not pushed.

The n8n Cloud workflows are in [archive/n8n](archive/n8n). They are not the live runner.

## Naming

| Prefix | Role |
| --- | --- |
| `run*` | Entry point called by the CauseMic menu or an installable trigger (`runCashflowSync`, `runProjectIdSuggestions`) |
| `health*` | Check that a source or the hub is reachable |
| `_` | Private helper. Leading underscore. |

Canonical fields and sheet columns are `snake_case`.

## Credentials

No secrets in code or in this repo. Spreadsheet ids, the QuickBooks realm id, and the Intuit client id and secret live in Apps Script **Script Properties**.

`.clasp.json` (the script id) is gitignored. Copy `.clasp.json.example`.

## Hub spreadsheet

Every automation write goes to one hub spreadsheet, id in the `HUB_SPREADSHEET_ID` Script Property.

Machine-owned tabs:

- `raw_*` — canonical extracts and transform outputs
- `qb_projects` — QuickBooks projects used for forecast matching
- `qb_project_picklist` — active QuickBooks projects as a searchable label plus id
- `*_exceptions` — rows a person reviews
- `*_status` — per-recipe run status (append via `log.js`)
- `alerts` — alert rows (write via `alerts.js`)
- `_sync_log` — shared run log (append via `log.js`)

The hub's `client_map` tab is human-maintained and read-only for the automation. Recipes may list it under `hub.reads`.

The cash flow forecast workbook (`FORECAST_SPREADSHEET_ID`), the legacy workbook (`LEGACY_FORECAST_SPREADSHEET_ID`), and the per-client retainer spreadsheets are read-only. Do not write them, and do not add a forecast tab to the hub. The v2 migration may create a new spreadsheet named `Cash Flow Forecast v2 — TEST <date>` in the hub's Drive folder and save that id in `V2_TEST_FORECAST_ID`. Create QuickBooks amounts copy may create `Cash Flow from QuickBooks — TEST <date>` and save that id in `QB_CASH_GRID_ID`. Neither run edits an existing forecast file.

`replace` rewrites a machine-owned tab each run. `append` adds rows. `upsert` updates rows with the same `key_column` and keeps the rest. Every row on a recipe's `raw_*` and `*_exceptions` tabs includes `key_column`.

## Samples

`/samples` contains anonymized CSV/XLSX exports of the real sheets. Read them when mapping columns or checking fixtures. Never commit them.

## Rules

- No secrets in code or the repo. Script Properties only.
- Forecasts, the Retainers tab, and per-client retainer workbooks are read-only.
- The hub is the only write target.
- Pure logic goes in `src/apps-script/shared` and gets unit-tested with `npm test`.
