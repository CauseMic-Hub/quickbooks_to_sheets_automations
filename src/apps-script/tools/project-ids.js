/**
 * Suggest a QuickBooks project id for each forecast client and project.
 * Writes the hub only. Does not confirm a match.
 */

function refreshQbProjects() {
  return logRun('qb_projects', function () {
    var projects = qboProjects({ includeInactive: true });
    var hubId = getHubSpreadsheetId();
    writeTab(hubId, CONFIG.hubTabs.projects, QB_PROJECT_HEADERS, qbProjectRows(projects), {
      mode: 'replace',
      keyColumns: ['project_id'],
    });
    writeTab(
      hubId,
      CONFIG.hubTabs.projectPicklist,
      QB_PROJECT_PICKLIST_HEADERS,
      qbProjectPicklistRows(projects),
      { mode: 'replace', keyColumns: ['project_id'] },
    );
    return projects;
  });
}

function runProjectIdSuggestions() {
  return logRun('project-id-suggestions', function () {
    var projects = refreshQbProjects();
    var hubId = getHubSpreadsheetId();

    var snapshot = readSnapshot(getForecastSpreadsheetId(), [
      CONFIG.forecastTabs.cashFlow,
      CONFIG.forecastTabs.retainers,
    ]);
    var forecast = readForecastProjects(
      tabValues(snapshot, CONFIG.forecastTabs.cashFlow),
      tabValues(snapshot, CONFIG.forecastTabs.retainers),
      CONFIG.forecastLayout,
    );
    var forecastProjects = forecast.projects;
    var existing = _existingSuggestionRows(hubId);
    var suggestions = applyKeptConfirmations(
      buildProjectIdSuggestions(forecastProjects, projects, CONFIG.projectIdMatch),
      existing,
    );
    var dropped = droppedConfirmationCount(suggestions, existing);
    writeTab(
      hubId,
      CONFIG.hubTabs.projectIdSuggestions,
      SUGGESTION_HEADERS,
      suggestions,
      { mode: 'replace', keyColumns: ['row_key'] },
    );
    _setConfirmedCheckbox(hubId, CONFIG.hubTabs.projectIdSuggestions, suggestions.length);
    _showProjectIdSummary(summarizeProjectIdSuggestions(suggestions, projects), dropped);
    var note = 'dropped_confirmations=' + dropped;
    if (forecast.unparsed_project_id > 0) {
      note += ';unparsed_project_id=' + forecast.unparsed_project_id;
    }
    return {
      row_count: suggestions.length,
      note: note,
    };
  });
}

function _existingSuggestionRows(hubId) {
  var tab = CONFIG.hubTabs.projectIdSuggestions;
  if (!_sheetProperties(hubId, tab)) return [];
  return objectsFromGrid(_tabValues(hubId, tab)).rows;
}

function _setConfirmedCheckbox(spreadsheetId, tabName, rowCount) {
  if (rowCount < 1) return;
  var column = SUGGESTION_HEADERS.indexOf('confirmed');
  if (column < 0) throw new Error('confirmed column is missing from the suggestion headers');
  var properties = _sheetProperties(spreadsheetId, tabName);
  if (!properties) throw new Error('hub tab ' + tabName + ' was not created');
  Sheets.Spreadsheets.batchUpdate({
    requests: [{
      setDataValidation: {
        range: {
          sheetId: properties.sheetId,
          startRowIndex: 1,
          endRowIndex: rowCount + 1,
          startColumnIndex: column,
          endColumnIndex: column + 1,
        },
        rule: {
          condition: { type: 'BOOLEAN' },
          strict: true,
          showCustomUi: true,
        },
      },
    }],
  }, spreadsheetId);
}

function _showProjectIdSummary(summary, dropped) {
  var message = [
    'Forecast rows: ' + summary.rows,
    'High-confidence matches: ' + summary.high,
    'Low-confidence matches: ' + summary.low,
    'No matches: ' + summary.none,
    'QBO projects not in the forecast: ' + summary.notInForecast,
    'Confirmations dropped (row no longer on the forecast): ' + dropped,
    '',
    'Check column J to confirm a row. If column D is blank or wrong, type the QuickBooks project id in column K.',
    'A rerun keeps column J and column K for a row_key that is still on the forecast.',
  ].join('\n');
  try {
    SpreadsheetApp.getUi().alert('Project ID suggestions', message, SpreadsheetApp.getUi().ButtonSet.OK);
  } catch (err) {
    Logger.log(message);
  }
}
