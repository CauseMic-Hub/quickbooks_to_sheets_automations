/**
 * Run settings. Spreadsheet and QuickBooks ids are Script Properties.
 * Do not hardcode them here.
 */
// First row of qb_project_picklist. A forecast cell with this label is not a QuickBooks project.
var QB_PROJECT_MANUAL_LABEL = 'Manual (no QuickBooks project)';

var CONFIG = {
  timezone: 'America/Los_Angeles',
  qbProjectManualLabel: QB_PROJECT_MANUAL_LABEL,
  forecastLayout: 'v2',
  lookback: { unit: 'months', count: 1 },
  amountTolerance: 1,
  // Starting scores for Validate project IDs. Change them only after a run
  // report, not to make one workbook look better.
  projectIdValidation: {
    historyStart: '2022-10',
    strongWithin1: 0.7,
    strongTotalDiffPct: 10,
    partialWithin1: 0.3,
    splitLift: 0.2,
  },
  retainerThreshold: 5000,
  // Both the client and the project must score at least this high.
  // An exact normalized match is high confidence. Anything lower that still
  // clears this floor is low confidence. Below it, the suggestion is blank.
  projectIdMatch: { minScore: 0.72 },
  newProjectWindowDays: 60,
  schedules: {
    cashFlow: { handler: 'runCashflowSync', day: 11, hour: 6 },
    retainers: { handler: 'runRetainerSync', day: 3, hour: 7 },
    qbProjects: { handler: 'refreshQbProjects', hour: 5 },
  },
  forecastTabs: {
    cashFlow: 'Cash Flow Forecast',
    retainers: 'Retainers',
  },
  reads: {
    clientMap: 'client_map',
  },
  hubTabs: {
    projects: 'qb_projects',
    projectPicklist: 'qb_project_picklist',
    projectIdSuggestions: 'project_id_suggestions',
    projectIdValidation: 'project_id_validation',
    projectIdValidationDetail: 'project_id_validation_detail',
    invoices: 'raw_invoices',
    payments: 'raw_payments',
    cash: 'raw_cash',
    forecast: 'raw_forecast',
    forecastExceptions: 'forecast_exceptions',
    forecastStatus: 'forecast_status',
    forecastMigrationCheck: 'forecast_migration_check',
    cashFlowStatus: 'cash_flow_status',
    timeMonthly: 'raw_time_monthly',
    retainerStatus: 'retainer_status',
    retainerEntries: 'retainer_entries',
    alerts: 'alerts',
    syncLog: '_sync_log',
  },
};

function getHubSpreadsheetId() {
  return _spreadsheetProperty('HUB_SPREADSHEET_ID');
}

function getForecastSpreadsheetId() {
  return _spreadsheetProperty('FORECAST_SPREADSHEET_ID');
}

function getLegacyForecastSpreadsheetId() {
  if (_optionalScriptProperty('LEGACY_FORECAST_SPREADSHEET_ID') === '') {
    throw new Error(
      'Script Property LEGACY_FORECAST_SPREADSHEET_ID is not set. '
      + 'Set it to the pre-2026 cash flow workbook, the one whose Cash Flow Forecast tab starts in Oct 2022. '
      + 'Do not point this at SAMPLE_LEGACY_FORECAST_ID or at FORECAST_SPREADSHEET_ID.'
    );
  }
  return _spreadsheetProperty('LEGACY_FORECAST_SPREADSHEET_ID');
}

function getQboRealmId() {
  return _scriptProperty('QBO_REALM_ID');
}

function getQboClientId() {
  return _scriptProperty('QBO_CLIENT_ID');
}

function getQboClientSecret() {
  return _scriptProperty('QBO_CLIENT_SECRET');
}

function getQboEnv() {
  var value = _optionalScriptProperty('QBO_ENV');
  return value || 'production';
}

function _scriptProperty(name) {
  var value = _optionalScriptProperty(name);
  if (value === '') {
    throw new Error('Script Property ' + name + ' is not set');
  }
  return value;
}

function _optionalScriptProperty(name) {
  var value = PropertiesService.getScriptProperties().getProperty(name);
  if (value == null) return '';
  return String(value).trim();
}

if (typeof module !== 'undefined') {
  module.exports = {
    QB_PROJECT_MANUAL_LABEL: QB_PROJECT_MANUAL_LABEL,
  };
}

function _spreadsheetProperty(name) {
  var value = _scriptProperty(name).replace(/#.*/, '').trim();
  var fromUrl = value.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  var id = fromUrl ? fromUrl[1] : value;
  if (!/^[a-zA-Z0-9-_]{20,}$/.test(id)) {
    throw new Error(
      'Script Property ' + name + ' must be a spreadsheet id, or a full Google Sheets URL. '
      + 'Open the forecast spreadsheet, copy the id between /d/ and /edit, and paste only that into the property.'
    );
  }
  return id;
}
