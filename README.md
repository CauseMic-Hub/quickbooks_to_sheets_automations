# QuickBooks → Sheets automations

Source of truth for CauseMic's n8n Cloud workflows. They pull QuickBooks Online and QuickBooks Time into one Google Sheet for finance review.

Business context for agents is in [AGENTS.md](AGENTS.md). The pipeline and hub tab rules are in [docs/architecture.md](docs/architecture.md).

## Setup

1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env` and set:
   - `N8N_API_URL` — n8n Cloud API base for this instance
   - `N8N_API_KEY` — n8n API key
   - `HUB_SPREADSHEET_ID` — the hub spreadsheet, and not the forecast workbook
   - `FORECAST_SPREADSHEET_ID` — the forecast workbook. Automations only read it.
   - `QBO_REALM_ID` — QuickBooks Online company id, used by the QBO health check
3. Copy `config/credentials.example.json` to `config/credentials.json`. Fill in n8n credential **names** for `qbo`, `qbt`, `qbtime`, `sheets`, and `notify`. Leave tokens in n8n Cloud. `credentials.json` and `.env` are gitignored. `npm run n8n:list` prints credential id, name, and type for that file.
4. Put anonymized CSV exports of the real sheets in `/samples` when you have them. That folder is gitignored. Read the files locally; do not commit them.
5. Check the repo:

```bash
npm test
npm run validate
npm run n8n:validate
```

`n8n:list` lists workflows and credentials. `n8n:pull` exports workflows tagged `repo-managed`. `n8n:push` creates or updates those workflows by name and never activates them. `n8n:validate` checks the JSON and prints the n8n-mcp validation steps.

No `npm install` is required. Tests use Node's built-in test runner.

## Layout

```text
workflows/lib|recipes|health   n8n workflow JSON (lib-*, recipe-*, health-*)
recipes/                        one JSON config per scheduled job
src/schemas/                    canonical record JSON Schemas and JSDoc
src/transforms/                 pure functions, node:test, fixtures
config/                         credentials.example.json
scripts/validate-recipes.js     checks /recipes against the hub write rules
docs/                           architecture notes
samples/                        local anonymized sheet exports
```

## Conventions

- Adapters (`lib-<source>-fetch`) emit canonical records. Transforms do not know about QuickBooks field names. Operating can replace a source in January by adding `lib-operating-fetch`.
- Workflow JSON uses `{{cred:qbo}}` style placeholders. Resolve them from `config/credentials.json`.
- Writes go to the hub only, on `raw_*`, `*_exceptions`, `*_status`, and `_sync_log`. `client_map` is read-only. The forecast sheet is never written.
- Recipe config (`schedule`, `lookback`, hub tabs, `write.mode` of `replace` | `append` | `upsert`, `key_column`) lives in `/recipes` and must match `recipes/schema.json`.
- Look up n8n node schemas with n8n-mcp and validate workflows before adding JSON. Do not guess node parameters.
- Keep business rules in `src/transforms`, covered by `npm test`.
