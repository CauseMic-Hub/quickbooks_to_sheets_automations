/**
 * Searchable QuickBooks project labels for the v2 forecast dropdown,
 * and the id parser those labels have to round-trip through.
 * Active projects only. The forecast workbook is never written.
 */

var QB_PROJECT_PICKLIST_HEADERS = ['label', 'project_id', 'customer', 'project_name'];

/**
 * `<customer> — <project_name> (<project_id>)`.
 * The id is always the final parenthetical, so a name may contain
 * parentheses, commas, braces, or an em dash.
 *
 * @param {unknown} customer
 * @param {unknown} projectName
 * @param {unknown} projectId
 */
function qbProjectPicklistLabel(customer, projectName, projectId) {
  return `${customer} \u2014 ${projectName} (${projectId})`;
}

/**
 * @param {object} project
 */
function _picklistProjectId(project) {
  if (!project) return '';
  if (project.project_id != null && String(project.project_id) !== '') return String(project.project_id);
  if (project.source_id != null && String(project.source_id) !== '') return String(project.source_id);
  return '';
}

/**
 * @param {unknown} left
 * @param {unknown} right
 */
function _comparePicklistText(left, right) {
  const a = String(left == null ? '' : left).toLowerCase();
  const b = String(right == null ? '' : right).toLowerCase();
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Active projects, sorted by customer then project name, case-insensitive.
 *
 * @param {object[]} projects
 */
function qbManualLabel() {
  if (typeof QB_PROJECT_MANUAL_LABEL === 'string' && QB_PROJECT_MANUAL_LABEL) {
    return QB_PROJECT_MANUAL_LABEL;
  }
  if (typeof module !== 'undefined') {
    return require('../config.js').QB_PROJECT_MANUAL_LABEL;
  }
  throw new Error('QB_PROJECT_MANUAL_LABEL is not set');
}

function isManualProjectLabel(value) {
  const text = String(value == null ? '' : value).trim().toLowerCase();
  return text !== '' && text === qbManualLabel().trim().toLowerCase();
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isManualProjectId(value) {
  return Boolean(value && typeof value === 'object' && value.manual === true);
}

function qbProjectPicklistRows(projects) {
  const rows = [];
  for (const project of projects || []) {
    if (!project || project.active !== true) continue;
    const projectId = _picklistProjectId(project);
    if (!projectId) continue;
    rows.push({
      label: qbProjectPicklistLabel(project.customer, project.project_name, projectId),
      project_id: projectId,
      customer: project.customer,
      project_name: project.project_name,
    });
  }
  rows.sort((a, b) => {
    const byCustomer = _comparePicklistText(a.customer, b.customer);
    if (byCustomer) return byCustomer;
    const byName = _comparePicklistText(a.project_name, b.project_name);
    if (byName) return byName;
    return _comparePicklistText(a.project_id, b.project_id);
  });
  return [{
    label: qbManualLabel(),
    project_id: 'manual',
    customer: '',
    project_name: '',
  }].concat(rows);
}

/**
 * QB Project ID cell.
 * A finite number becomes its integer digits.
 * Text that trims to digits stays those digits.
 * Text ending in `(digits)` uses those digits, including a picklist label
 * whose project name itself contains parentheses.
 * The Manual label returns { manual: true }, which is not an id and is not null.
 * Anything else, including blank, is null.
 *
 * @param {unknown} value
 * @returns {string | { manual: true } | null}
 */
function parseQbProjectIdCell(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return String(Math.trunc(value));
  }
  if (value == null || typeof value === 'boolean') return null;
  const text = String(value).trim();
  if (text === '') return null;
  if (isManualProjectLabel(text)) return { manual: true };
  if (/^\d+$/.test(text)) return text;
  const wrapped = text.match(/\((\d+)\)$/);
  if (wrapped) return wrapped[1];
  return null;
}

/**
 * @param {string} isoDate
 * @param {number} days
 */
function _shiftIsoDate(isoDate, days) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    throw new Error(`Expected YYYY-MM-DD, got ${isoDate}`);
  }
  const [year, month, day] = isoDate.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  utc.setUTCDate(utc.getUTCDate() + days);
  return utc.toISOString().slice(0, 10);
}

/**
 * Inclusive. created_at on asOf, and created_at exactly windowDays earlier, count.
 *
 * @param {unknown} createdAt
 * @param {unknown} asOf
 * @param {number} windowDays
 */
function _projectCreatedWithinWindow(createdAt, asOf, windowDays) {
  if (typeof createdAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(createdAt)) return false;
  if (typeof asOf !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) return false;
  if (!Number.isInteger(windowDays) || windowDays < 0) {
    throw new Error(`windowDays must be a non-negative integer, got ${windowDays}`);
  }
  const start = _shiftIsoDate(asOf, -windowDays);
  return createdAt >= start && createdAt <= asOf;
}

/**
 * One warning per active project created inside the window whose id is on
 * no forecast row. Period is the creation month.
 *
 * @param {object[]} projects
 * @param {{ qb_project_id?: string }[]} forecastProjects
 * @param {{ asOf: string, windowDays?: number, createdAt: string }} options
 */
function projectNotInForecastAlerts(projects, forecastProjects, options) {
  const settings = options || {};
  if (!settings.createdAt) throw new Error('createdAt is required');
  const windowDays = settings.windowDays == null ? 60 : settings.windowDays;
  const known = new Set();
  for (const row of forecastProjects || []) {
    const id = row && row.qb_project_id != null ? String(row.qb_project_id).trim() : '';
    if (id) known.add(id);
  }
  const alerts = [];
  for (const project of projects || []) {
    if (!project || project.active !== true) continue;
    if (!_projectCreatedWithinWindow(project.created_at, settings.asOf, windowDays)) continue;
    const projectId = _picklistProjectId(project);
    if (!projectId || known.has(projectId)) continue;
    alerts.push({
      created_at: settings.createdAt,
      recipe: 'cashflow',
      severity: 'warning',
      alert_type: 'project_not_in_forecast',
      customer: project.customer,
      project: project.project_name,
      period: String(project.created_at).slice(0, 7),
      message: `${project.customer} project ${project.project_name} was created in QuickBooks on ${project.created_at} and is not on the cash flow forecast.`,
      lead: '',
      status: 'new',
    });
  }
  return alerts;
}

if (typeof module !== 'undefined') {
  module.exports = {
    QB_PROJECT_PICKLIST_HEADERS,
    qbProjectPicklistLabel,
    qbProjectPicklistRows,
    qbManualLabel,
    isManualProjectLabel,
    isManualProjectId,
    parseQbProjectIdCell,
    projectNotInForecastAlerts,
  };
}
