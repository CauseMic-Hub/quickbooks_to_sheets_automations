/**
 * Cash flow grid whose amounts come from QuickBooks forecast_status rows.
 * An open or overdue invoice stays in its due month. A paid invoice is in
 * the month it was paid. No SpreadsheetApp, no network, no credentials.
 */

var _qbGridPicklist = null;
var _qbGridFormulas = null;
if (typeof module !== 'undefined') {
  _qbGridPicklist = require('./project-picklist.js');
  _qbGridFormulas = require('./forecast-v2.js');
}

const QB_CASH_PAID_FILL = '#6aa84f';

function qbCashYearMonths(year) {
  const y = String(year || '2026');
  const months = [];
  for (let month = 1; month <= 12; month += 1) {
    months.push(`${y}-${String(month).padStart(2, '0')}`);
  }
  return months;
}

function qbCashMonthKey(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, '0')}`;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const utc = new Date(Date.UTC(1899, 11, 30) + Math.round(value) * 86400000);
    return `${utc.getUTCFullYear()}-${String(utc.getUTCMonth() + 1).padStart(2, '0')}`;
  }
  const text = String(value == null ? '' : value).trim();
  return /^\d{4}-\d{2}/.test(text) ? text.slice(0, 7) : '';
}

function qbCashRound(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function qbCashLabel(customer, projectName, projectId) {
  const label = _qbGridPicklist ? _qbGridPicklist.qbProjectPicklistLabel : qbProjectPicklistLabel;
  return label(customer, projectName, projectId);
}

/**
 * @param {{
 *   statusRows?: object[],
 *   projects?: object[],
 *   year?: string,
 *   createdOn?: string
 * }} input
 */
function buildQbCashGrid(input) {
  const source = input || {};
  const year = String(source.year || '2026');
  const months = qbCashYearMonths(year);
  const monthSet = new Set(months);
  const projectsById = new Map();
  for (const project of source.projects || []) {
    const id = String(project.project_id != null && project.project_id !== ''
      ? project.project_id
      : (project.source_id || '')).trim();
    if (!id || projectsById.has(id)) continue;
    projectsById.set(id, project);
  }

  const buckets = new Map();
  for (const row of source.statusRows || []) {
    const month = qbCashMonthKey(row.month);
    if (!monthSet.has(month)) continue;
    const amount = Number(row.amount);
    if (!Number.isFinite(amount)) continue;
    const id = String(row.qb_project_id || '').trim();
    if (!buckets.has(id)) buckets.set(id, {});
    const amounts = buckets.get(id);
    amounts[month] = qbCashRound((amounts[month] || 0) + amount);
  }

  const rows = [];
  for (const [id, amounts] of buckets) {
    const project = id ? projectsById.get(id) : null;
    const customer = project && project.customer != null ? String(project.customer).trim() : '';
    const name = project && project.project_name != null ? String(project.project_name).trim() : '';
    rows.push({
      client: id ? customer : '',
      project: id ? (name || id) : '(no QuickBooks project)',
      qbProjectId: id ? qbCashLabel(customer, name || id, id) : '',
      amounts,
    });
  }
  rows.sort((a, b) => {
    if (!a.qbProjectId && b.qbProjectId) return 1;
    if (a.qbProjectId && !b.qbProjectId) return -1;
    const byClient = a.client.toLowerCase().localeCompare(b.client.toLowerCase());
    if (byClient) return byClient;
    return a.project.toLowerCase().localeCompare(b.project.toLowerCase());
  });

  const totals = {};
  for (const month of months) {
    let sum = 0;
    for (const row of rows) {
      if (row.amounts[month] != null) sum = qbCashRound(sum + row.amounts[month]);
    }
    totals[month] = sum;
  }

  const formulas = _qbGridFormulas ? _qbGridFormulas.v2StatusFormulas : v2StatusFormulas;
  const created = String(source.createdOn || '');
  return {
    year,
    months,
    headers: ['Client', 'Project', 'QB Project ID'],
    rows,
    totals,
    legend: [
      { label: 'Paid', key: 'paid', color: QB_CASH_PAID_FILL, mode: 'automatic' },
      { label: 'Overdue', key: 'overdue', color: '#cc0000', mode: 'automatic' },
      { label: 'Invoiced', key: 'invoiced', color: '#000000', mode: 'automatic' },
    ],
    statusFormulas: formulas({ amountColumn: 'D', pending: false }),
    readme: [
      'This TEST workbook is QuickBooks invoice totals, for comparison with the typed cash flow forecast. It is not the live forecast.',
      '',
      `Created: ${created}`,
      `Months: ${year}`,
      '',
      'Where a number comes from',
      'Each amount is the sum of QuickBooks invoice totals for that project and month. An invoice that is still open, including an overdue one, stays in its due month. Once it is paid, it leaves the due month and shows in the month it was paid.',
      'Invoices with no QuickBooks project are one row at the bottom and are not colored.',
      '',
      'Colors',
      'Paid, Overdue, and Invoiced follow the hidden qb_status tab. Paid is green, Overdue is red, and Invoiced is black with white text. The first time you open this file, click Allow access on qb_status.',
      '',
      'This file does not include Hailey\'s typed forecast amounts, contract columns, or the summary cash balances.',
    ],
  };
}

if (typeof module !== 'undefined') {
  module.exports = {
    QB_CASH_PAID_FILL,
    qbCashYearMonths,
    buildQbCashGrid,
  };
}
