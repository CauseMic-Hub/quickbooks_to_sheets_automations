/**
 * Hub reads and writes. readSnapshot() returns the same JSON shape as
 * scripts/pull-samples.js. writeTab() batches a grid; it does not loop cells.
 */

/**
 * @param {string} spreadsheetId
 * @param {string[]} tabs
 */
function readSnapshot(spreadsheetId, tabs) {
  if (!spreadsheetId) throw new Error('spreadsheetId is required');
  if (!Array.isArray(tabs) || tabs.length === 0) throw new Error('tabs are required');
  var propsByTitle = _snapshotSheetProperties(spreadsheetId);
  var missing = tabs.filter(function (tab) { return !propsByTitle[tab]; });
  if (missing.length) {
    throw new Error(
      'Tabs not found: ' + missing.join(', ')
      + '. Tabs in this file: ' + Object.keys(propsByTitle).join(', ')
    );
  }
  var sheets = tabs.map(function (tab) {
    return _snapshotSheetFromValues(spreadsheetId, propsByTitle[tab]);
  });
  return normalizeSpreadsheetSnapshot({ spreadsheetId: spreadsheetId, sheets: sheets }, spreadsheetId);
}

function _snapshotSheetProperties(spreadsheetId) {
  var meta;
  try {
    meta = Sheets.Spreadsheets.get(spreadsheetId, {
      fields: 'sheets(properties(sheetId,title,gridProperties(frozenRowCount,frozenColumnCount)))',
    });
  } catch (err) {
    throw new Error('Could not list tabs in spreadsheet ' + spreadsheetId + '. ' + _sheetsError(err));
  }
  var propsByTitle = {};
  (meta.sheets || []).forEach(function (sheet) {
    if (sheet.properties && sheet.properties.title) propsByTitle[sheet.properties.title] = sheet.properties;
  });
  return propsByTitle;
}

function _snapshotSheetFromValues(spreadsheetId, properties) {
  var response;
  try {
    response = Sheets.Spreadsheets.Values.get(spreadsheetId, quoteSheetName(properties.title), {
      valueRenderOption: 'UNFORMATTED_VALUE',
      dateTimeRenderOption: 'SERIAL_NUMBER',
    });
  } catch (err) {
    throw new Error('Could not read tab "' + properties.title + '". ' + _sheetsError(err));
  }
  var values = response.values || [];
  return {
    properties: properties,
    merges: [],
    conditionalFormats: [],
    data: [{
      startRow: 0,
      startColumn: 0,
      rowData: values.map(function (row) {
        return {
          values: (row || []).map(function (cell) {
            var entered = _snapshotEnteredValue(cell);
            return {
              userEnteredValue: entered,
              effectiveValue: entered,
              formattedValue: cell == null || cell === '' ? null : String(cell),
            };
          }),
        };
      }),
    }],
  };
}

function _snapshotEnteredValue(cell) {
  if (cell == null || cell === '') return null;
  if (typeof cell === 'number' && Number.isFinite(cell)) return { numberValue: cell };
  if (typeof cell === 'boolean') return { boolValue: cell };
  return { stringValue: String(cell) };
}

function _sheetsError(err) {
  return err && err.message ? err.message : String(err);
}

/**
 * @param {string} spreadsheetId
 * @param {string} tab
 * @param {string[]} headers
 * @param {object[]} rows
 * @param {{ mode?: 'replace'|'append'|'upsert', keyColumns?: string[] }} [options]
 */
function writeTab(spreadsheetId, tab, headers, rows, options) {
  assertHubWriteTab(tab);
  options = options || {};
  var mode = options.mode || 'replace';
  if (mode !== 'replace' && mode !== 'append' && mode !== 'upsert') {
    throw new Error('mode must be replace, append, or upsert, got ' + mode);
  }
  if (mode === 'upsert' && (!options.keyColumns || !options.keyColumns.length)) {
    throw new Error('upsert requires keyColumns');
  }
  var properties = _ensureTab(spreadsheetId, tab);
  var previous = _tabValues(spreadsheetId, tab);
  var existing = objectsFromGrid(previous);
  var resolved = resolveSheetHeaders(mode, headers, mode === 'replace' ? [] : existing.headers);
  var stamped = withSyncedAt(rows || [], new Date().toISOString());
  var body = stamped;
  if (mode === 'append') body = existing.rows.concat(stamped);
  if (mode === 'upsert') body = mergeUpsertRows(existing.rows, stamped, options.keyColumns);
  var planned = planSheetGrid(resolved, body);
  _writeGrid(spreadsheetId, tab, properties.sheetId, planned, previous);
  return { tab: tab, row_count: stamped.length };
}

