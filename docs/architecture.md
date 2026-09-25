# Architecture

CauseMic's n8n Cloud workflows live in this repo. n8n runs them. This repo holds the JSON, the recipe config, and the tested transform logic.

## Pipeline

`lib-qbo-fetch` and `lib-qbt-fetch` (later `lib-operating-fetch`) emit canonical records defined in `src/schemas`. `src/transforms` is pure JavaScript: invoice status, retainer balances, and which rows alert. `lib-sheets-write` applies a recipe's write mode. `lib-run-log` appends status. `lib-notify` emails the finance lead.

Source-specific fields stop at the adapter. A January move to Operating's REST API adds an adapter that emits the same records.

## Hub

`HUB_SPREADSHEET_ID` is the only spreadsheet the automations write.

| Tab | Owner | Access |
| --- | --- | --- |
| `raw_*` | automation | replace or upsert, per recipe |
| `*_exceptions` | automation | same write mode as `raw_*` |
| `*_status` | `lib-run-log` | append |
| `_sync_log` | `lib-run-log` | append, shared by every recipe |
| `client_map` | finance | read-only for automation |

The color-coded cash-flow forecast is a different workbook. Nothing in this repo writes to it.

`recipes/*.json` names each recipe's schedule, lookback, sources, hub tabs, write mode, key column, and alerts. `recipes/schema.json` is the config contract. `npm run validate` checks the files.

## Transforms

- Cash flow: `deriveInvoiceStatus` sets `paid` when `balance <= 0`, `overdue` when `due_date` is before the as-of date, and `open` otherwise. Dates are `YYYY-MM-DD` strings.
- Retainers: billable hours only, grouped by customer and project. Remaining hours are `allotment_hours - hours_used`. A remainder below `replenish_threshold` flags `below_threshold`. A negative remainder flags `negative_balance`. `hold` keeps the numbers and clears the flag.
- Billable time with no `client_map` row is an `unmapped` exception and does not alert.

Confirm hour-bank fields against `/samples` before wiring the sheet. Sample CSVs are local only.
