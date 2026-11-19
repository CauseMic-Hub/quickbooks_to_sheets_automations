/**
 * Append one _sync_log row around a recipe run.
 * The original error is rethrown so Apps Script's failure email still fires.
 *
 * @param {string} recipe
 * @param {function(): *} fn Return a number, an array, or { row_count } to record a count.
 */
function logRun(recipe, fn) {
  var started = new Date();
  var result;
  var thrown = null;
  try {
    result = fn();
  } catch (err) {
    thrown = err;
  }
  var finished = new Date();
  try {
    writeTab(getHubSpreadsheetId(), CONFIG.hubTabs.syncLog, syncLogHeaders(), [
      syncLogRow({
        recipe: recipe,
        started_at: started.toISOString(),
        finished_at: finished.toISOString(),
        row_count: thrown ? 0 : _logRowCount(result),
        status: thrown ? 'error' : 'success',
        error: _logMessage(result, thrown),
      }),
    ], { mode: 'append' });
  } catch (logErr) {
    console.error(logErr);
  }
  if (thrown) throw thrown;
  return result;
}

function _logMessage(result, thrown) {
  if (thrown) return String(thrown.message || thrown);
  if (result && typeof result.note === 'string') return result.note;
  return '';
}

function _logRowCount(result) {
  if (typeof result === 'number' && Number.isFinite(result)) return result;
  if (Array.isArray(result)) return result.length;
  if (result && typeof result.row_count === 'number' && Number.isFinite(result.row_count)) {
    return result.row_count;
  }
  return 0;
}
