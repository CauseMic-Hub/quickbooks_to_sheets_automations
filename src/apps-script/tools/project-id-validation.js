/**
 * Compare reviewed QuickBooks project ids with payment-line cash.
 * Writes project_id_validation and project_id_validation_detail on the hub.
 * Does not write project_id_suggestions or any forecast workbook.
 */

var VALIDATION_STATE_PREFIX = 'PROJECT_ID_VALIDATION_STATE';
var VALIDATION_TIME_BUDGET_MS = 270000;
var VALIDATION_STATE_CHUNK = 8000;

function runProjectIdValidation() {
  return logRun('project-id-validation', function () {
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(5000)) throw new Error('Validate project IDs is already running.');
    try {
      return _runProjectIdValidation();
    } finally {
      lock.releaseLock();
    }
  });
}

function _runProjectIdValidation() {
  getHubSpreadsheetId();
  var legacyId = getLegacyForecastSpreadsheetId();
  var today = Utilities.formatDate(new Date(), CONFIG.timezone, 'yyyy-MM-dd');
  var window = previousCalendarMonth(today);
  var closedMonth = window.start.slice(0, 7);
  var historyStart = CONFIG.projectIdValidation.historyStart;
  var state = _validationState(closedMonth, historyStart);
  var started = Date.now();

  if (!state.complete) {
    var customers = qboCustomerRecords();
    while (state.next_month <= closedMonth) {
      if (Date.now() - started > VALIDATION_TIME_BUDGET_MS) {
        _saveValidationState(state);
        var paused = 'Validation paused at ' + state.next_month
          + ' (payment start ' + state.payment_start + ').\n'
          + 'Run Validate project IDs again to continue.\n'
          + 'Nothing was written to the validation tabs.';
        _showValidationSummary(paused);
        return {
          row_count: 0,
          note: 'paused_at=' + state.next_month + ';payment_start=' + state.payment_start,
        };
      }
      var page = qboPaymentLinePage(
        state.next_month + '-01',
        monthEndIso(state.next_month),
        window.asOf,
        customers,
        state.payment_start || 1,
      );
      if (!page.done && page.nextStart <= (state.payment_start || 1)) {
        throw new Error('QuickBooks payment query did not advance at ' + state.next_month);
      }
      accumulatePaymentCash(state, page.lines);
      if (page.done) {
        state.next_month = nextMonthKey(state.next_month);
        state.payment_start = 1;
      } else {
        state.payment_start = page.nextStart;
      }
      _saveValidationState(state);
    }
    state.complete = true;
    _saveValidationState(state);
  }

  var built = _writeProjectIdValidation(legacyId, state, closedMonth);
  _clearValidationState();
  _showValidationSummary(built.summary);
  return { row_count: built.row_count, note: built.note };
}

function _writeProjectIdValidation(legacyId, state, closedMonth) {
  var hubId = getHubSpreadsheetId();
  var suggestions = _validationHubRows(hubId, CONFIG.hubTabs.projectIdSuggestions);
  var projects = _validationHubRows(hubId, CONFIG.hubTabs.projects);
  if (suggestions == null) {
    throw new Error('Hub tab project_id_suggestions is missing. Run Suggest project IDs first.');
  }
  if (projects == null) {
    throw new Error('Hub tab qb_projects is missing. Run Suggest project IDs first.');
  }
  var snapshot = readSnapshot(legacyId, [CONFIG.forecastTabs.cashFlow]);
  var parsed = parseLegacyCashFlow(tabValues(snapshot, CONFIG.forecastTabs.cashFlow));
  var rules = CONFIG.projectIdValidation;
  var result = buildProjectIdValidation({
    suggestions: suggestions,
    projects: projects,
    forecastProjects: parsed.projects,
    forecastCells: parsed.cells,
    cashByProject: state.by_project,
    unassignedByParent: state.unassigned,
    closedMonth: closedMonth,
    historyStart: rules.historyStart,
    tolerance: CONFIG.amountTolerance,
    thresholds: {
      strongWithin1: rules.strongWithin1,
      strongTotalDiffPct: rules.strongTotalDiffPct,
      partialWithin1: rules.partialWithin1,
      splitLift: rules.splitLift,
    },
  });
  writeTab(hubId, CONFIG.hubTabs.projectIdValidation, PROJECT_ID_VALIDATION_HEADERS, result.rows, {
    mode: 'replace',
    keyColumns: ['row_key'],
  });
  writeTab(
    hubId,
    CONFIG.hubTabs.projectIdValidationDetail,
    PROJECT_ID_VALIDATION_DETAIL_HEADERS,
    result.detail,
    { mode: 'replace', keyColumns: ['row_key', 'month'] },
  );
  var note = validationLogNote(result.rows);
  if (parsed.unparsed_project_id > 0) {
    note += ';unparsed_project_id=' + parsed.unparsed_project_id;
  }
  return {
    row_count: result.rows.length,
    summary: formatValidationSummary(result.rows),
    note: note,
  };
}

function _validationHubRows(hubId, tab) {
  if (!_sheetProperties(hubId, tab)) return null;
  return objectsFromGrid(_tabValues(hubId, tab)).rows;
}

function _validationState(closedMonth, historyStart) {
  var state = _loadValidationState();
  if (!state || state.closed_month !== closedMonth || state.history_start !== historyStart) {
    return {
      closed_month: closedMonth,
      history_start: historyStart,
      next_month: historyStart,
      payment_start: 1,
      by_project: {},
      unassigned: {},
      complete: false,
    };
  }
  if (!state.by_project) state.by_project = {};
  if (!state.unassigned) state.unassigned = {};
  if (!state.payment_start) state.payment_start = 1;
  return state;
}

function _loadValidationState() {
  var props = PropertiesService.getScriptProperties();
  var count = Number(props.getProperty(VALIDATION_STATE_PREFIX + '_PARTS') || '0');
  if (!count) return null;
  var text = '';
  for (var index = 0; index < count; index += 1) {
    text += props.getProperty(VALIDATION_STATE_PREFIX + '_' + index) || '';
  }
  if (!text) return null;
  return JSON.parse(text);
}

function _saveValidationState(state) {
  var text = JSON.stringify(state);
  var props = PropertiesService.getScriptProperties();
  var parts = [];
  for (var index = 0; index < text.length; index += VALIDATION_STATE_CHUNK) {
    parts.push(text.slice(index, index + VALIDATION_STATE_CHUNK));
  }
  var existing = Number(props.getProperty(VALIDATION_STATE_PREFIX + '_PARTS') || '0');
  var batch = {};
  batch[VALIDATION_STATE_PREFIX + '_PARTS'] = String(parts.length);
  parts.forEach(function (part, index) {
    batch[VALIDATION_STATE_PREFIX + '_' + index] = part;
  });
  props.setProperties(batch);
  for (var old = parts.length; old < existing; old += 1) {
    props.deleteProperty(VALIDATION_STATE_PREFIX + '_' + old);
  }
}

function _clearValidationState() {
  var props = PropertiesService.getScriptProperties();
  var count = Number(props.getProperty(VALIDATION_STATE_PREFIX + '_PARTS') || '0');
  props.deleteProperty(VALIDATION_STATE_PREFIX + '_PARTS');
  for (var index = 0; index < count; index += 1) {
    props.deleteProperty(VALIDATION_STATE_PREFIX + '_' + index);
  }
}

function _showValidationSummary(message) {
  try {
    SpreadsheetApp.getUi().alert('Project ID validation', message, SpreadsheetApp.getUi().ButtonSet.OK);
  } catch (err) {
    Logger.log(message);
  }
}
