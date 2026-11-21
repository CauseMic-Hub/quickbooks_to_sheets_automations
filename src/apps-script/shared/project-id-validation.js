/**
 * Compare a forecast row's QuickBooks project id with payment-line cash.
 * No network and no Apps Script globals.
 */

var _validationDeps = null;
if (typeof module !== 'undefined') {
  _validationDeps = {
    suggestionRowKey: require('./project-match.js').suggestionRowKey,
    isConfirmedCell: require('./project-match.js').isConfirmedCell,
    normalizeMatchName: require('./match.js').normalizeMatchName,
  };
}

const VALIDATION_THRESHOLDS = {
  strongWithin1: 0.7,
  strongTotalDiffPct: 10,
  partialWithin1: 0.3,
  splitLift: 0.2,
};

const PROJECT_ID_VALIDATION_HEADERS = [
  'client',
  'project',
  'row_key',
  'mapping_source',
  'mapped_project_id',
  'qbo_customer',
  'qbo_project_name',
  'qbo_active',
  'forecast_months',
  'qbo_months',
  'matched_months',
  'matched_within_1',
  'forecast_total',
  'qbo_total',
  'total_diff_pct',
  'first_forecast_month',
  'last_forecast_month',
  'first_qbo_month',
  'last_qbo_month',
  'best_alt_project_id',
  'best_alt_project_name',
  'best_alt_matched_within_1',
  'combined_matched_within_1',
  'parent_unassigned_cash',
  'verdict',
  'needs_review',
  'review_reason',
  'note',
];

const PROJECT_ID_VALIDATION_DETAIL_HEADERS = [
  'row_key',
  'mapped_project_id',
  'month',
  'forecast_amount',
  'qbo_cash',
  'difference',
];

function _rowKey(client, project) {
  const fn = _validationDeps ? _validationDeps.suggestionRowKey : suggestionRowKey;
  return fn(client, project);
}

function _confirmed(value) {
  const fn = _validationDeps ? _validationDeps.isConfirmedCell : isConfirmedCell;
  return fn(value);
}

function _normalizeName(value) {
  const fn = _validationDeps ? _validationDeps.normalizeMatchName : normalizeMatchName;
  return fn(value);
}

function cleanId(value) {
  if (value == null) return '';
  return String(value).trim();
}

function roundCents(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round((number + Number.EPSILON) * 100) / 100;
}

