# CauseMic QuickBooks → Sheets

This repo is the source of truth for CauseMic's n8n Cloud automations: workflow JSON, recipe config, and transform logic. CauseMic is a small nonprofit consulting firm. The automations pull QuickBooks data into Google Sheets so finance can review it. They do not close the books or edit human forecasts.

## Use case A — cash flow

Monthly. Pull invoices (paid, overdue, and open) and payments from QuickBooks Online, plus ending cash and payroll from the Balance Sheet and Profit & Loss reports.

The finance lead compares that output to a hand-maintained, color-coded forecast sheet. Leave that forecast untouched. The automation writes data and an exceptions list for a person to review.

Lookback covers paid invoices and payments. Open and overdue invoices are included no matter how old they are. Report figures are as of the end of the lookback period.

## Use case B — retainers

Monthly. Pull billable hours by customer, then project, for the prior month from QuickBooks Time. Compute retainer usage and the remaining balance per project. Flag a project when its remaining balance is below that project's replenish threshold, or when the balance is negative.

Each project has a hold flag on the human-maintained map. When hold is set, still compute usage and remaining balance, and leave the project off the exceptions list and off alerts.

v1 treats each retainer as an hour bank: billable hours against `allotment_hours`. Confirm that against `/samples` before the first live run. If the real retainers are dollar balances, change the transform input. Do not push that conversion into the sheet writer.

## Alerts

Notify the finance lead about overdue invoices, replenish-threshold breaches, and negative balances. Project-lead notifications come later. Held projects do not alert. Unmapped billable time is an exception for review and is not an alert.

## Source adapters

Invoicing and time tracking may move to Operating (REST API) in January. Isolate every source behind a fetch workflow that emits canonical records (`src/schemas`). Transforms accept those records only. Adding Operating means a new `lib-operating-fetch`, not a rewrite of `src/transforms`.

## Architecture

```
lib-<source>-fetch  →  canonical records  →  src/transforms  →  lib-sheets-write  →  lib-run-log / lib-notify
```

- `lib-<source>-fetch` (`lib-qbo-fetch`, `lib-qbt-fetch`, later `lib-operating-fetch`) talks to one source and emits canonical records.
- `src/transforms` holds pure functions. No network, no sheets, no credentials. `node --test` covers them.
- `lib-sheets-write` writes recipe tabs using the recipe's `write.mode` and `write.key_column`.
- `lib-run-log` appends `_sync_log` and the recipe's `*_status` tab.
- `lib-notify` sends the finance-lead alerts listed on the recipe.

Workflow Code nodes load this transform logic. They do not grow a second copy of the business rules.

## Naming

| Prefix | Where | Role |
| --- | --- | --- |
| `lib-*` | `workflows/lib` | Reusable steps (fetch, write, log, notify) |
| `recipe-*` | `workflows/recipes` | One scheduled job. Config is `/recipes/<name>.json` with id `recipe-<name>` |
| `health-*` | `workflows/health` | Checks that a source or the hub is reachable |

Canonical fields and sheet columns are `snake_case`.

## Credentials

Secrets stay in n8n Cloud. This repo never holds tokens, client secrets, or refresh tokens.

Workflow JSON references placeholders: `{{cred:qbo}}`, `{{cred:qbt}}`, `{{cred:sheets}}`, `{{cred:notify}}`. A local resolver reads gitignored `config/credentials.json`, which maps each key to an n8n credential name and non-secret routing (such as the finance-lead address). Copy `config/credentials.example.json` to create it.

## Hub spreadsheet

Every automation write goes to one hub spreadsheet, id in `HUB_SPREADSHEET_ID`.

Machine-owned tabs:

- `raw_*` — canonical extracts and transform outputs
- `*_exceptions` — rows a person reviews
- `*_status` — per-recipe run status (append via `lib-run-log`)
- `_sync_log` — shared run log (append via `lib-run-log`)

`client_map` in the hub is human-maintained and read-only. Recipes may list it under `hub.reads`. The forecast workbook is a different file. Do not write it, and do not add a forecast tab to the hub.

Recipe `write` applies to `raw_*` and `*_exceptions`. `replace` rewrites those tabs each run. `upsert` updates rows with the same `key_column` and keeps the rest. Every row on those tabs includes `key_column`.

`client_map` columns are mapped into project terms before the retainer transform: `customer`, `project`, `allotment_hours`, `replenish_threshold`, `hold`. Sheet headers in `/samples` win if they differ; adapt the mapping in the recipe, not the transform's field names.

## Samples

`/samples` holds anonymized CSV exports of the real sheets. Read them when mapping columns or checking fixtures. Do not commit them.

## n8n

Use n8n-mcp to look up node schemas and validate workflows. Never guess node parameters. Workflow JSON is not in this repo yet.
