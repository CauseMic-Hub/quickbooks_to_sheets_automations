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
4. Put anonymized CSV or XLSX exports of the real sheets in `/samples` when you have them. That folder is gitignored. Read the files locally; do not commit them. Column layouts are in [docs/source-sheets.md](docs/source-sheets.md).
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
src/transforms/                 pure functions, including sheet-parse.js; node:test; fixtures
config/                         credentials.example.json
scripts/validate-recipes.js     checks /recipes against the hub write rules
docs/                           architecture and source-sheet layouts
samples/                        local anonymized CSV/XLSX exports (gitignored)
```

## Conventions

- Adapters (`lib-<source>-fetch`) emit canonical records. Transforms do not know about QuickBooks field names. Operating or Bonsai can replace a source in January by adding `lib-operating-fetch` or `lib-bonsai-fetch`.
- Workflow JSON uses `{{cred:qbo}}` style placeholders. Resolve them from `config/credentials.json`.
- Writes go to the hub only, on `raw_*`, `qb_projects`, `*_exceptions`, `*_status`, `alerts`, and `_sync_log`. `client_map` is read-only. The forecast workbook, its Retainers tab, and the per-client retainer workbooks are never written.
- A forecast row is one client plus one project. Invoice numbers are not a row key. Parse sheets by header label (`src/transforms/sheet-parse.js`).
- Alert rows are written to the hub `alerts` tab. Slack delivery comes later and stays swappable.
- Recipe config (`schedule`, `lookback`, hub tabs, `write.mode` of `replace` | `append` | `upsert`, `key_column`) lives in `/recipes` and must match `recipes/schema.json`.
- Always use n8n-mcp to look up node schemas and validate workflows. Never guess node parameters.
- Keep business rules in `src/transforms`, covered by `npm test`.
