/**
 * PLACEHOLDER. Not called by the menu, triggers, or any recipe.
 * Slack delivery stays swappable. This does not POST.
 *
 * A later version should POST alertDigest() to the SLACK_WEBHOOK_URL
 * Script Property (an incoming webhook). Until then it only reports what
 * it would have sent.
 */
function postSlackDigest() {
  var tab = CONFIG.hubTabs.alerts;
  var spreadsheetId = getHubSpreadsheetId();
  var rows = _sheetProperties(spreadsheetId, tab)
    ? objectsFromGrid(_tabValues(spreadsheetId, tab)).rows
    : [];
  var fresh = newAlerts(rows);
  return {
    placeholder: true,
    posted: false,
    alert_count: fresh.length,
    text: alertDigest(fresh),
    webhook_configured: _optionalScriptProperty('SLACK_WEBHOOK_URL') !== '',
  };
}
