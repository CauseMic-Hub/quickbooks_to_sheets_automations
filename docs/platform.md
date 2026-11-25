# Apps Script platform

The clasp project in `src/apps-script` is the live runner. Pure functions live in `src/apps-script/shared` and are covered by `npm test`. Files next to `main.js` are the only ones that call Apps Script services (`UrlFetchApp`, `SpreadsheetApp`, `PropertiesService`, `Sheets`, `ScriptApp`, `HtmlService`, `OAuth2`).

## QuickBooks connection

`qbo.js` uses the [apps-script-oauth2](https://github.com/googleworkspace/apps-script-oauth2) library:

| Setting | Value |
| --- | --- |
| Authorize URL | `https://appcenter.intuit.com/connect/oauth2` |
| Token URL | `https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer` |
| Scope | `com.intuit.quickbooks.accounting` |
| Client id and secret | Script Properties `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET` |
| Token store | `setPropertyStore(PropertiesService.getScriptProperties())` |

Script Properties are shared by every execution, so a time-driven trigger can refresh the access token even when a different Google account created the trigger. The library still refreshes through `getAccessToken()`. A script lock and the script cache sit on that same store so two runs do not refresh at once.

Intuit expects HTTP Basic auth on the token endpoint. The client id and secret are sent in the `Authorization` header and removed from the form body.

The OAuth callback is `authCallback`. Intuit adds `realmId` to that redirect. The callback stores it in `QBO_REALM_ID`. `disconnectQbo()` deletes the tokens and that realm id. `isQboConnected()` is true only when the library has a token and the realm id is stored.

`showConnectSidebar()` is the **QBO Sync → Connect QuickBooks** item. It shows the authorize link, or the stored realm id and a Disconnect button.

Redirect URI to register on the Intuit app (no separate web-app deployment):

```text
https://script.google.com/macros/d/{SCRIPT_ID}/usercallback
```

`{SCRIPT_ID}` is the id in `.clasp.json`.

### Base URL

`QBO_ENV` selects the host. Blank or `production` uses `quickbooks.api.intuit.com`. `sandbox` uses `sandbox-quickbooks.api.intuit.com`.

### minorversion 75

Every request sends `minorversion=75` (`QBO_MINOR_VERSION`).

Intuit stopped honoring minor versions 1–74 on 1 August 2025. A smaller number is ignored and the response is version 75 anyway. Sending 75 records the version this code was written against.

That version matters for projects:

- `IsProject` has been returned on `Customer` since minor version 25.
- `ProjectRef` on invoices and payments has been returned since minor version 69.

`IsProject` is not a filterable query field. `WHERE IsProject = true` fails with `Property IsProject not found for Entity Customer`. The adapter reads customers and filters in `mapProjects`.

## Projects

QuickBooks Online has no v3 `Project` entity to query. A project is a sub-customer.

| Customer field | Meaning |
| --- | --- |
| `Job: true`, `IsProject: false` | A job or sub-customer. Not a project. Omitted. |
| `Job: true`, `IsProject: true` | A project. Emitted. |
| `ParentRef` | Parent customer. |
| `FullyQualifiedName` | `Parent:Project` when the parent name is not on `ParentRef`. |

`IsProject` is read-only. Creating a sub-customer with `Job: true` does not make it a project. Someone has to turn that sub-customer into a project in QuickBooks. The project-management GraphQL API is a different product; this adapter does not call it.

`qboProjects({ includeInactive })` returns canonical project records (`source_system`, `source_id`, `customer`, `project_name`, `active`). The customer query is `Active IN (true, false)` so an inactive project's parent can still be resolved. `includeInactive: false` (the default) drops projects whose `active` flag is false.

Invoice `project_id` is `ProjectRef.value` when that id is a project customer. Otherwise the bill-to customer when that customer is a project, otherwise null. A Projects page id on `ProjectRef` is ignored. Payment `project_id` follows a project-customer `ProjectRef`, then a project customer, then the single `project_id` shared by every linked invoice.

## Queries and reports

`qboQuery(entity, where, options)` runs `SELECT * FROM {Entity} … STARTPOSITION n MAXRESULTS 1000` until a page returns fewer than 1000 rows. `where` is the clause without the word `WHERE`. `options.startDate` and `options.endDate` add `TxnDate` bounds for invoices and payments. `options.asOf` is the invoice status date. Results are canonical records from `shared/qbo-transform.js`.

Invoice and payment queries also page customers, and the other transaction, so project ids and paid dates can be filled. A customer `where` clause is not applied to that lookup.

`qboReport(name, params)` calls `GET /v3/company/{realm}/reports/{name}` and returns the extract from `mapReport` (Balance Sheet ending cash, or Profit & Loss payroll and other outflows).

HTTP 429 and 5xx retry with exponential backoff (1s, 2s, 4s, …, cap 32s), or `Retry-After` when Intuit sends one (cap 60s). Four attempts total. Other statuses throw. A missing token or realm id throws a message that names **QBO Sync → Connect QuickBooks**, before any request is sent.

`healthQbo()` reads `CompanyInfo` and returns `CompanyName`.

## Sheet snapshot

`readSnapshot(spreadsheetId, tabs)` lists tab names with `spreadsheets.get`, then reads each tab with `values.get` (`UNFORMATTED_VALUE`, dates as serials). A full-grid `includeGridData` read is rejected on these workbooks. `scripts/pull-samples.js` still uses that grid read. Both shapes go through `normalizeSpreadsheetSnapshot`. Merges, conditional formats, and per-cell validation are empty from `readSnapshot`. Parsers use `values`.

```text
{
  spreadsheetId,
  sheets: [{
    title, sheetId,
    frozenRows, frozenColumns,
    merges,                 // 0-based, end exclusive, as the API returns them
    conditionalFormats,     // ranges plus booleanRule or gradientRule
    values,                 // unformatted, rectangular, row 0 is sheet row 1
    formatted,              // display text, same shape as values
    validation              // null, or { type, values }, per cell
  }]
}
```

`values` keeps numbers, booleans, and strings. Date cells arrive as serial numbers in `values` and as display text in `formatted`. Empty cells are null. Pass `values` to `sheet-parse.js`.

```bash
GOOGLE_ACCESS_TOKEN=... node scripts/pull-samples.js SPREADSHEET_ID "Cash Flow Forecast"
```

The script writes the snapshot to stdout. Do not commit it.

## Writing tabs

`writeTab(spreadsheetId, tab, headers, rows, { mode, keyColumns })` creates the tab when it is missing, adds `synced_at`, and writes the grid with `values.update` (plus one `batchUpdate` for date formats). It does not write cell by cell.

`YYYY-MM-DD` strings are stored as real date serials with number format `yyyy-mm-dd`. `2026-09-15` is serial `46280`. Timestamps such as `synced_at` stay text.

| mode | Behavior |
| --- | --- |
| `replace` | Header row becomes the caller's headers plus `synced_at`. Body is the new rows. |
| `append` | Keeps the existing header, adds any missing columns, then adds rows. |
| `upsert` | Requires `keyColumns`. Matching rows are updated. Other rows stay. |

Rows below the new grid, and columns to its right, are cleared after the write.

`healthSheets()` appends a success row to the hub `_sync_log`, then reads row 1 of `SAMPLE_LEGACY_FORECAST_ID` and `SAMPLE_V2_FORECAST_ID`. It does not write those workbooks.

## Log, alerts, notify

`logRun(recipe, fn)` records `started_at`, `finished_at`, `row_count`, `status`, and `error` on `_sync_log`. `row_count` is the function's return value when that value is a number, an array length, or `result.row_count`. On failure the status is `error`, `row_count` is 0, and the original exception is rethrown so Apps Script's failure email still sends. A success row can still carry a note in `error`: `dropped_confirmations=N` after Suggest project IDs, `unparsed_project_id=N` when a QB Project ID cell is not blank and does not parse, `paused_at=YYYY-MM` when Validate project IDs has to resume, or the verdict counts when that run finishes.

`writeAlerts(rows)` upserts the hub `alerts` tab on `recipe`, `alert_type`, `customer`, `project`, and `period`. `shared/alerts-tab.js` drops any incoming row whose stored status is not `new`, so a status a person changed is left as they left it. Rows this writer sends always have status `new`.

`notify.js` `postSlackDigest()` is a placeholder. Nothing calls it. It reads `status=new` alerts and builds the digest from `shared/notify.js`. It does not POST. A future version would POST that text to the `SLACK_WEBHOOK_URL` Script Property.

## Menu and triggers

The hub spreadsheet shows **QBO Sync**:

1. Connect QuickBooks
2. Run health checks
3. Refresh QuickBooks projects (`refreshQbProjects` in `tools/project-ids.js`)
4. Suggest project IDs (`runProjectIdSuggestions` in `tools/project-ids.js`)
5. Validate project IDs (`runProjectIdValidation` in `tools/project-id-validation.js`)
6. Run cash flow sync (`runCashflowSync` in `recipes/cashflow.js`)
7. Forecast v2 → Preview v2 migration (sample), Create v2 test copy (sample), Preview v2 migration, Create v2 test copy (`tools/forecast-v2.js`), Create QuickBooks amounts copy (`tools/qb-cash-grid.js`)
8. Install monthly triggers
9. Remove triggers
10. Developer → Inspect invoice project (`devInspectInvoiceProject` in `tools/dev.js`)
11. Developer → Export sample snapshots (`devExportSnapshots` in `tools/dev.js`)

`installTriggers()` deletes any existing trigger for each handler it owns, then creates one. Running it again still leaves exactly one trigger per function. It installs:

- `runCashflowSync`, monthly, on `CONFIG.schedules.cashFlow.day` (11) at hour 6, `America/Los_Angeles`
- `refreshQbProjects`, daily, at `CONFIG.schedules.qbProjects.hour` (5), `America/Los_Angeles`

`removeTriggers()` deletes those triggers and any leftover retainer, project-id, or installable `onOpen` trigger from the earlier installer.

**Refresh QuickBooks projects** asks QuickBooks for every project, including inactive ones, and writes `qb_projects` and `qb_project_picklist` on the hub. The picklist starts with `Manual (no QuickBooks project)`, then active projects sorted by customer then project name. The run is logged on `_sync_log`. Suggest project IDs calls that refresh first, then reads both forecast tabs through `readSnapshot` and writes `project_id_suggestions`. Before that replace, it reads the existing suggestion tab and copies `confirmed` and `confirmed_project_id` onto rows with the same `row_key`. Rows whose key is gone are dropped, and the count is the `dropped_confirmations` note on `_sync_log`.

Validate project IDs reads hub `qb_projects` and `project_id_suggestions`, the legacy workbook in `LEGACY_FORECAST_SPREADSHEET_ID`, and QuickBooks payments from 2022-10-01 through the last closed month. It writes `project_id_validation` and `project_id_validation_detail` on the hub. It does not write `project_id_suggestions` or any forecast workbook. Cash is the payment line applied to an invoice. Credit memos, refunds, and journal entries are ignored, and a $0 invoice is skipped. A run that runs out of time stores `PROJECT_ID_VALIDATION_STATE_*` and writes nothing to those two tabs. Run the menu item again to continue. The properties are removed when the tabs are written.

**Forecast v2** reads the legacy workbook and the hub tabs `project_id_suggestions`, `qb_projects`, and `forecast_status`. It does not run Suggest project IDs. Preview writes only `forecast_migration_check` on the hub. Create does that and also makes a new spreadsheet in the hub's Drive folder, then stores the id in `V2_TEST_FORECAST_ID`. Each create makes a new file. Sharing is left as Drive creates it. The sample menu items read `SAMPLE_LEGACY_FORECAST_ID`. The other two read `LEGACY_FORECAST_SPREADSHEET_ID`. Neither changes `FORECAST_SPREADSHEET_ID`.

**Create QuickBooks amounts copy** makes another new spreadsheet, `Cash Flow from QuickBooks — TEST <date>`, and stores its id in `QB_CASH_GRID_ID`. The amounts are the `forecast_status` invoice totals: an open or overdue invoice stays in its due month, and a paid invoice is in the month it was paid. It copies editors and viewers from `V2_TEST_FORECAST_ID` when that property is set, otherwise from the hub. It does not write the legacy workbook or replace `V2_TEST_FORECAST_ID`.

Cash flow sync reads QuickBooks and the v2 forecast, then writes `raw_invoices`, `raw_payments`, `raw_cash`, `forecast_status`, `raw_forecast`, `forecast_exceptions`, and `alerts` on the hub. An active project created within `CONFIG.newProjectWindowDays` (60) whose id is on no v2 forecast row becomes one `project_not_in_forecast` warning. **Install monthly triggers** is what puts the 11th at 6:00 Pacific, and the daily project refresh at 5:00 Pacific, onto the live script. Run it again after a push if a trigger is already installed.

**Run health checks** calls `healthQbo()` and `healthSheets()` and shows both results in a dialog. One failure does not hide the other.

## Script Properties

| Property | Required | Use |
| --- | --- | --- |
| `HUB_SPREADSHEET_ID` | yes | Hub spreadsheet. The script also creates a new v2 test file from Forecast v2 → Create |
| `FORECAST_SPREADSHEET_ID` | for forecast reads | Read-only v2 workbook |
| `LEGACY_FORECAST_SPREADSHEET_ID` | for Validate project IDs and the real v2 migration | Read-only pre-2026 workbook, history from Oct 2022. Not a `SAMPLE_*` property |
| `QBO_CLIENT_ID` | yes | Intuit app |
| `QBO_CLIENT_SECRET` | yes | Intuit app |
| `QBO_REALM_ID` | set by the callback | Company id from `realmId` |
| `QBO_ENV` | no | `production` (default) or `sandbox` |
| `SAMPLE_LEGACY_FORECAST_ID` | for health checks and the sample migration | First sample workbook. Read-only |
| `V2_TEST_FORECAST_ID` | set by Create v2 test copy | Id of the newest typed-forecast test spreadsheet. Not the live forecast |
| `QB_CASH_GRID_ID` | set by Create QuickBooks amounts copy | Id of the newest QuickBooks-amounts comparison file |
| `SAMPLE_V2_FORECAST_ID` | for health checks | Second sample workbook |
| `SLACK_WEBHOOK_URL` | no | Reserved for the notify placeholder |
