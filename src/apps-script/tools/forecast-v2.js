/**
 * Build a v2 test forecast from the legacy workbook.
 * Preview writes only the hub tab forecast_migration_check.
 * Create makes a new spreadsheet. It does not edit the legacy file,
 * FORECAST_SPREADSHEET_ID, or an existing v2 file.
 */

var V2_RETAINER_TAB = 'Retainers (legacy, not migrated)';
var V2_PICKLIST_TAB = 'qb_projects_picklist';
var V2_STATUS_TAB = 'qb_status';

function previewV2MigrationSample() {
  return _runForecastV2({ sample: true, create: false });
}

function previewV2Migration() {
  return _runForecastV2({ sample: false, create: false });
}

function createV2TestCopySample() {
  return _runForecastV2({ sample: true, create: true });
}

function createV2TestCopy() {
  return _runForecastV2({ sample: false, create: true });
}

function _runForecastV2(options) {
  var sample = Boolean(options && options.sample);
  var create = Boolean(options && options.create);
  var recipe = 'forecast-v2-' + (create ? 'create' : 'preview') + (sample ? '-sample' : '');
  return logRun(recipe, function () {
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(5000)) throw new Error('Forecast v2 migration is already running.');
    try {
      return _forecastV2Body(sample, create);
    } finally {
      lock.releaseLock();
    }
  });
}

function _forecastV2Body(sample, create) {
  var started = Date.now();
  var legacyId = sample
    ? _spreadsheetProperty('SAMPLE_LEGACY_FORECAST_ID')
    : getLegacyForecastSpreadsheetId();
  var legacyFile = SpreadsheetApp.openById(legacyId);
  var hubId = getHubSpreadsheetId();
  var createdOn = Utilities.formatDate(new Date(), CONFIG.timezone, 'yyyy-MM-dd');
  var model = buildV2Forecast({
    legacy: _readLegacyForMigration(legacyFile),
    suggestions: _hubMigrationRows(hubId, CONFIG.hubTabs.projectIdSuggestions),
    qbProjects: _hubMigrationRows(hubId, CONFIG.hubTabs.projects),
    forecastStatus: _migrationStatusRows(_hubMigrationRows(hubId, CONFIG.hubTabs.forecastStatus)),
    options: {
      sourceSpreadsheetId: legacyId,
      createdOn: createdOn,
    },
  });
  writeTab(
    hubId,
    CONFIG.hubTabs.forecastMigrationCheck,
    MIGRATION_CHECK_HEADERS,
    model.reconciliation,
    { mode: 'replace' },
  );
  var fileId = '';
  if (create) {
    fileId = _createV2Workbook(model, hubId, legacyFile, createdOn);
    PropertiesService.getScriptProperties().setProperty('V2_TEST_FORECAST_ID', fileId);
  }
  var note = migrationCountNote(model) + ';elapsed_ms=' + (Date.now() - started);
  if (fileId) note += ';spreadsheet=' + fileId;
  _alertForecastV2(model, fileId, sample, create);
  return { row_count: model.reconciliation.length, note: note };
}

function _hubMigrationRows(hubId, tab) {
  if (!_sheetProperties(hubId, tab)) return [];
  return objectsFromGrid(_tabValues(hubId, tab)).rows;
}

function _migrationStatusRows(rows) {
  return (rows || []).map(function (row) {
    return {
      qb_project_id: row.qb_project_id,
      month: _migrationMonthKey(row.month),
      status: row.status,
    };
  });
}

function _migrationMonthKey(value) {
  if (Object.prototype.toString.call(value) === '[object Date]') {
    return Utilities.formatDate(value, 'UTC', 'yyyy-MM');
  }
  if (typeof value === 'number' && isFinite(value)) {
    var utc = new Date(Date.UTC(1899, 11, 30) + Math.round(value) * 86400000);
    return Utilities.formatDate(utc, 'UTC', 'yyyy-MM');
  }
  var text = String(value == null ? '' : value).trim();
  return /^\d{4}-\d{2}/.test(text) ? text.slice(0, 7) : '';
}

function _readLegacyForMigration(file) {
  var cash = file.getSheetByName(CONFIG.forecastTabs.cashFlow);
  if (!cash) throw new Error('Cash Flow Forecast tab was not found.');
  var range = cash.getDataRange();
  return {
    tabs: file.getSheets().map(function (sheet) { return sheet.getName(); }),
    values: range.getValues(),
    formulas: range.getFormulas(),
    backgrounds: range.getBackgrounds(),
  };
}

