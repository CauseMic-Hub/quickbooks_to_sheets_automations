/**
 * Upsert hub alerts on recipe + alert_type + customer + project + period.
 * Rows whose stored status is anything other than new are left unchanged.
 *
 * @param {object[]} rows Canonical alert records
 * @returns {number} Rows sent to the sheet
 */
function writeAlerts(rows) {
  var tab = CONFIG.hubTabs.alerts;
  var spreadsheetId = getHubSpreadsheetId();
  var existing = _sheetProperties(spreadsheetId, tab)
    ? objectsFromGrid(_tabValues(spreadsheetId, tab)).rows
    : [];
  var toWrite = alertsToWrite(existing, rows || [], new Date().toISOString());
  writeTab(spreadsheetId, tab, alertHeaders(), toWrite, {
    mode: 'upsert',
    keyColumns: ['recipe', 'alert_type', 'customer', 'project', 'period'],
  });
  return toWrite.length;
}
