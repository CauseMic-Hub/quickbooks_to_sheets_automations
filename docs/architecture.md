# Architecture

CauseMic's n8n Cloud workflows live in this repo. n8n runs them. This repo holds the JSON, the recipe config, and the tested transform logic.

## Pipeline

`lib-qbo-fetch` and `lib-qbt-fetch` (later `lib-operating-fetch` or `lib-bonsai-fetch`) emit canonical records defined in `src/schemas`. `src/transforms` is pure JavaScript: invoice status, sheet parsing, and which rows become alerts. `lib-sheets-write` applies a recipe's write mode. `lib-run-log` appends status. `lib-alerts` writes rows to the hub `alerts` tab. Slack delivery is a later, swappable step.

Source-specific fields stop at the adapter. A January move to Operating or Bonsai adds an adapter that emits the same records.

## Hub

`HUB_SPREADSHEET_ID` is the only spreadsheet the automations write.

| Tab | Owner | Access |
| --- | --- | --- |
| `raw_*` | automation | replace, append, or upsert, per recipe |
| `qb_projects` | automation | QuickBooks projects for forecast matching |
| `*_exceptions` | automation | same write mode as `raw_*` |
| `*_status` | `lib-run-log` | append |
| `alerts` | `lib-alerts` | alert rows; delivery is separate |
| `_sync_log` | `lib-run-log` | append, shared by every recipe |
| `client_map` | finance | read-only for automation |

The cash flow forecast, its Retainers tab, and the per-client retainer workbooks are other files. Nothing in this repo writes to them. Parse them by header label. See [source-sheets.md](source-sheets.md).

A forecast row is one client plus one project. Prefer a `QB Project ID` column when it exists. Otherwise fuzzy-match on normalized client, project, month, and amount, and flag uncertain matches.

`recipes/*.json` names each recipe's schedule, lookback, sources, hub tabs, write mode (`replace`, `append`, or `upsert`), key column, and alert types. `recipes/schema.json` is the config contract. `npm run validate` checks the files.

## Transforms

- Sheet parsing: `src/transforms/sheet-parse.js` finds a header by label, forward-fills merged year cells, builds `YYYY-MM` keys, and parses currency strings. `-` is null.
- Cash flow: `deriveInvoiceStatus` sets `paid` when `balance <= 0`, `overdue` when `due_date` is before the as-of date, and `open` otherwise. Dates are `YYYY-MM-DD` strings.
- Retainers: billable hours by customer and project, combined with the Retainers tab (one hourly rate, contract value, total paid, earned to date) to project remaining dollars. `evaluateRetainers` is an earlier hour-bank draft and is not that projection.

Sample CSV and XLSX files are local only.
