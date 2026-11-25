/**
 * A comparison workbook. Amounts are QuickBooks invoice totals from
 * forecast_status. It does not read or write the legacy forecast, and it
 * does not replace V2_TEST_FORECAST_ID.
 */

function createQbCashGridCopy() {
  return logRun('qb-cash-grid', function () {
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(5000)) throw new Error('QuickBooks cash grid is already running.');
    try {
      return _qbCashGridBody();
    } finally {
      lock.releaseLock();
    }
  });
}

function _qbCashGridBody() {
  var hubId = getHubSpreadsheetId();
  var createdOn = Utilities.formatDate(new Date(), CONFIG.timezone, 'yyyy-MM-dd');
  var year = String(V2_CARRY_FROM || '2026-01').slice(0, 4);
  var model = buildQbCashGrid({
    year: year,
    createdOn: createdOn,
    projects: _hubMigrationRows(hubId, CONFIG.hubTabs.projects),
    statusRows: _hubMigrationRows(hubId, CONFIG.hubTabs.forecastStatus),
  });
  var ss = SpreadsheetApp.create('Cash Flow from QuickBooks — TEST ' + createdOn);
  var file = DriveApp.getFileById(ss.getId());
  var parents = DriveApp.getFileById(hubId).getParents();
  if (parents.hasNext()) file.moveTo(parents.next());
  _renderQbCashGrid(ss, model, hubId);
  var shareSource = _optionalScriptProperty('V2_TEST_FORECAST_ID');
  var sharedFrom = shareSource || hubId;
  _copyFileSharing(sharedFrom, file);
  PropertiesService.getScriptProperties().setProperty('QB_CASH_GRID_ID', ss.getId());
  var total = 0;
  Object.keys(model.totals || {}).forEach(function (month) {
    total += model.totals[month] || 0;
  });
  var message = [
    'QuickBooks amounts copy',
    'Rows: ' + model.rows.length,
    'Year: ' + model.year,
    'Invoice total: ' + Math.round(total * 100) / 100,
    'Shared from the same people as the comparison file.',
    'New spreadsheet id: ' + ss.getId(),
  ].join('\n');
  try {
    SpreadsheetApp.getUi().alert('QuickBooks cash grid', message, SpreadsheetApp.getUi().ButtonSet.OK);
  } catch (err) {
    console.log(message);
  }
  return {
    row_count: model.rows.length,
    note: 'rows=' + model.rows.length + ';year=' + model.year + ';spreadsheet=' + ss.getId(),
  };
}

function _renderQbCashGrid(ss, model, hubId) {
  var readme = ss.getSheets()[0];
  readme.setName('README');
  _writeReadme(readme, model.readme);
  var forecast = ss.insertSheet(CONFIG.forecastTabs.cashFlow, 1);
  _writeQbCashSheet(forecast, model);
  var summary = ss.insertSheet('Summary', 2);
  _writeQbCashSummary(summary, model);
  var legend = ss.insertSheet('Legend', 3);
  _writeLegendSheet(legend, model.legend);
  var status = ss.insertSheet(V2_STATUS_TAB, ss.getSheets().length);
  status.getRange('A1').setFormula('=IMPORTRANGE("' + hubId + '","forecast_status!A:F")');
  _applyStatusFormats(forecast, model, forecast.getRange(
    2,
    model.headers.length + 1,
    Math.max(model.rows.length, 300),
    model.months.length,
  ));
  status.hideSheet();
  ss.setActiveSheet(forecast);
  ss.moveActiveSheet(2);
}

function _writeQbCashSheet(sheet, model) {
  var header = model.headers.concat(_monthSerials(model.months));
  var grid = [header];
  model.rows.forEach(function (row) {
    var line = [row.client, row.project, row.qbProjectId];
    model.months.forEach(function (month) {
      var amount = row.amounts[month];
      line.push(amount == null ? '' : amount);
    });
    grid.push(line);
  });
  if (!model.rows.length) grid.push(header.map(function () { return ''; }));
  sheet.getRange(1, 1, grid.length, header.length).setValues(grid);
  sheet.getRange(1, model.headers.length + 1, 1, model.months.length).setNumberFormat('mmm yyyy');
  var height = Math.max(model.rows.length, 1);
  sheet.getRange(2, model.headers.length + 1, height, model.months.length).setNumberFormat('$#,##0.00');
  sheet.setFrozenRows(1);
  sheet.setFrozenColumns(3);
  sheet.setColumnWidth(1, 180);
  sheet.setColumnWidth(2, 220);
  sheet.setColumnWidth(3, 280);
}

function _writeQbCashSummary(sheet, model) {
  var width = 1 + model.months.length;
  var values = [['Line'].concat(_monthSerials(model.months)), ['Cash In']];
  var formulas = [];
  var lastRow = Math.max(2, model.rows.length + 1);
  model.months.forEach(function (month, index) {
    var column = columnToA1(model.headers.length + index);
    values[1].push('');
    formulas.push("=SUM('Cash Flow Forecast'!" + column + '2:' + column + lastRow + ')');
  });
  sheet.getRange(1, 1, 2, width).setValues(values);
  if (formulas.length) sheet.getRange(2, 2, 1, formulas.length).setFormulas([formulas]);
  sheet.getRange(1, 2, 1, model.months.length).setNumberFormat('mmm yyyy');
  sheet.getRange(2, 2, 1, model.months.length).setNumberFormat('$#,##0.00');
  sheet.setFrozenRows(1);
  sheet.setColumnWidth(1, 220);
}

function _copyFileSharing(sourceId, target) {
  if (!sourceId) return;
  var source = DriveApp.getFileById(sourceId);
  try {
    target.setSharing(source.getSharingAccess(), source.getSharingPermission());
  } catch (err) {
    console.log(err);
  }
  var editors = source.getEditors().map(function (user) { return user.getEmail(); }).filter(Boolean);
  var viewers = source.getViewers().map(function (user) { return user.getEmail(); }).filter(Boolean);
  if (editors.length) target.addEditors(editors);
  if (viewers.length) target.addViewers(viewers);
}
