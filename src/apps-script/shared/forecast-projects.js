/**
 * Forecast client + project pairs for project-id suggestions.
 * legacy and v2 are separate parsers. Both return client, project, and
 * qb_project_id. v2 reads that id from the sheet. Legacy leaves it blank.
 */

var _forecastParse = null;
if (typeof module !== 'undefined') {
  _forecastParse = require('./forecast-parse.js');
}

/**
 * Values grid from a readSnapshot result. Accepts a bare grid, a tab
 * object with `values`, or a snapshot keyed by tab name.
 *
 * @param {unknown} snapshot
 * @param {string} tabName
 * @returns {unknown[][]}
 */
function tabValues(snapshot, tabName) {
  if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) && Array.isArray(snapshot.sheets)) {
    const tab = snapshot.sheets.find((item) => item && item.title === tabName);
    if (!tab) throw new Error(`forecast tab ${tabName} not in snapshot`);
    if (!Array.isArray(tab.values)) throw new Error(`forecast tab ${tabName} has no values`);
    return tab.values;
  }
  if (Array.isArray(snapshot) && (snapshot.length === 0 || Array.isArray(snapshot[0]))) {
    return snapshot;
  }
  if (Array.isArray(snapshot)) {
    const tab = snapshot.find((item) => item && (item.title === tabName || item.name === tabName));
    if (!tab) throw new Error(`forecast tab ${tabName} not in snapshot`);
    if (Array.isArray(tab.values)) return tab.values;
    if (Array.isArray(tab)) return tab;
    throw new Error(`forecast tab ${tabName} has no values`);
  }
  if (!snapshot || typeof snapshot !== 'object') {
    throw new Error('forecast snapshot is empty');
  }
  const tabs = snapshot.tabs && typeof snapshot.tabs === 'object' ? snapshot.tabs : snapshot;
  const tab = tabs[tabName];
  if (tab == null) throw new Error(`forecast tab ${tabName} not in snapshot`);
  if (Array.isArray(tab)) return tab;
  if (Array.isArray(tab.values)) return tab.values;
  if (Array.isArray(tab.unformatted)) return tab.unformatted;
  throw new Error(`forecast tab ${tabName} has no values`);
}

/**
 * Cash flow rows first. A retainer row with the same folded client and
 * project folds into that row instead of adding a second suggestion.
 *
 * @param {unknown[][]} cashRows
 * @param {unknown[][]} retainerRows
 * @param {string} [layout]
 */
function readForecastProjects(cashRows, retainerRows, layout) {
  if (layout != null && layout !== 'legacy' && layout !== 'v2') {
    throw new Error(`forecastLayout must be legacy or v2, got ${layout}`);
  }
  const parsers = forecastParsers();
  const cash = layout === 'v2' ? parsers.parseV2CashFlow(cashRows) : parsers.parseLegacyCashFlow(cashRows);
  const retainers = layout === 'v2'
    ? parsers.parseV2Retainers(retainerRows)
    : parsers.parseLegacyRetainers(retainerRows);
  const keyFor = loadRowKey();
  /** @type {Map<string, { client: string, project: string, qb_project_id: string, source_tabs: string }>} */
  const merged = new Map();
  for (const row of cash.projects) {
    merged.set(keyFor(row.client, row.project), {
      client: row.client,
      project: row.project,
      qb_project_id: row.qb_project_id || '',
      source_tabs: 'cash_flow',
    });
  }
  for (const row of retainers.projects) {
    const key = keyFor(row.client, row.project);
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, {
        client: row.client,
        project: row.project,
        qb_project_id: row.qb_project_id || '',
        source_tabs: 'retainers',
      });
    } else {
      if (existing.source_tabs === 'cash_flow') existing.source_tabs = 'both';
      if (!existing.qb_project_id && row.qb_project_id) existing.qb_project_id = row.qb_project_id;
    }
  }
  return {
    projects: [...merged.values()],
    unparsed_project_id: (cash.unparsed_project_id || 0) + (retainers.unparsed_project_id || 0),
  };
}

function listForecastProjects(cashRows, retainerRows, layout) {
  return readForecastProjects(cashRows, retainerRows, layout).projects;
}

function forecastParsers() {
  if (_forecastParse) return _forecastParse;
  return {
    parseLegacyCashFlow,
    parseV2CashFlow,
    parseLegacyRetainers,
    parseV2Retainers,
  };
}

function loadRowKey() {
  if (typeof module !== 'undefined') {
    return require('./project-match.js').suggestionRowKey;
  }
  return suggestionRowKey;
}

if (typeof module !== 'undefined') {
  module.exports = {
    tabValues,
    readForecastProjects,
    listForecastProjects,
  };
}
