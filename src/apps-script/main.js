/**
 * QBO Sync menu. runCashflowSync and runProjectIdSuggestions are the
 * handlers for the sync menu items; those jobs are separate from this platform.
 */

function onOpen() {
  var ui = SpreadsheetApp.getUi();
  ui.createMenu('QBO Sync')
    .addItem('Connect QuickBooks', 'showConnectSidebar')
    .addItem('Run health checks', 'runHealthChecks')
    .addItem('Refresh QuickBooks projects', 'refreshQbProjects')
    .addItem('Suggest project IDs', 'runProjectIdSuggestions')
    .addItem('Validate project IDs', 'runProjectIdValidation')
    .addItem('Run cash flow sync', 'runCashflowSync')
    .addSubMenu(ui.createMenu('Forecast v2')
      .addItem('Preview v2 migration (sample)', 'previewV2MigrationSample')
      .addItem('Create v2 test copy (sample)', 'createV2TestCopySample')
      .addSeparator()
      .addItem('Preview v2 migration', 'previewV2Migration')
      .addItem('Create v2 test copy', 'createV2TestCopy')
      .addSeparator()
      .addItem('Create QuickBooks amounts copy', 'createQbCashGridCopy'))
    .addItem('Install monthly triggers', 'installTriggers')
    .addItem('Remove triggers', 'removeTriggers')
    .addSeparator()
    .addSubMenu(ui.createMenu('Developer')
      .addItem('Inspect invoice project', 'devInspectInvoiceProject')
      .addItem('Export sample snapshots', 'devExportSnapshots'))
    .addToUi();
}

function runHealthChecks() {
  var lines = [];
  try {
    lines.push('QuickBooks: ' + healthQbo());
  } catch (err) {
    lines.push('QuickBooks: ' + (err && err.message ? err.message : err));
  }
  try {
    lines.push('Sheets:\n' + healthSheets());
  } catch (err) {
    lines.push('Sheets: ' + (err && err.message ? err.message : err));
  }
  SpreadsheetApp.getUi().alert('Health checks', lines.join('\n\n'), SpreadsheetApp.getUi().ButtonSet.OK);
}

function installTriggers() {
  var cashFlow = CONFIG.schedules.cashFlow;
  var projects = CONFIG.schedules.qbProjects;
  _installMonthlyTrigger(cashFlow);
  _installDailyTrigger(projects);
  SpreadsheetApp.getUi().alert(
    'Installed a monthly trigger for ' + cashFlow.handler
    + ' on day ' + cashFlow.day
    + ' at ' + cashFlow.hour + ':00 '
    + CONFIG.timezone
    + ', and a daily trigger for ' + projects.handler
    + ' at ' + projects.hour + ':00 '
    + CONFIG.timezone + '.'
  );
}

function _installMonthlyTrigger(schedule) {
  _removeHandlers([schedule.handler]);
  ScriptApp.newTrigger(schedule.handler)
    .timeBased()
    .onMonthDay(schedule.day)
    .atHour(schedule.hour)
    .nearMinute(0)
    .inTimezone(CONFIG.timezone)
    .create();
}

function _installDailyTrigger(schedule) {
  _removeHandlers([schedule.handler]);
  ScriptApp.newTrigger(schedule.handler)
    .timeBased()
    .everyDays(1)
    .atHour(schedule.hour)
    .nearMinute(0)
    .inTimezone(CONFIG.timezone)
    .create();
}

function removeTriggers() {
  var removed = _removeHandlers(_triggerHandlers());
  SpreadsheetApp.getUi().alert(
    removed
      ? 'Removed ' + removed + ' trigger' + (removed === 1 ? '' : 's') + '.'
      : 'No project triggers were installed.'
  );
}

function _triggerHandlers() {
  return [
    CONFIG.schedules.cashFlow.handler,
    CONFIG.schedules.qbProjects.handler,
    CONFIG.schedules.retainers.handler,
    'runProjectIdSuggestions',
    'onOpen',
  ];
}

function _removeHandlers(names) {
  var wanted = {};
  names.forEach(function (name) { wanted[name] = true; });
  var removed = 0;
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (wanted[trigger.getHandlerFunction()]) {
      ScriptApp.deleteTrigger(trigger);
      removed += 1;
    }
  });
  return removed;
}
