/**
 * Pull a spreadsheet snapshot to stdout.
 *
 * The object is the same one readSnapshot() returns in production.
 * Both call normalizeSpreadsheetSnapshot() in src/apps-script/shared/sheet-snapshot.js.
 *
 * Shape:
 * {
 *   spreadsheetId,
 *   sheets: [{
 *     title, sheetId, frozenRows, frozenColumns,
 *     merges,            // Sheets API merge ranges (0-based, end exclusive)
 *     conditionalFormats,
 *     values,            // unformatted, rectangular, aligned to A1
 *     formatted,         // display text, same shape as values
 *     validation         // null or { type, values } per cell
 *   }]
 * }
 *
 * Usage:
 *   GOOGLE_ACCESS_TOKEN=... node scripts/pull-samples.js SPREADSHEET_ID "Cash Flow Forecast"
 *
 * Do not commit the output. /samples is gitignored.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { normalizeSpreadsheetSnapshot } = require('../src/apps-script/shared/sheet-snapshot.js');

const FIELDS = [
  'spreadsheetId',
  'sheets(properties(sheetId,title,gridProperties(frozenRowCount,frozenColumnCount)),merges,conditionalFormats,',
  'data(startRow,startColumn,rowData(values(formattedValue,effectiveValue,userEnteredValue,dataValidation))))',
].join('');

async function pullSamples(spreadsheetId, tabs, token) {
  const params = new URLSearchParams({
    includeGridData: 'true',
    fields: FIELDS,
  });
  for (const tab of tabs) params.append('ranges', `'${String(tab).replaceAll("'", "''")}'`);
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?${params}`;
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const body = await response.json();
  if (!response.ok) {
    const message = body.error && body.error.message ? body.error.message : response.statusText;
    throw new Error(`Sheets API ${response.status}: ${message}`);
  }
  const snapshot = normalizeSpreadsheetSnapshot(body, spreadsheetId);
  const byTitle = new Map(snapshot.sheets.map((sheet) => [sheet.title, sheet]));
  const missing = tabs.filter((tab) => !byTitle.has(tab));
  if (missing.length) throw new Error(`Tabs not found: ${missing.join(', ')}`);
  snapshot.sheets = tabs.map((tab) => byTitle.get(tab));
  return snapshot;
}

const spreadsheetId = process.argv[2];
const tabs = process.argv.slice(3);
const token = process.env.GOOGLE_ACCESS_TOKEN;

if (process.argv[1] && process.argv[1].endsWith('pull-samples.js')) {
  if (!token || !spreadsheetId || tabs.length === 0) {
    console.error('Usage: GOOGLE_ACCESS_TOKEN=... node scripts/pull-samples.js SPREADSHEET_ID TAB [TAB...]');
    process.exit(1);
  }
  pullSamples(spreadsheetId, tabs, token)
    .then((snapshot) => {
      process.stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
    })
    .catch((err) => {
      console.error(err.message || err);
      process.exit(1);
    });
}

export { pullSamples };
