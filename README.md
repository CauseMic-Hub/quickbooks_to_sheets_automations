# QuickBooks → Sheets automations

Source of truth for CauseMic's Google Apps Script project. It pulls QuickBooks Online and QuickBooks Time into one Google Sheet for finance review.

Business context for agents is in [AGENTS.md](AGENTS.md). Sheet layouts are in [docs/source-sheets.md](docs/source-sheets.md) and [docs/sheets-schema.md](docs/sheets-schema.md).

## Setup

1. Install Node.js 20 or newer, and install clasp: `npm install -g @google/clasp`.
2. In the Google account that owns the hub spreadsheet, open [Apps Script settings](https://script.google.com/home/usersettings) and turn on the **Google Apps Script API**.
3. `clasp login` with that account.
4. Bind the project to the hub spreadsheet (Extensions → Apps Script in the hub), then from this repo:

   ```bash
   cp .clasp.json.example .clasp.json
   ```

   Set `scriptId` to the id in Project Settings. `rootDir` stays `src/apps-script`. `.clasp.json` is gitignored. `clasp clone <SCRIPT_ID> --rootDir src/apps-script` is the same link if you would rather start from the remote project.
5. `clasp push`.
6. In the Apps Script editor, open Project Settings → Script Properties and set:

   | Property | Value |
   | --- | --- |
   | `HUB_SPREADSHEET_ID` | Hub spreadsheet. The only file the script writes. |
   | `FORECAST_SPREADSHEET_ID` | Cash flow forecast workbook. Read-only. |
   | `QBO_REALM_ID` | QuickBooks Online company id. |
   | `QBO_CLIENT_ID` | Intuit app client id. |
   | `QBO_CLIENT_SECRET` | Intuit app client secret. |
   | `SAMPLE_LEGACY_FORECAST_ID` | Private legacy forecast. Read by the developer export. |
   | `SAMPLE_V2_FORECAST_ID` | Private v2 forecast. Read by the developer export. |

7. In the Intuit developer app, register this redirect URI (the OAuth2 library's `/usercallback` URL):

   ```text
   https://script.google.com/macros/d/{SCRIPT_ID}/usercallback
   ```

   `{SCRIPT_ID}` is the same id as in `.clasp.json`.
8. Open the hub spreadsheet, use the **QBO Sync** menu, and choose **Connect QuickBooks**. Approve the Intuit consent screen with the company that matches `QBO_REALM_ID`. The first run that exports snapshots also asks for Drive access.
9. Sample spreadsheets stay private. Do not publish them. To refresh local fixtures, use **QBO Sync → Developer → Export sample snapshots**, then download `legacy.json` and `v2.json` from the QBO Automation Drive folder into `fixtures/live/`. That folder is gitignored.

`npm test` needs no `npm install`. Tests use Node's built-in runner.

## QB Project ID dropdown

The forecast workbook stays read-only. These steps are done once, by hand, in the v2 forecast. Do them after **QBO Sync → Refresh QuickBooks projects** has written the hub tab, and after **QBO Sync → Install monthly triggers** so the list refreshes daily at 5:00 Pacific.

1. Run **QBO Sync → Refresh QuickBooks projects** so `qb_project_picklist` includes the fixed first row `Manual (no QuickBooks project)` and then the active projects.
2. In the v2 forecast, add a hidden tab `qb_projects_picklist` whose A1 is `=IMPORTRANGE("<HUB_SPREADSHEET_ID>", "qb_project_picklist!A:B")`, and allow access once. `<HUB_SPREADSHEET_ID>` is the hub id from Script Properties. Create v2 test copy does this itself.
3. On the Cash Flow Forecast tab, select the QB Project ID column below the header. Data validation → Dropdown (from a range) → `qb_projects_picklist!A2:A`. Set "If the data is invalid" to **Show a warning**, not **Reject**, so an inactive id or a plain number stays in the cell. Create v2 test copy does this itself.
4. Choose **Manual (no QuickBooks project)** when the row is not a QuickBooks project. Those rows are left out of invoice matching. A typed `manual` in `project_id_suggestions` column `confirmed_project_id` is the same choice.
5. Existing rows can keep their numeric ids. No conversion is needed.

## Dev loop

```text
edit → npm test → clasp push → QBO Sync menu
```

`npm test` runs the pure functions in `src/apps-script/shared`. `clasp push` uploads `src/apps-script` only. After a push, run the job from the **QBO Sync** menu on the hub spreadsheet, then read `_sync_log` for that run's status.

To refresh the private forecast fixtures:

1. **QBO Sync → Developer → Export sample snapshots**. This is not on the main menu. It reads the Cash Flow Forecast and Retainers tabs from `SAMPLE_LEGACY_FORECAST_ID` and `SAMPLE_V2_FORECAST_ID` (a full spreadsheet URL is accepted) and writes `legacy.json` and `v2.json` (each with `pulled_at`) into the QBO Automation Drive folder.
2. Download those two files into `fixtures/live/`.
3. `npm test` again. The live comparison runs when both files are present.

`scripts/pull-samples.js` is an optional alternative if you already have a Google access token. It prints the same snapshot shape to stdout. Do not commit the output.

```bash
GOOGLE_ACCESS_TOKEN=... node scripts/pull-samples.js SPREADSHEET_ID "Cash Flow Forecast" "Retainers"
```

## Trigger ownership

Installable triggers run as the Google account that created them. That account's authorization is what the run uses, including the QuickBooks connection made from **Connect QuickBooks**.

Create triggers from the account that should own the monthly jobs (QBO Sync menu → **Install monthly triggers**). Removing them and installing again from a different account changes the owner. A trigger does not pick up another user's QuickBooks grant.

The simple `onOpen` menu runs as whoever opened the spreadsheet. **Install triggers** also adds an installable `onOpen` on the hub so the menu is created under the trigger owner's authority.

## Layout

```text
src/apps-script/          clasp rootDir (this tree is what clasp push uploads)
  appsscript.json         V8, Advanced Sheets service, OAuth2 library
  main.js                 QBO Sync menu, Developer submenu, trigger install and remove
  config.js               tab names, lookback, tolerances; ids from Script Properties
  shared/                 pure functions, unit-tested
test/                     node:test; requires src/apps-script/shared
src/schemas/              canonical record JSON Schemas and JSDoc
recipes/                  one JSON config per scheduled job
fixtures/live/            private forecast snapshots (gitignored)
samples/                  local anonymized CSV/XLSX exports (gitignored)
archive/n8n/              retired n8n Cloud workflows and scripts
```

## Conventions

- Adapters emit canonical records. Transforms do not know about QuickBooks field names. Operating or Bonsai can replace a source in January by adding an adapter beside `qbo.js`.
- Writes go to the hub, on `raw_*`, `qb_projects`, `qb_project_picklist`, `*_exceptions`, `*_status`, `alerts`, `_sync_log`, and `forecast_migration_check`. `client_map` is read-only. The live forecast, the legacy forecast, and the per-client retainer workbooks are never edited. **Forecast v2 → Create v2 test copy** is the exception: it creates a new spreadsheet and saves the id in `V2_TEST_FORECAST_ID`.
- A forecast row is one client plus one project. Invoice numbers are not a row key. Parse sheets by header label (`src/apps-script/shared/sheet-parse.js`).
- Alert rows are written to the hub `alerts` tab. Slack delivery comes later and stays swappable.
- No secrets in code or in git. Script Properties only.
- Keep business rules in `src/apps-script/shared`, covered by `npm test`.