function _createV2Workbook(model, hubId, legacyFile, createdOn) {
  var ss = SpreadsheetApp.create('Cash Flow Forecast v2 — TEST ' + createdOn);
  var file = DriveApp.getFileById(ss.getId());
  var parents = DriveApp.getFileById(hubId).getParents();
  if (parents.hasNext()) file.moveTo(parents.next());
  _renderV2Workbook(ss, model, hubId, legacyFile, createdOn);
  return ss.getId();
}

function _renderV2Workbook(ss, model, hubId, legacyFile, createdOn) {
  var readme = ss.getSheets()[0];
  readme.setName('README');
  _writeReadme(readme, model.readme);
  var forecast = ss.insertSheet(CONFIG.forecastTabs.cashFlow, 1);
  _writeForecastSheet(forecast, model);
  var summary = ss.insertSheet('Summary', 2);
  _writeSummarySheet(summary, model);
  var legend = ss.insertSheet('Legend', 3);
  _writeLegendSheet(legend, model.legend);
  _copyLegacyRetainers(ss, legacyFile, createdOn);
  var status = ss.insertSheet(V2_STATUS_TAB, ss.getSheets().length);
  status.getRange('A1').setFormula('=IMPORTRANGE("' + hubId + '","forecast_status!A:F")');
  var picklist = ss.insertSheet(V2_PICKLIST_TAB, ss.getSheets().length);
  picklist.getRange('A1').setFormula('=IMPORTRANGE("' + hubId + '","qb_project_picklist!A:B")');
  _validateProjectColumn(forecast, picklist, model.rows.length);
  status.hideSheet();
  picklist.hideSheet();
  ss.setActiveSheet(forecast);
  ss.moveActiveSheet(2);
}

function _writeReadme(sheet, lines) {
  var text = lines && lines.length ? lines : [''];
  sheet.getRange(1, 1, text.length, 1).setValues(text.map(function (line) { return [line]; }));
  sheet.setColumnWidth(1, 740);
  sheet.getRange(1, 1, text.length, 1).setWrap(true);
}

function _monthSerials(months) {
  return months.map(function (month) { return sheetsDateSerial(month + '-01'); });
}

function _writeForecastSheet(sheet, model) {
  var months = model.months;
  var header = model.headers.concat(_monthSerials(months));
  var grid = [header];
  var fills = [];
  model.rows.forEach(function (row) {
    var line = [
      row.client,
      row.project,
      row.qbProjectId,
      row.contractStatus,
      row.contractType,
      row.totalContractValue == null ? '' : row.totalContractValue,
      row.paymentTerms,
      row.notes,
    ];
    var fill = [];
    months.forEach(function (month) {
      var amount = row.amounts[month];
      line.push(amount == null ? '' : amount);
      fill.push(row.fills[month] || null);
    });
    grid.push(line);
    fills.push(fill);
  });
  sheet.getRange(1, 1, grid.length, header.length).setValues(grid);
  if (months.length) {
    sheet.getRange(1, model.headers.length + 1, 1, months.length).setNumberFormat('mmm yyyy');
    var formatRows = Math.max(model.rows.length, 300);
    var amountRange = sheet.getRange(2, model.headers.length + 1, formatRows, months.length);
    amountRange.setNumberFormat('$#,##0.00');
    if (model.rows.length) amountRange.offset(0, 0, model.rows.length, months.length).setBackgrounds(fills);
    _applyStatusFormats(sheet, model, amountRange);
  }
  if (model.rows.length) {
    sheet.getRange(2, 6, model.rows.length, 1).setNumberFormat('$#,##0.00');
  }
  sheet.setFrozenRows(1);
  sheet.setFrozenColumns(3);
  sheet.setColumnWidth(1, 180);
  sheet.setColumnWidth(2, 220);
  sheet.setColumnWidth(3, 280);
}

function _applyStatusFormats(sheet, model, range) {
  var colors = {};
  (model.legend || []).forEach(function (entry) {
    if (entry.color) colors[entry.key] = entry.color;
  });
  var rules = (model.statusFormulas || []).map(function (rule) {
    var builder = SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied(rule.formula)
      .setBackground(colors[rule.key] || '#cccccc')
      .setRanges([range]);
    if (rule.key === 'invoiced') builder.setFontColor('#ffffff');
    return builder.build();
  });
  sheet.setConditionalFormatRules(rules);
}

function _validateProjectColumn(forecast, picklist, rowCount) {
  var height = Math.max(rowCount, 300);
  var rule = SpreadsheetApp.newDataValidation()
    .requireValueInRange(picklist.getRange('A2:A'), true)
    .setAllowInvalid(true)
    .build();
  forecast.getRange(2, 3, height, 1).setDataValidation(rule);
}