function healthSheets() {
  var started = new Date().toISOString();
  var samples = [
    { name: 'SAMPLE_LEGACY_FORECAST_ID', id: _spreadsheetProperty('SAMPLE_LEGACY_FORECAST_ID') },
    { name: 'SAMPLE_V2_FORECAST_ID', id: _spreadsheetProperty('SAMPLE_V2_FORECAST_ID') },
  ];
  var lines = samples.map(function (sample) {
    return sample.name + ': ' + _spreadsheetFirstRow(sample.id, sample.name);
  });
  var finished = new Date().toISOString();
  writeTab(getHubSpreadsheetId(), CONFIG.hubTabs.syncLog, syncLogHeaders(), [
    syncLogRow({
      recipe: 'health-sheets',
      started_at: started,
      finished_at: finished,
      row_count: samples.length,
      status: 'success',
      error: '',
    }),
  ], { mode: 'append' });
  return lines.join('\n');
}

function _spreadsheetFirstRow(spreadsheetId, label) {
  var meta;
  try {
    meta = Sheets.Spreadsheets.get(spreadsheetId, {
      fields: 'properties.title,sheets(properties.title)',
    });
  } catch (err) {
    var message = err && err.message ? err.message : String(err);
    throw new Error(
      label + ' (' + spreadsheetId + ') could not be opened. '
      + 'Use the spreadsheet id from CauseMic QBO Sync Script Properties, '
      + 'and open that file while logged in as the Google account that authorized this script. '
      + message
    );
  }
  var title = meta.properties && meta.properties.title ? meta.properties.title : spreadsheetId;
  var first = meta.sheets && meta.sheets[0] && meta.sheets[0].properties.title;
  var response = Sheets.Spreadsheets.Values.get(spreadsheetId, 'A1:Z1', {
    valueRenderOption: 'FORMATTED_VALUE',
  });
  var cells = (response.values && response.values[0]) || [];
  var shown = cells.length ? cells.join(' | ') : '(empty)';
  return title + (first ? ' / ' + first : '') + ': ' + shown;
}

function _ensureTab(spreadsheetId, tab) {
  var found = _sheetProperties(spreadsheetId, tab);
  if (found) return found;
  var created = Sheets.Spreadsheets.batchUpdate({
    requests: [{ addSheet: { properties: { title: tab } } }],
  }, spreadsheetId);
  return created.replies[0].addSheet.properties;
}

function _sheetProperties(spreadsheetId, tab) {
  var meta = Sheets.Spreadsheets.get(spreadsheetId, {
    fields: 'sheets(properties(sheetId,title))',
  });
  var sheets = meta.sheets || [];
  for (var index = 0; index < sheets.length; index += 1) {
    if (sheets[index].properties.title === tab) return sheets[index].properties;
  }
  return null;
}

function _tabValues(spreadsheetId, tab) {
  var response = Sheets.Spreadsheets.Values.get(spreadsheetId, quoteSheetName(tab), {
    valueRenderOption: 'UNFORMATTED_VALUE',
    dateTimeRenderOption: 'SERIAL_NUMBER',
  });
  return response.values || [];
}

function _writeGrid(spreadsheetId, tab, sheetId, planned, previousValues) {
  var columnCount = planned.values[0].length;
  var range = sheetA1Range(tab, planned.values.length, columnCount);
  Sheets.Spreadsheets.Values.update({
    range: range,
    majorDimension: 'ROWS',
    values: planned.values,
  }, spreadsheetId, range, { valueInputOption: 'RAW' });

  if (planned.dateColumnIndexes.length) {
    Sheets.Spreadsheets.batchUpdate({
      requests: planned.dateColumnIndexes.map(function (index) {
        return {
          repeatCell: {
            range: {
              sheetId: sheetId,
              startRowIndex: 1,
              startColumnIndex: index,
              endColumnIndex: index + 1,
            },
            cell: {
              userEnteredFormat: {
                numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' },
              },
            },
            fields: 'userEnteredFormat.numberFormat',
          },
        };
      }),
    }, spreadsheetId);
  }

  var previousRows = previousValues ? previousValues.length : 0;
  var previousColumns = 0;
  (previousValues || []).forEach(function (row) {
    previousColumns = Math.max(previousColumns, row.length);
  });
  if (previousRows > planned.values.length) {
    Sheets.Spreadsheets.Values.clear(
      {},
      spreadsheetId,
      quoteSheetName(tab) + '!A' + (planned.values.length + 1) + ':ZZ'
    );
  }
  if (previousColumns > columnCount) {
    Sheets.Spreadsheets.Values.clear(
      {},
      spreadsheetId,
      quoteSheetName(tab) + '!' + columnToA1(columnCount) + ':ZZ'
    );
  }
}
