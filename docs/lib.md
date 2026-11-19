# Library workflows

This describes the retired n8n libraries. The workflow JSON is in `archive/n8n/workflows`. The live runner is Google Apps Script. See `AGENTS.md`.

Each file in `archive/n8n/workflows/lib` is a sub-workflow. It starts with an Execute Workflow Trigger and declares typed inputs. Nothing here is published. `n8n:push` resolves `{{cred:*}}` and `{{env:*}}` and injects the transform named in a Code node's `@source` note. The `jsCode` stored in git is a stub; the file that was under `src/transforms` (now `src/apps-script/shared`) is the logic.

Code nodes cannot read credentials. Fetches use the HTTP Request node (or Google Sheets / Slack) so the credential stays on that node.

| Workflow | Credential | Writes |
| --- | --- | --- |
| `lib-qbo-fetch` | `{{cred:qbo}}` (`quickBooksOAuth2Api`) | nothing |
| `lib-qbtime-fetch` | `{{cred:qbtime}}` (Header Auth) | nothing |
| `lib-sheets-write` | `{{cred:sheets}}` | the tab you pass |
| `lib-run-log` | `{{cred:sheets}}` | hub `_sync_log` |
| `lib-alerts` | `{{cred:sheets}}` | hub `alerts` |
| `lib-notify` | `{{cred:sheets}}`, `{{cred:slack}}` | nothing; posts to Slack |

`lib-notify` is a placeholder. No recipe calls it. The alert format will be redesigned.

## QuickBooks Online projects

A QuickBooks project is a Customer. The v3 API does not have a Project entity you can query. Read `Customer` and treat a row as a project when `IsProject` is true. `IsProject` is read-only: creating a sub-customer with `Job: true` does not set it. The company has to turn that sub-customer into a project in QuickBooks (or through the project-management GraphQL API). A sub-customer with `Job: true` and `IsProject: false` is a job, and this adapter does not emit it as a project.

`ParentRef` is the parent customer. `FullyQualifiedName` looks like `Parent:Project`.

Invoices billed to a project usually put that project's customer id in `CustomerRef`. From minor version 69, an invoice can also carry `ProjectRef`. This workflow sends `minorversion=75`.

Resolution order for `invoice.project_id`:

1. `ProjectRef.value` when that id is a project customer.
2. Otherwise `CustomerRef.value` when that customer has `IsProject` true.
3. Otherwise null. A Projects page id on `ProjectRef` is ignored. The customer name stays on `invoice.customer`. When the bill-to customer is a project, `customer` is the parent customer's display name and `project` is the project's display name.

Payments are still customer-level. They have `CustomerRef` and `Line[].LinkedTxn` pointing at invoices, and they may also have `ProjectRef`. `payment.project_id` is:

1. `ProjectRef.value` when that id is a project customer.
2. Otherwise `CustomerRef.value` when that customer is a project.
3. Otherwise the `project_id` shared by every linked invoice, when those invoices were fetched in the same run and they all agree.
4. Otherwise null.

`entity` `Customer` or `Project` returns canonical project records (`source_system`, `source_id`, `customer`, `project_name`, `active`) for customers with `IsProject` true. Set `includeProjects` on an Invoice or Payment run to append those project records after the entity records.

The customer lookup is `SELECT * FROM Customer WHERE Active IN (true, false)` so inactive projects still resolve. An invoice `where` clause is not applied to that lookup.

## lib-qbo-fetch

Realm id is `QBO_REALM_ID`. The OAuth credential holds the realm, and the HTTP Request node cannot read it back.

n8n-mcp `validate_node` (runtime profile) accepts HTTP Request `authentication: predefinedCredentialType` with `nodeCredentialType: quickBooksOAuth2Api`. The same credential is what `health-qbo` uses. The native QuickBooks node has no generic query operation and no CompanyInfo operation, so entity and report calls both go through HTTP Request.

### Inputs