function _writeSummarySheet(sheet, model) {
  var months = model.months;
  var width = 1 + months.length;
  var grid = [['Line'].concat(_monthSerials(months))];
  var formulas = [['']];
  (model.summary.rows || []).forEach(function (line) {
    var values = [line.label];
    var formulaRow = [''];
    line.cells.forEach(function (cell) {
      values.push(cell.value == null || cell.value === '' ? '' : cell.value);
      formulaRow.push(cell.formula || '');
    });
    grid.push(values);
    formulas.push(formulaRow);
  });
  sheet.getRange(1, 1, grid.length, width).setValues(grid);
  if (months.length) {
    sheet.getRange(1, 2, 1, months.length).setNumberFormat('mmm yyyy');
    if (grid.length > 1) {
      sheet.getRange(2, 2, grid.length - 1, months.length).setNumberFormat('$#,##0.00');
    }
  }
  for (var row = 1; row < formulas.length; row += 1) {
    var start = 0;
    for (var column = 1; column < formulas[row].length; column += 1) {
      if (!formulas[row][column]) continue;
      if (start === 0) start = column;
    }
    if (!start) continue;
    var slice = formulas[row].slice(start);
    var runStart = -1;
    for (var index = 0; index <= slice.length; index += 1) {
      var hasFormula = index < slice.length && slice[index];
      if (hasFormula && runStart < 0) runStart = index;
      if (!hasFormula && runStart >= 0) {
        sheet.getRange(row + 1, start + runStart + 1, 1, index - runStart)
          .setFormulas([slice.slice(runStart, index)]);
        runStart = -1;
      }
    }
  }
  sheet.setFrozenRows(1);
  sheet.setColumnWidth(1, 220);
}

function _writeLegendSheet(sheet, legend) {
  var rows = [['Status', 'Color', 'How it is set']];
  (legend || []).forEach(function (entry) {
    rows.push([entry.label, entry.color || '', entry.mode === 'automatic' ? 'automatic' : 'manual']);
  });
  sheet.getRange(1, 1, rows.length, 3).setValues(rows);
  if (rows.length > 1) {
    var swatches = [];
    var fonts = [];
    for (var index = 1; index < rows.length; index += 1) {
      var color = rows[index][1] || '#ffffff';
      swatches.push([color]);
      fonts.push([String(color).toLowerCase() === '#000000' ? '#ffffff' : '#000000']);
    }
    var swatchRange = sheet.getRange(2, 2, swatches.length, 1);
    swatchRange.setBackgrounds(swatches);
    swatchRange.setFontColors(fonts);
  }
  sheet.setFrozenRows(1);
  sheet.setColumnWidth(1, 360);
}

function _copyLegacyRetainers(ss, legacyFile, createdOn) {
  var source = legacyFile.getSheetByName(CONFIG.forecastTabs.retainers);
  if (!source) return;
  var copied = source.copyTo(ss);
  copied.setName(V2_RETAINER_TAB);
  copied.insertRowBefore(1);
  var banner = copied.getRange(1, 1);
  banner.setValue(
    'Legacy Retainers tab, copied as-is on ' + createdOn
    + '. This is not the live retainer forecast. Automation is not connected.'
  );
  banner.setWrap(true);
  // copyTo keeps the legacy freeze. A merge that crosses it throws.
  var width = copied.getFrozenColumns() || 4;
  if (width > 1) copied.getRange(1, 1, 1, width).merge();
  copied.setRowHeight(1, 48);
  ss.setActiveSheet(copied);
  ss.moveActiveSheet(5);
}

function _alertForecastV2(model, fileId, sample, create) {
  var counts = model.counts || {};
  var lines = [
    (sample ? 'Sample' : 'Legacy') + ' ' + (create ? 'create' : 'preview'),
    'Month total max difference: ' + counts.monthDiffMax,
    'Carried rows: ' + counts.carried + '; skipped: ' + counts.skipped,
    'Blank-client rows carried: ' + counts.blankClientRows + '; total ' + counts.blankClientTotal,
    'IDs: label ' + counts.label
      + ', manual ' + counts.manual
      + ', blank ' + counts.blank
      + ', inactive ' + counts.inactive
      + ', duplicate ' + counts.duplicate,
    'Formulas carried: ' + counts.formulas,
    'Color disagreements: ' + counts.colorDisagreements,
    'Conditional-format cells: ' + Math.max(counts.carried || 0, 300) * (model.months || []).length
      + ' (data cells ' + counts.formatCells + ')',
    'Hub tab: ' + CONFIG.hubTabs.forecastMigrationCheck,
  ];
  if (!counts.summaryReproduced) lines.push('Summary logic was carried as values.');
  if (fileId) lines.push('New spreadsheet id: ' + fileId);
  var text = lines.join('\n');
  try {
    SpreadsheetApp.getUi().alert('Forecast v2', text, SpreadsheetApp.getUi().ButtonSet.OK);
  } catch (err) {
    console.log(text);
  }
}
