# Archived n8n workflows

CauseMic started these automations on n8n Cloud. The trial ended, and a paid n8n host was more machinery than this job needs. Google Apps Script runs on Google's side, with no server to keep up, so the live project moved there.

What is in this folder is the last n8n export: workflow JSON under `workflows/`, the `n8n:list`, `n8n:pull`, `n8n:push`, and `n8n:validate` scripts, and `credentials.example.json` (n8n credential names, not tokens). None of it is pushed or scheduled anymore.

The business rules did not move with the runner. Canonical schemas stay in `src/schemas`. Pure transforms now live in `src/apps-script/shared` and are covered by `npm test`. Sheet layouts are still `docs/source-sheets.md` and `docs/sheets-schema.md`.
