/**
 * Match a forecast client and project to one QuickBooks project.
 * The suggestion is never confirmed here. A person checks the box.
 */

/**
 * Row identity. Years stay in the key so "FY27 Marketing Support" and
 * "Marketing Support" remain two forecast rows. Matching uses
 * normalizeProjectLabel, which drops those years.
 *
 * @param {unknown} client
 * @param {unknown} project
 */
function suggestionRowKey(client, project) {
  return `${foldLabel(client)}|${foldLabel(project)}`;
}

/**
 * @param {unknown} value
 */
function foldLabel(value) {
  return String(value == null ? '' : value)
    .trim()
    .toLowerCase()
    .replace(/&/g, ' ')
    .replace(/[.,'"()/]+/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\b(incorporated|inc|llc|ltd|corp|corporation)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Fiscal-year spellings dropped from the comparable name.
 * FY27, FY 2027, and 2027 are years. A 2-digit token is a year only when
 * it is the first token (27 Marketing Support) or it is immediately
 * followed by fy, fiscal, or year. A number later in the name stays.
 *
 * @param {string} folded
 * @returns {{ text: string, years: Set<number> }}
 */
function stripFiscalYears(folded) {
  /** @type {number[]} */
  const years = [];
  let text = folded;
  text = text.replace(/\bfy\s*'?\s*(\d{2}|\d{4})\b/g, (_, digits) => {
    const year = expandFiscalYear(digits);
    if (year) years.push(year);
    return ' ';
  });
  text = text.replace(/\b((?:19|20)\d{2})\b/g, (token) => {
    years.push(Number(token));
    return ' ';
  });
  text = text.replace(/\b(\d{2})\s+(?:fy|fiscal|year)\b/g, (_, digits) => {
    const year = expandFiscalYear(digits);
    if (year) years.push(year);
    return ' ';
  });
  text = text.replace(/^(\d{2})\b/, (token) => {
    const year = expandFiscalYear(token);
    if (!year) return token;
    years.push(year);
    return ' ';
  });
  return { text: text.replace(/\s+/g, ' ').trim(), years: new Set(years) };
}

/**
 * 2027 stays 2027. 27 means 2027. Two-digit shorthand is only 20–39.
 *
 * @param {string} digits
 * @returns {number | null}
 */
function expandFiscalYear(digits) {
  if (digits.length === 4) {
    const year = Number(digits);
    return year >= 1900 && year <= 2100 ? year : null;
  }
  const value = Number(digits);
  if (value < 20 || value > 39) return null;
  return 2000 + value;
}

/**
 * @param {Set<number>} forecastYears
 * @param {Set<number>} projectYears
 * @returns {number} 2 when the years agree, 1 when either side has none, 0 when they disagree
 */
function yearAgreement(forecastYears, projectYears) {
  if (forecastYears.size && projectYears.size) {
    for (const year of forecastYears) {
      if (projectYears.has(year)) return 2;
    }
    return 0;
  }
  return 1;
}

/**
 * Case, punctuation, a trailing legal suffix such as "Inc.", and fiscal
 * year tokens. A number that is part of the project name stays.
 * "&" becomes a space so "JJ&M" and "JJ & M" compare the same.
 *
 * @param {unknown} value
 * @returns {string}
 */
function normalizeProjectLabel(value) {
  return stripFiscalYears(foldLabel(value)).text;
}

/**
 * Token overlap after normalization. Exact text is 1.
 * A blank matches only another blank.
 *
 * @param {string} left
 * @param {string} right
 * @returns {number}
 */
function tokenScore(left, right) {
  if (left === right) return 1;
  if (!left || !right) return 0;
  const a = new Set(left.split(' '));
  const b = new Set(right.split(' '));
  let shared = 0;
  for (const token of a) {
    if (b.has(token)) shared += 1;
  }
  const union = a.size + b.size - shared;
  return union === 0 ? 0 : shared / union;
}

/**
 * @param {object} project
 * @returns {string}
 */
function projectIdOf(project) {
  if (project.project_id != null && String(project.project_id) !== '') return String(project.project_id);
  if (project.source_id != null && String(project.source_id) !== '') return String(project.source_id);
  return '';
}

/**
 * @param {{ client: string, project?: string }} forecastRow
 * @param {object[]} projects
 * @param {{ minScore?: number }} [options]
 */
function suggestProjectMatch(forecastRow, projects, options = {}) {
  const minScore = options.minScore == null ? 0.72 : options.minScore;
  const forecastId = String(forecastRow.qb_project_id == null ? '' : forecastRow.qb_project_id).trim();
  if (forecastId) {
    const known = (projects || []).find((project) => projectIdOf(project) === forecastId);
    if (known) {
      return {
        suggested_project_id: forecastId,
        suggested_customer: known.customer,
        suggested_project_name: known.project_name,
        score: 1,
        confidence: 'high',
        reason: 'forecast QB Project ID',
      };
    }
  }
  const clientNorm = normalizeProjectLabel(forecastRow.client);
  const forecastProject = stripFiscalYears(foldLabel(forecastRow.project));
  const projectNorm = forecastProject.text;
  const blank = {
    suggested_project_id: '',
    suggested_customer: '',
    suggested_project_name: '',
    score: 0,
    confidence: '',
    reason: 'no match',
  };
  if (!clientNorm) return blank;

  /** @type {Map<string, { customer: string, customerNorm: string, projects: object[] }>} */
  const byCustomer = new Map();
  for (const project of projects || []) {
    const customerNorm = normalizeProjectLabel(project.customer);
    if (!customerNorm) continue;
    if (!byCustomer.has(customerNorm)) {
      byCustomer.set(customerNorm, {
        customer: project.customer,
        customerNorm,
        projects: [],
      });
    }
    byCustomer.get(customerNorm).projects.push(project);
  }

  /** @type {{ customer: string, customerScore: number, project: object, projectScore: number, score: number }[]} */
  const ranked = [];
  for (const group of byCustomer.values()) {
    const customerScore = tokenScore(clientNorm, group.customerNorm);
    if (customerScore < minScore) continue;
    for (const project of group.projects) {
      const candidate = stripFiscalYears(foldLabel(project.project_name));
      const projectScore = tokenScore(projectNorm, candidate.text);
      ranked.push({
        customer: group.customer,
        customerScore,
        project,
        projectScore,
        yearRelation: yearAgreement(forecastProject.years, candidate.years),
        score: Math.min(customerScore, projectScore),
      });
    }
  }

  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.yearRelation !== a.yearRelation) return b.yearRelation - a.yearRelation;
    if (b.customerScore !== a.customerScore) return b.customerScore - a.customerScore;
    if (b.projectScore !== a.projectScore) return b.projectScore - a.projectScore;
    const aActive = a.project.active === false ? 1 : 0;
    const bActive = b.project.active === false ? 1 : 0;
    if (aActive !== bActive) return aActive - bActive;
    return projectIdOf(a.project).localeCompare(projectIdOf(b.project));
  });

  const top = ranked[0];
  if (!top || top.score < minScore || top.projectScore < minScore) {
    return { ...blank, score: top ? roundScore(top.score) : 0 };
  }

  const runnerUp = ranked[1];
  const ambiguous = Boolean(
    runnerUp
    && runnerUp.score >= minScore
    && top.score - runnerUp.score < 0.1
    && runnerUp.yearRelation === top.yearRelation,
  );
  const exactNames = top.customerScore === 1 && top.projectScore === 1;
  const exact = exactNames && top.yearRelation >= 1 && !ambiguous;
  let reason;
  if (ambiguous) {
    reason = `close match; also ${runnerUp.customer} / ${runnerUp.project.project_name}`;
  } else if (exact && top.yearRelation === 2) {
    reason = 'exact client and project; year agrees';
  } else if (exact) {
    reason = 'exact client and project';
  } else if (exactNames && top.yearRelation === 0) {
    reason = 'client and project match; year differs';
  } else {
    reason = `client ${roundScore(top.customerScore)}; project ${roundScore(top.projectScore)}`;
  }

  return {
    suggested_project_id: projectIdOf(top.project),
    suggested_customer: top.customer,
    suggested_project_name: top.project.project_name,
    score: roundScore(top.score),
    confidence: exact ? 'high' : 'low',
    reason,
  };
}