function nextMonthKey(month) {
  const match = String(month || '').match(/^(\d{4})-(\d{2})$/);
  if (!match) throw new Error(`month must be YYYY-MM, got ${month}`);
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]), 1));
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${date.getUTCFullYear()}-${mm}`;
}

function monthEndIso(month) {
  const match = String(month || '').match(/^(\d{4})-(\d{2})$/);
  if (!match) throw new Error(`month must be YYYY-MM, got ${month}`);
  const last = new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate();
  return `${match[1]}-${match[2]}-${String(last).padStart(2, '0')}`;
}

function monthDistance(left, right) {
  const a = left.split('-').map(Number);
  const b = right.split('-').map(Number);
  return Math.abs((a[0] - b[0]) * 12 + (a[1] - b[1]));
}

/**
 * Payment-line cash added onto a resume cursor. A line with a project id
 * lands on that project in the payment month. A line with no project id
 * adds to the parent customer's unassigned total.
 *
 * @param {{ by_project?: object, unassigned?: object }} state
 * @param {object[]} lines
 */
function accumulatePaymentCash(state, lines) {
  const target = state || {};
  if (!target.by_project) target.by_project = {};
  if (!target.unassigned) target.unassigned = {};
  for (const line of lines || []) {
    const month = String(line.date || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) continue;
    const amount = Number(line.amount);
    if (!Number.isFinite(amount)) continue;
    const projectId = cleanId(line.project_id);
    if (projectId) {
      if (!target.by_project[projectId]) target.by_project[projectId] = {};
      const current = target.by_project[projectId][month] || 0;
      target.by_project[projectId][month] = roundCents(current + amount);
    } else {
      const parent = cleanId(line.parent_customer_id);
      target.unassigned[parent] = roundCents((target.unassigned[parent] || 0) + amount);
    }
  }
  return target;
}

/**
 * Which id this suggestion row is scored under.
 * confirmed_project_id wins even when the checkbox is clear.
 *
 * @param {object} row
 */
/**
 * Id the v2 forecast may write. Reviewed rows only.
 * A typed confirmed_project_id wins, including the token `manual`.
 * Else a ticked confirmed uses suggested_project_id.
 * Else no id. An unticked high-confidence suggestion stays blank.
 * effectiveProjectId is the wider validation rule and is not used here.
 *
 * @param {object} row
 * @returns {{ id: string, manual: boolean }}
 */
function reviewedProjectId(row) {
  const confirmedId = cleanId(row && row.confirmed_project_id);
  if (confirmedId.toLowerCase() === 'manual') return { id: '', manual: true };
  if (confirmedId) return { id: confirmedId, manual: false };
  const suggestedId = cleanId(row && row.suggested_project_id);
  if (_confirmed(row && row.confirmed) && suggestedId) {
    return { id: suggestedId, manual: false };
  }
  return { id: '', manual: false };
}

function effectiveProjectId(row) {
  const confirmedId = cleanId(row && row.confirmed_project_id);
  const suggestedId = cleanId(row && row.suggested_project_id);
  const confirmed = _confirmed(row && row.confirmed);
  const confidence = String(row && row.confidence != null ? row.confidence : '').trim().toLowerCase();
  if (confirmedId) return { id: confirmedId, mapping_source: 'confirmed_id' };
  if (confirmed && suggestedId) return { id: suggestedId, mapping_source: 'confirmed_suggestion' };
  if (confirmed) return { id: '', mapping_source: 'confirmed_blank' };
  if (suggestedId && confidence === 'high') return { id: suggestedId, mapping_source: 'unreviewed_suggestion' };
  return { id: '', mapping_source: '' };
}

function cashFlowSuggestion(row) {
  const source = String(row && row.source_tabs != null ? row.source_tabs : '').trim().toLowerCase();
  return source === 'cash_flow' || source === 'both';
}

function expandYearToken(digits, nearYear) {
  const text = String(digits || '');
  if (text.length === 4) {
    const year = Number(text);
    if (year < 1900 || year > 2100) return '';
    return String(year);
  }
  if (text.length !== 2 || !/^\d{2}$/.test(text)) return '';
  const value = Number(text);
  if (nearYear && /^\d{4}$/.test(nearYear)) {
    const century = Math.floor(Number(nearYear) / 100) * 100;
    let year = century + value;
    if (year < Number(nearYear) - 50) year += 100;
    if (year >= 1900 && year <= 2100) return String(year);
    return '';
  }
  if (value < 20 || value > 39) return '';
  return String(2000 + value);
}

/**
 * Year-like tokens in a project name. 2026 and FY26 share the year string
 * 2026. A range such as 23-24 or 2022-23 contributes both endpoints.
 *
 * @param {unknown} value
 */
function extractYearTokens(value) {
  let text = String(value == null ? '' : value);
  const years = new Set();
  let fiscal = false;
  let calendar = false;
  text = text.replace(/\bfy\s*'?\s*(\d{2}|\d{4})\b/gi, (_, digits) => {
    const year = expandYearToken(digits);
    if (year) {
      years.add(year);
      fiscal = true;
    }
    return ' ';
  });
  text = text.replace(/\b(\d{2}|\d{4})\s*-\s*(\d{2}|\d{4})\b/g, (_, left, right) => {
    const start = expandYearToken(left);
    const end = expandYearToken(right, start);
    if (start) {
      years.add(start);
      calendar = true;
    }
    if (end) {
      years.add(end);
      calendar = true;
    }
    return ' ';
  });
  text = text.replace(/\b((?:19|20)\d{2})\b/g, (token) => {
    years.add(token);
    calendar = true;
    return ' ';
  });
  text = text.replace(/\b(\d{2})\b/g, (token) => {
    const year = expandYearToken(token);
    if (!year) return token;
    years.add(year);
    calendar = true;
    return ' ';
  });
  return { years, fiscal, calendar };
}

function sameYearSet(left, right) {
  if (left.size !== right.size) return false;
  for (const year of left) {
    if (!right.has(year)) return false;
  }
  return true;
}

function yearReviewCodes(forecastName, mappedName) {
  const left = extractYearTokens(forecastName);
  const right = extractYearTokens(mappedName);
  if (!left.years.size || !right.years.size) return [];
  if (!sameYearSet(left.years, right.years)) return ['year_token_mismatch'];
  const fiscalVersusCalendar = (left.fiscal && right.calendar && !right.fiscal)
    || (right.fiscal && left.calendar && !left.fiscal);
  if (fiscalVersusCalendar) return ['fy_vs_calendar'];
  return [];
}

function cleanedProjectName(value) {
  let text = String(value == null ? '' : value);
  text = text.replace(/\(deleted\)/ig, ' ');
  text = text.replace(/^\s*complete(?:d)?\s*-\s*/i, '');
  return _normalizeName(text);
}

function withinTolerance(left, right, tolerance) {
  return Math.abs(left - right) <= tolerance + 1e-9;
}

function nonZeroEntries(monthMap) {
  return Object.keys(monthMap || {})
    .filter((month) => /^\d{4}-\d{2}$/.test(month) && Number(monthMap[month]) !== 0)
    .sort()
    .map((month) => ({ month, amount: roundCents(monthMap[month]) }));
}

function countExactMatches(forecastEntries, qboEntries, tolerance) {
  const qboByMonth = new Map(qboEntries.map((entry) => [entry.month, entry.amount]));
  let matched = 0;
  for (const forecast of forecastEntries) {
    if (!qboByMonth.has(forecast.month)) continue;
    if (withinTolerance(forecast.amount, qboByMonth.get(forecast.month), tolerance)) matched += 1;
  }
  return matched;
}

/**
 * Forecast months matched by unused QBO cash in the same month or one
 * month either side. Same-month pairs are taken first.
 */
function countWithinOne(forecastEntries, qboEntries, tolerance) {
  const usedQbo = new Set();
  const usedForecast = new Set();
  let matched = 0;
  forecastEntries.forEach((forecast, forecastIndex) => {
    const index = qboEntries.findIndex((entry, position) => (
      !usedQbo.has(position)
      && entry.month === forecast.month
      && withinTolerance(forecast.amount, entry.amount, tolerance)
    ));
    if (index >= 0) {
      usedQbo.add(index);
      usedForecast.add(forecastIndex);
      matched += 1;
    }
  });
  forecastEntries.forEach((forecast, forecastIndex) => {
    if (usedForecast.has(forecastIndex)) return;
    let best = -1;
    qboEntries.forEach((entry, index) => {
      if (usedQbo.has(index)) return;
      if (monthDistance(forecast.month, entry.month) !== 1) return;
      if (!withinTolerance(forecast.amount, entry.amount, tolerance)) return;
      if (best < 0 || entry.month < qboEntries[best].month) best = index;
    });
    if (best >= 0) {
      usedQbo.add(best);
      usedForecast.add(forecastIndex);
      matched += 1;
    }
  });
  return matched;
}

function diffPct(forecastTotal, qboTotal) {
  if (!forecastTotal) {
    if (!qboTotal) return 0;
    return '';
  }
  const pct = ((qboTotal - forecastTotal) / Math.abs(forecastTotal)) * 100;
  return Math.round(pct * 10) / 10;
}

function overlapTotals(forecastMap, qboMap, forecastEntries, qboEntries) {
  if (!forecastEntries.length || !qboEntries.length) {
    return { forecast_total: 0, qbo_total: 0, total_diff_pct: '' };
  }
  const start = forecastEntries[0].month > qboEntries[0].month
    ? forecastEntries[0].month
    : qboEntries[0].month;
  const lastForecast = forecastEntries[forecastEntries.length - 1].month;
  const lastQbo = qboEntries[qboEntries.length - 1].month;
  const end = lastForecast < lastQbo ? lastForecast : lastQbo;
  if (start > end) return { forecast_total: 0, qbo_total: 0, total_diff_pct: '' };
  let forecastTotal = 0;
  let qboTotal = 0;
  const months = new Set([...Object.keys(forecastMap || {}), ...Object.keys(qboMap || {})]);
  for (const month of months) {
    if (month < start || month > end) continue;
    if (forecastMap && forecastMap[month] != null && forecastMap[month] !== '') {
      forecastTotal += Number(forecastMap[month]) || 0;
    }
    if (qboMap && qboMap[month] != null && qboMap[month] !== '') {
      qboTotal += Number(qboMap[month]) || 0;
    }
  }
  forecastTotal = roundCents(forecastTotal);
  qboTotal = roundCents(qboTotal);
  return {
    forecast_total: forecastTotal,
    qbo_total: qboTotal,
    total_diff_pct: diffPct(forecastTotal, qboTotal),
  };
}

function scoreCashSeries(forecastMap, qboMap, tolerance) {
  const forecastEntries = nonZeroEntries(forecastMap);
  const qboEntries = nonZeroEntries(qboMap);
  const totals = overlapTotals(forecastMap, qboMap, forecastEntries, qboEntries);
  return {
    forecast_months: forecastEntries.length,
    qbo_months: qboEntries.length,
    matched_months: countExactMatches(forecastEntries, qboEntries, tolerance),
    matched_within_1: countWithinOne(forecastEntries, qboEntries, tolerance),
    forecast_total: totals.forecast_total,
    qbo_total: totals.qbo_total,
    total_diff_pct: totals.total_diff_pct,
    first_forecast_month: forecastEntries.length ? forecastEntries[0].month : '',
    last_forecast_month: forecastEntries.length ? forecastEntries[forecastEntries.length - 1].month : '',
    first_qbo_month: qboEntries.length ? qboEntries[0].month : '',
    last_qbo_month: qboEntries.length ? qboEntries[qboEntries.length - 1].month : '',
  };
}

function meetsRatio(count, total, ratio) {
  if (!total || ratio == null) return false;
  return count / total + 1e-9 >= ratio;
}

function projectRecord(project) {
  const id = cleanId(project.project_id != null ? project.project_id : project.source_id);
  if (!id) return null;
  const inactive = project.active === false || String(project.active).toLowerCase() === 'false';
  return {
    project_id: id,
    project_name: project.project_name == null ? '' : String(project.project_name),
    customer: project.customer == null ? '' : String(project.customer),
    parent_customer_id: cleanId(project.parent_customer_id),
    active: !inactive,
  };
}

function cashInWindow(source, historyStart, closedMonth) {
  const out = {};
  for (const [month, amount] of Object.entries(source || {})) {
    if (!/^\d{4}-\d{2}$/.test(month)) continue;
    if (month < historyStart || month > closedMonth) continue;
    const number = Number(amount);
    if (!Number.isFinite(number)) continue;
    out[month] = roundCents(number);
  }
  return out;
}

function addCashMaps(left, right) {
  const out = { ...(left || {}) };
  for (const [month, amount] of Object.entries(right || {})) {
    out[month] = roundCents((out[month] || 0) + Number(amount || 0));
  }
  return out;
}

function indexForecast(forecastProjects, forecastCells, historyStart, closedMonth) {
  const cellsByKey = new Map();
  for (const cell of forecastCells || []) {
    const month = String(cell.month || '');
    if (!/^\d{4}-\d{2}$/.test(month)) continue;
    if (month < historyStart || month > closedMonth) continue;
    if (cell.expected_amount == null || cell.expected_amount === '') continue;
    const amount = Number(cell.expected_amount);
    if (!Number.isFinite(amount)) continue;
    const key = _rowKey(cell.client, cell.project);
    if (!cellsByKey.has(key)) cellsByKey.set(key, {});
    const bucket = cellsByKey.get(key);
    bucket[month] = roundCents((bucket[month] || 0) + amount);
  }
  const duplicateKeys = new Set();
  const rowCounts = new Map();
  for (const row of forecastProjects || []) {
    const key = _rowKey(row.client, row.project);
    rowCounts.set(key, (rowCounts.get(key) || 0) + 1);
  }
  for (const [key, count] of rowCounts) {
    if (count > 1) duplicateKeys.add(key);
  }
  return { cellsByKey, duplicateKeys };
}

function blankMetrics() {
  return {
    forecast_months: '',
    qbo_months: '',
    matched_months: '',
    matched_within_1: '',
    forecast_total: '',
    qbo_total: '',
    total_diff_pct: '',
    first_forecast_month: '',
    last_forecast_month: '',
    first_qbo_month: '',
    last_qbo_month: '',
    best_alt_project_id: '',
    best_alt_project_name: '',
    best_alt_matched_within_1: '',
    combined_matched_within_1: '',
    parent_unassigned_cash: '',
  };
}

function outputRow(fields) {
  const row = {};
  for (const header of PROJECT_ID_VALIDATION_HEADERS) row[header] = '';
  Object.assign(row, fields);
  return row;
}

function detailFor(rowKey, projectId, forecastMap, qboMap) {
  const months = new Set();
  for (const [month, amount] of Object.entries(forecastMap || {})) {
    if (Number(amount) !== 0) months.add(month);
  }
  for (const [month, amount] of Object.entries(qboMap || {})) {
    if (Number(amount) !== 0) months.add(month);
  }
  return [...months].sort().map((month) => {
    const hasForecast = forecastMap && forecastMap[month] != null;
    const hasQbo = qboMap && qboMap[month] != null;
    const forecastAmount = hasForecast ? roundCents(forecastMap[month]) : 0;
    const qboCash = hasQbo ? roundCents(qboMap[month]) : 0;
    return {
      row_key: rowKey,
      mapped_project_id: projectId,
      month: `${month}-01`,
      forecast_amount: forecastAmount,
      qbo_cash: qboCash,
      difference: roundCents(qboCash - forecastAmount),
    };
  });
}

function decideVerdict(scored, alternativeBetter, thresholds) {
  if (!scored.mapped_project_id) {
    return scored.mapping_source === 'confirmed_blank' ? 'confirmed_blank' : '';
  }
  if (!scored.known) return 'invalid_id';
  if (scored.duplicate) return 'duplicate_id';
  if (scored.forecast_months === 0) return 'no_forecast_history';
  if (scored.qbo_months === 0) return 'no_qbo_activity';
  if (alternativeBetter) return 'alternative_better';
  const strongRatio = meetsRatio(
    scored.matched_within_1,
    scored.forecast_months,
    thresholds.strongWithin1,
  );
  const pctOk = scored.total_diff_pct !== '' && Math.abs(scored.total_diff_pct) <= thresholds.strongTotalDiffPct;
  if (strongRatio && pctOk) return 'strong';
  if (meetsRatio(scored.matched_within_1, scored.forecast_months, thresholds.partialWithin1)) {
    return 'partial';
  }
  return 'mismatch';
}

/**
 * @param {object} input
 */
function buildProjectIdValidation(input) {
  const source = input || {};
  const historyStart = source.historyStart || '2022-10';
  const closedMonth = source.closedMonth;
  if (!/^\d{4}-\d{2}$/.test(String(closedMonth || ''))) {
    throw new Error('closedMonth must be YYYY-MM');
  }
  const tolerance = source.tolerance == null ? 1 : Number(source.tolerance);
  const thresholds = { ...VALIDATION_THRESHOLDS, ...(source.thresholds || {}) };
  const byId = new Map();
  const byParent = new Map();
  for (const raw of source.projects || []) {
    const project = projectRecord(raw);
    if (!project || byId.has(project.project_id)) continue;
    byId.set(project.project_id, project);
    if (!project.parent_customer_id) continue;
    if (!byParent.has(project.parent_customer_id)) byParent.set(project.parent_customer_id, []);
    byParent.get(project.parent_customer_id).push(project);
  }
  const forecast = indexForecast(
    source.forecastProjects,
    source.forecastCells,
    historyStart,
    closedMonth,
  );
  const cashByProject = source.cashByProject || {};
  const unassigned = source.unassignedByParent || {};

  const prepared = [];
  for (const suggestion of source.suggestions || []) {
    if (!cashFlowSuggestion(suggestion)) continue;
    const client = String(suggestion.client == null ? '' : suggestion.client).trim();
    const project = String(suggestion.project == null ? '' : suggestion.project).trim();
    const storedKey = cleanId(suggestion.row_key);
    const rowKey = storedKey || _rowKey(client, project);
    const mapping = effectiveProjectId(suggestion);
    prepared.push({
      client,
      project,
      rowKey,
      mapping,
      forecastMap: forecast.cellsByKey.get(rowKey) || forecast.cellsByKey.get(_rowKey(client, project)) || {},
      duplicateForecast: forecast.duplicateKeys.has(rowKey) || forecast.duplicateKeys.has(_rowKey(client, project)),
    });
  }

  const idCounts = new Map();
  for (const item of prepared) {
    if (!item.mapping.id) continue;
    idCounts.set(item.mapping.id, (idCounts.get(item.mapping.id) || 0) + 1);
  }

  const rows = [];
  const detail = [];
  for (const item of prepared) {
    const mapped = item.mapping.id ? byId.get(item.mapping.id) : null;
    const known = Boolean(item.mapping.id && mapped);
    const duplicate = Boolean(item.mapping.id && idCounts.get(item.mapping.id) > 1);
    const notes = [];
    if (!item.mapping.id && item.mapping.mapping_source !== 'confirmed_blank') notes.push('not_scored');
    if (item.duplicateForecast) notes.push('duplicate_forecast_key');

    if (!item.mapping.id) {
      const codes = item.duplicateForecast ? ['duplicate_forecast_key'] : [];
      rows.push(outputRow({
        client: item.client,
        project: item.project,
        row_key: item.rowKey,
        mapping_source: item.mapping.mapping_source,
        ...blankMetrics(),
        verdict: item.mapping.mapping_source === 'confirmed_blank' ? 'confirmed_blank' : '',
        needs_review: codes.length > 0,
        review_reason: codes.join(';'),
        note: notes.join('; '),
      }));
      continue;
    }

    const qboMap = cashInWindow(cashByProject[item.mapping.id], historyStart, closedMonth);
    const score = scoreCashSeries(item.forecastMap, qboMap, tolerance);
    const family = known && mapped.parent_customer_id ? (byParent.get(mapped.parent_customer_id) || []) : [];
    let individualBest = null;
    let splitBest = null;
    if (known && score.forecast_months > 0) {
      for (const sibling of family) {
        if (sibling.project_id === mapped.project_id) continue;
        const siblingCash = cashInWindow(cashByProject[sibling.project_id], historyStart, closedMonth);
        const siblingScore = scoreCashSeries(item.forecastMap, siblingCash, tolerance);
        const individual = {
          project_id: sibling.project_id,
          project_name: sibling.project_name,
          matched_within_1: siblingScore.matched_within_1,
        };
        if (
          !individualBest
          || individual.matched_within_1 > individualBest.matched_within_1
          || (
            individual.matched_within_1 === individualBest.matched_within_1
            && individual.project_id < individualBest.project_id
          )
        ) {
          individualBest = individual;
        }
        const combinedScore = scoreCashSeries(item.forecastMap, addCashMaps(qboMap, siblingCash), tolerance);
        const lift = combinedScore.matched_within_1 - score.matched_within_1;
        if (lift + 1e-9 < score.forecast_months * thresholds.splitLift) continue;
        const split = {
          project_id: sibling.project_id,
          project_name: sibling.project_name,
          matched_within_1: siblingScore.matched_within_1,
          combined: combinedScore.matched_within_1,
          lift,
        };
        if (
          !splitBest
          || split.combined > splitBest.combined
          || (split.combined === splitBest.combined && split.lift > splitBest.lift)
          || (
            split.combined === splitBest.combined
            && split.lift === splitBest.lift
            && split.project_id < splitBest.project_id
          )
        ) {
          splitBest = split;
        }
      }
    }
    const alternativeBetter = Boolean(
      individualBest && individualBest.matched_within_1 > score.matched_within_1,
    );
    const displayed = splitBest || (alternativeBetter ? individualBest : null);
    if (
      alternativeBetter
      && splitBest
      && individualBest.project_id !== splitBest.project_id
    ) {
      notes.push(`individual_alt=${individualBest.project_id}`);
    }

    const codes = [];
    if (known) {
      if (family.some((sibling) => (
        sibling.project_id !== mapped.project_id
        && _normalizeName(sibling.project_name) === _normalizeName(item.project)
        && _normalizeName(item.project) !== ''
      ))) codes.push('exact_name_sibling');
      if (family.some((sibling) => {
        if (sibling.project_id === mapped.project_id) return false;
        const markedDeleted = /\(deleted\)/i.test(sibling.project_name);
        if (sibling.active && !markedDeleted) return false;
        const cleaned = cleanedProjectName(sibling.project_name);
        if (!cleaned) return false;
        return cleaned === _normalizeName(item.project) || cleaned === _normalizeName(mapped.project_name);
      })) codes.push('deleted_sibling');
      codes.push(...yearReviewCodes(item.project, mapped.project_name));
    }
    if (alternativeBetter) codes.push('alternative_better');
    if (splitBest) codes.push('split_history');
    if (item.duplicateForecast) codes.push('duplicate_forecast_key');

    const verdict = decideVerdict({
      mapped_project_id: item.mapping.id,
      mapping_source: item.mapping.mapping_source,
      known,
      duplicate,
      forecast_months: score.forecast_months,
      qbo_months: score.qbo_months,
      matched_within_1: score.matched_within_1,
      total_diff_pct: score.total_diff_pct,
    }, alternativeBetter, thresholds);

    rows.push(outputRow({
      client: item.client,
      project: item.project,
      row_key: item.rowKey,
      mapping_source: item.mapping.mapping_source,
      mapped_project_id: item.mapping.id,
      qbo_customer: mapped ? mapped.customer : '',
      qbo_project_name: mapped ? mapped.project_name : '',
      qbo_active: mapped ? mapped.active : '',
      forecast_months: score.forecast_months,
      qbo_months: score.qbo_months,
      matched_months: score.matched_months,
      matched_within_1: score.matched_within_1,
      forecast_total: score.forecast_total,
      qbo_total: score.qbo_total,
      total_diff_pct: score.total_diff_pct,
      first_forecast_month: score.first_forecast_month,
      last_forecast_month: score.last_forecast_month,
      first_qbo_month: score.first_qbo_month,
      last_qbo_month: score.last_qbo_month,
      best_alt_project_id: displayed ? displayed.project_id : '',
      best_alt_project_name: displayed ? displayed.project_name : '',
      best_alt_matched_within_1: displayed ? displayed.matched_within_1 : '',
      combined_matched_within_1: splitBest ? splitBest.combined : '',
      parent_unassigned_cash: mapped
        ? roundCents(unassigned[mapped.parent_customer_id] || 0)
        : '',
      verdict,
      needs_review: codes.length > 0,
      review_reason: codes.join(';'),
      note: notes.join('; '),
    }));
    detail.push(...detailFor(item.rowKey, item.mapping.id, item.forecastMap, qboMap));
  }

  rows.sort((a, b) => String(a.row_key).localeCompare(String(b.row_key)));
  detail.sort((a, b) => String(a.row_key).localeCompare(String(b.row_key)) || String(a.month).localeCompare(String(b.month)));
  return { rows, detail };
}

function formatValidationSummary(rows) {
  const counts = new Map();
  const review = [];
  for (const row of rows || []) {
    const verdict = row.verdict || 'unscored';
    counts.set(verdict, (counts.get(verdict) || 0) + 1);
    if (row.needs_review === true) {
      review.push(`${row.row_key} | ${verdict} | ${row.review_reason}`);
    }
  }
  const lines = ['Verdicts:'];
  for (const [verdict, count] of counts) lines.push(`${verdict}: ${count}`);
  lines.push('', 'Needs review:');
  if (!review.length) lines.push('(none)');
  else review.forEach((line) => lines.push(line));
  lines.push(
    '',
    'Starting thresholds: strong is 70% of forecast months within one month and a total within 10%. partial is 30%. Thresholds were not changed.',
  );
  return lines.join('\n');
}

function validationLogNote(rows) {
  const counts = new Map();
  let review = 0;
  for (const row of rows || []) {
    const verdict = row.verdict || 'unscored';
    counts.set(verdict, (counts.get(verdict) || 0) + 1);
    if (row.needs_review === true) review += 1;
  }
  const parts = [];
  for (const [verdict, count] of counts) parts.push(`${verdict}=${count}`);
  parts.push(`needs_review=${review}`);
  return parts.join(';');
}

if (typeof module !== 'undefined') {
  module.exports = {
    PROJECT_ID_VALIDATION_HEADERS,
    PROJECT_ID_VALIDATION_DETAIL_HEADERS,
    VALIDATION_THRESHOLDS,
    nextMonthKey,
    monthEndIso,
    accumulatePaymentCash,
    effectiveProjectId,
    reviewedProjectId,
    extractYearTokens,
    scoreCashSeries,
    buildProjectIdValidation,
    formatValidationSummary,
    validationLogNote,
  };
}