| Input | Type | Use |
| --- | --- | --- |
| `mode` | string | `entity` or `report` |
| `entity` | string | `Invoice`, `Payment`, `Customer`, or `Project` |
| `where` | string | QBO WHERE clause without the word WHERE. Applied to the requested entity. Quote values the way QBO expects (`Balance > '0'`). |
| `startDate` | string | `YYYY-MM-DD`. Added as `TxnDate >=` for Invoice and Payment. |
| `endDate` | string | `YYYY-MM-DD`. Added as `TxnDate <=` for Invoice and Payment. |
| `asOf` | string | `YYYY-MM-DD` for invoice status. Falls back to `endDate`. Required for `entity: Invoice`. |
| `reportName` | string | `BalanceSheet` or `ProfitAndLoss` |
| `reportParams` | object | Extra report query params (`start_date`, `end_date`, `accounting_method`, …). `minorversion` 75 is always sent. |
| `includeProjects` | boolean | On an Invoice or Payment run, also return project records. |

### Entity mode

`SELECT * FROM {Entity} … STARTPOSITION n MAXRESULTS 1000`. The HTTP Request node updates `STARTPOSITION` from the previous page and stops when the page has fewer than 1000 rows. Invoice and Payment runs also page customers (and the other transaction) so project ids and paid dates can be filled.

Invoice `status` uses the same rule as `deriveInvoiceStatus`: `paid` when `Balance <= 0`, `overdue` when `DueDate` is before `asOf`, otherwise `open`. `paid_date` is the latest linked payment `TxnDate` when the invoice is paid, and null otherwise. A partial payment does not set `paid_date`.

### Report mode

`GET /v3/company/{realm}/reports/{reportName}`.

One call returns one report, so the workflow item is an extract, not a cash snapshot:

- Balance Sheet: `{ report, as_of, ending_cash }`. Ending cash is the `BankAccounts` section total, or a row named Total Bank Accounts, Cash and cash equivalents, or Total Cash.
- Profit & Loss: `{ report, as_of, payroll_out, other_out }`. Payroll is expense rows whose label matches payroll, wage, salary, or compensation. `other_out` is total expenses minus that, floored at zero. Both are positive amounts.

`toCashSnapshot({ asOf, balanceSheet, profitAndLoss })` in `src/apps-script/shared/qbo.js` builds the canonical cash snapshot once both reports have been fetched.

### Output

One item per canonical record.

- Invoice → invoice records, then project records when `includeProjects` is true.
- Payment → payment records, then project records when `includeProjects` is true.
- Customer or Project → project records only.

## QuickBooks Time

QuickBooks Time is the TSheets API, not QuickBooks Online. There is no built-in n8n node and no `quickBooksOAuth2Api` for it. Base URL: `https://rest.tsheets.com/api/v1`.