/**
 * @param {number} score
 */
function roundScore(score) {
  return Math.round(score * 1000) / 1000;
}

/**
 * @param {{ client: string, project?: string, source_tabs: string }[]} forecastProjects
 * @param {object[]} projects
 * @param {{ minScore?: number }} [options]
 */
function buildProjectIdSuggestions(forecastProjects, projects, options = {}) {
  return forecastProjects.map((row) => {
    const match = suggestProjectMatch(row, projects, options);
    const client = String(row.client == null ? '' : row.client).trim();
    const project = String(row.project == null ? '' : row.project).trim();
    return {
      client,
      project,
      source_tabs: row.source_tabs,
      suggested_project_id: match.suggested_project_id,
      suggested_customer: match.suggested_customer,
      suggested_project_name: match.suggested_project_name,
      score: match.score,
      confidence: match.confidence,
      reason: match.reason,
      confirmed: false,
      confirmed_project_id: '',
      row_key: suggestionRowKey(client, project),
    };
  });
}

/**
 * Hub qb_projects columns, in write order.
 *
 * @param {object[]} projects
 */
function qbProjectRows(projects) {
  return (projects || []).map((project) => ({
    customer: project.customer,
    project_name: project.project_name,
    project_id: projectIdOf(project),
    parent_customer_id: project.parent_customer_id == null ? '' : String(project.parent_customer_id),
    active: project.active === true,
  }));
}