Auth is OAuth 2.0. Send `Authorization: Bearer <token>` on every request ([TSheets API docs](https://tsheetsteam.github.io/api_docs/)). In n8n that is a Header Auth credential (header name `Authorization`, value `Bearer <token>`), referenced as `{{cred:qbtime}}`. It is a different credential from `{{cred:qbo}}`. This repo has no `.env`, so the live credential list was not checked. The workflow is tested against fixtures in `test/fixtures/qbtime-pages.json`. If the instance has no QuickBooks Time credential, leave the workflow unpushed.

### Timesheets

`GET /timesheets`. `start_date` is required (unless you pass `ids` or `modified_since`) and is `YYYY-MM-DD`. `end_date` is optional, same format. `on_the_clock` defaults to `no`, so a clocked-in entry is left out; this workflow sends `no`. `supplemental_data` defaults to `yes` and is sent as `yes`.

The response is `results.timesheets` keyed by id, plus `supplemental_data.jobcodes` and `supplemental_data.users` for ids referenced by those timesheets. `more: true` means another page. `limit` max is 200 (the older `per_page` max is 50). This workflow sends `limit=200` and increments `page` until `more` is not true.

A timesheet does not have its own `billable` flag. `supplemental_data.jobcodes[jobcode_id].billable` is the boolean. `billable_rate` is on the jobcode and is ignored. Duration is seconds; hours are `duration / 3600`, rounded to 4 decimal places. `source_system` is `qbt`.

Jobcodes form a tree. `parent_id` 0 is the top. A top-level jobcode is the customer and `project` is null. A child jobcode is the project; the customer is the root ancestor's name. Supplemental data only includes jobcodes the timesheets reference, so a parent can be missing. The workflow also pages `GET /jobcodes?parent_ids=-1&type=all&active=both`. `parent_ids=-1` returns every level. Default `type` would be `regular` only, so `type=all` is set on purpose.

Inactive timesheets (`active` 0 or false) are dropped.

## lib-qbtime-fetch

### Inputs

| Input | Type | Use |
| --- | --- | --- |
| `startDate` | string | `YYYY-MM-DD`. Sent as `start_date`. Required by the API. |
| `endDate` | string | `YYYY-MM-DD`. Sent as `end_date`. |

### Output

One canonical time entry per active timesheet: `source_system`, `source_id`, `date`, `user`, `customer`, `project`, `hours`, `billable`.

## lib-sheets-write

### Inputs

| Input | Type | Use |
| --- | --- | --- |
| `spreadsheetId` | string | Hub spreadsheet id. This workflow does not pick a second workbook. |
| `tab` | string | Tab name. |
| `mode` | string | `replace`, `append`, or `upsert` |
| `keyColumn` | string | Match column for `upsert`. The Google Sheets node matches one column. |
| `rows` | array | Objects to write. |

`replace` clears the whole sheet with "keep first row" on, so row 1 (the header) stays and the rows below it are removed, then the new rows are appended. The tab needs that header row already.

Every row gets `synced_at` (ISO timestamp). Arrays and objects are JSON text, because a cell holds one value. Values are written with cell format RAW (not "let Google Sheets format").

### Output

The Google Sheets append or append-or-update response.

## lib-run-log

### Inputs

| Input | Type | Use |
| --- | --- | --- |
| `spreadsheetId` | string | Hub id. |
| `recipe` | string | Recipe name. |
| `started_at` | string | ISO timestamp. |
| `finished_at` | string | ISO timestamp. |
| `row_count` | number | Rows handled. |
| `status` | string | `success` or `error`, or whatever the caller records. |
| `error` | string | Empty on success. |

### Output

Appends one row to `_sync_log`: `recipe`, `started_at`, `finished_at`, `row_count`, `status`, `error`. RAW.

### Error Trigger

The workflow also has an Error Trigger. In n8n, set this workflow as another workflow's error workflow. That path has no `spreadsheetId` input, so it appends to `HUB_SPREADSHEET_ID`. `recipe` is the failed workflow's name, `status` is `error`, `error` is the execution error message, and `row_count` is 0.

## lib-alerts

### Inputs

| Input | Type | Use |
| --- | --- | --- |
| `spreadsheetId` | string | Hub id. |
| `rows` | array | Canonical alert records (`created_at`, `recipe`, `severity`, `alert_type`, `customer`, `project`, `period`, `message`, `lead`, `status`). |

### Output

Upserts the hub `alerts` tab. The Google Sheets node matches a single column, so the composite key `recipe + alert_type + customer + project + period` is stored as `alert_key` (fields joined with the unit separator). Reruns update the same row.

Rows already on the tab whose `status` is anything other than `new` are omitted from the write, so a status a person changed is left as they left it. Rows this workflow writes always have `status` `new`, plus `synced_at`. RAW.

## lib-notify (placeholder)

Do not connect this workflow to a recipe. It is a stand-in until the alert format is redesigned. Delivery is meant to stay swappable.

### Inputs

| Input | Type | Use |
| --- | --- | --- |
| `spreadsheetId` | string | Hub id. |
| `channel` | string | Slack channel name (for example `#finance`). |

### Output

Reads the `alerts` tab, keeps rows with `status` `new`, and posts one digest message through the Slack node with `{{cred:slack}}` (`slackOAuth2Api`). If there are no `new` rows, it does not post. The digest text is built by `src/apps-script/shared/notify.js`.