var SUGGESTION_HEADERS = [
  'client',
  'project',
  'source_tabs',
  'suggested_project_id',
  'suggested_customer',
  'suggested_project_name',
  'score',
  'confidence',
  'reason',
  'confirmed',
  'confirmed_project_id',
  'row_key',
];

var QB_PROJECT_HEADERS = [
  'customer',
  'project_name',
  'project_id',
  'parent_customer_id',
  'active',
];

function isConfirmedCell(value) {
  return value === true || String(value == null ? '' : value).toLowerCase() === 'true';
}

/**
 * Keep a person's checkbox and typed id when suggestions are rebuilt.
 * Column D is the script's guess and is not kept. A row_key that is not in
 * the new suggestions is omitted; count those with droppedConfirmationCount.
 *
 * @param {object[]} suggestions
 * @param {object[]} keptRows Existing hub rows
 */
function applyKeptConfirmations(suggestions, keptRows) {
  const byKey = new Map();
  for (const row of keptRows || []) {
    const key = String(row.row_key || '');
    if (key) byKey.set(key, row);
  }
  return (suggestions || []).map((row) => {
    const kept = byKey.get(row.row_key);
    if (!kept) return row;
    const typed = String(kept.confirmed_project_id == null ? '' : kept.confirmed_project_id).trim();
    return {
      ...row,
      confirmed: isConfirmedCell(kept.confirmed),
      confirmed_project_id: typed,
    };
  });
}

/**
 * Hub rows whose row_key is absent from the rebuilt suggestions.
 * A blank row_key cannot be carried forward, so it counts as dropped.
 *
 * @param {object[]} suggestions
 * @param {object[]} keptRows
 */
function droppedConfirmationCount(suggestions, keptRows) {
  const keys = new Set();
  for (const row of suggestions || []) {
    const key = String(row.row_key || '');
    if (key) keys.add(key);
  }
  let dropped = 0;
  for (const row of keptRows || []) {
    const key = String(row && row.row_key || '');
    if (!key || !keys.has(key)) dropped += 1;
  }
  return dropped;
}

function summarizeProjectIdSuggestions(suggestions, projects) {
  let high = 0;
  let low = 0;
  let none = 0;
  const used = new Set();
  for (const row of suggestions) {
    if (row.confidence === 'high') high += 1;
    else if (row.confidence === 'low') low += 1;
    else none += 1;
    if (row.suggested_project_id) used.add(String(row.suggested_project_id));
  }
  const notInForecast = (projects || []).filter((project) => !used.has(projectIdOf(project))).length;
  return {
    rows: suggestions.length,
    high,
    low,
    none,
    notInForecast,
  };
}

if (typeof module !== 'undefined') {
  module.exports = {
    normalizeProjectLabel,
    suggestionRowKey,
    stripFiscalYears,
    tokenScore,
    suggestProjectMatch,
    buildProjectIdSuggestions,
    isConfirmedCell,
    applyKeptConfirmations,
    droppedConfirmationCount,
    qbProjectRows,
    summarizeProjectIdSuggestions,
    SUGGESTION_HEADERS,
    QB_PROJECT_HEADERS,
  };
}
