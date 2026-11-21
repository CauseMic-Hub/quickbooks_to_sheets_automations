/**
 * Legacy and v2 forecast parsers. Both emit the same records.
 * Legacy month headers are names under a merged year row.
 * v2 month headers are first-of-month dates, and QB Project ID is a column.
 */

var _sheetParse = null;
var _projectPicklist = null;
if (typeof module !== 'undefined') {
  _sheetParse = require('./sheet-parse.js');
  _projectPicklist = require('./project-picklist.js');
}

const CASH_STOP = new Set([
  'total',
  'starting cash balance',
  'cash in',
  'cash out (payroll)',
  'cash out (other)',
  'ending balance',
]);

function parseApi() {
  if (_sheetParse) return _sheetParse;
  return {
    findHeaderRow,
    monthColumns,
    dateMonthKey,
    parseCurrency,
    monthNumber,
  };
}

function cellText(value) {
  if (value == null) return '';
  return String(value).trim();
}

function headerIndex(header, label) {
  const wanted = cellText(label);
  for (let index = 0; index < header.length; index += 1) {
    if (cellText(header[index]) === wanted) return index;
  }
  return -1;
}

function cellAt(row, column) {
  if (column < 0) return '';
  return cellText(row[column]);
}

function parseProjectIdCell(value) {
  const parse = _projectPicklist ? _projectPicklist.parseQbProjectIdCell : parseQbProjectIdCell;
  return parse(value);
}

/**
 * Blank and whitespace are not unparsed. Any other cell that is not an id is.
 *
 * @param {unknown[]} row
 * @param {number} column
 */
function takeProjectId(row, column) {
  if (column < 0) return { id: '', manual: false, unparsed: false };
  const raw = row == null ? undefined : row[column];
  const parsed = parseProjectIdCell(raw);
  const manual = _projectPicklist
    ? _projectPicklist.isManualProjectId(parsed)
    : isManualProjectId(parsed);
  if (manual) return { id: '', manual: true, unparsed: false };
  if (parsed != null && typeof parsed !== 'object') return { id: parsed, manual: false, unparsed: false };
  const blank = raw == null || (typeof raw === 'string' && raw.trim() === '');
  return { id: '', manual: false, unparsed: !blank };
}

function blankToNull(value) {
  return value === '' ? null : value;
}

/**
 * @param {unknown[][]} rows
 * @param {'cash_flow' | 'retainers'} source
 */
function projectBody(rows, source, options) {
  const includeBlankClient = source === 'cash_flow' && Boolean(options && options.includeBlankClient);
  const api = parseApi();
  const headerAt = api.findHeaderRow(rows, 'Client');
  const header = rows[headerAt] || [];
  const clientColumn = headerIndex(header, 'Client');
  const projectColumn = headerIndex(header, 'Project');
  if (clientColumn < 0 || projectColumn < 0) {
    throw new Error(`${source} header is missing Client or Project`);
  }
  /** @type {unknown[][]} */
  const body = [];
  let inCompleted = false;
  for (let index = headerAt + 1; index < rows.length; index += 1) {
    const row = rows[index] || [];
    const client = cellAt(row, clientColumn);
    const project = cellAt(row, projectColumn);
    if (client.toLowerCase() === 'client') {
      inCompleted = true;
      continue;
    }
    if (source === 'cash_flow' && CASH_STOP.has(client.toLowerCase())) {
      if (!includeBlankClient || inCompleted) break;
      continue;
    }
    if (source === 'retainers' && client.toLowerCase().startsWith('total')) continue;
    if (!client && !project) continue;
    if (!client && !(includeBlankClient && inCompleted)) continue;
    body.push({ row, sourceRow: index + 1, blankClient: client === '' });
  }
  return { headerAt, header, clientColumn, projectColumn, body };
}

function coerceYearRow(row) {
  return (row || []).map((cell) => {
    if (typeof cell === 'number' && Number.isFinite(cell)) return String(Math.trunc(cell));
    const text = cellText(cell);
    const match = text.match(/^(\d{4})(?:\.0+)?$/);
    return match ? match[1] : cell;
  });
}

function legacyYearRow(rows, headerAt, header) {
  const api = parseApi();
  for (let index = headerAt - 1; index >= 0; index -= 1) {
    const row = rows[index] || [];
    const width = Math.max(row.length, header.length);
    for (let column = 0; column < width; column += 1) {
      if (api.monthNumber(header[column]) == null) continue;
      const coerced = coerceYearRow([row[column]])[0];
      if (/^\d{4}$/.test(cellText(coerced))) return coerceYearRow(row);
    }
  }
  return [];
}

function legacyMonthColumns(rows, headerAt, header) {
  return parseApi().monthColumns(legacyYearRow(rows, headerAt, header), header);
}

function dateMonthColumns(header) {
  const api = parseApi();
  /** @type {{ column: number, month: string }[]} */
  const columns = [];
  header.forEach((cell, column) => {
    const month = api.dateMonthKey(cell);
    if (month) columns.push({ column, month });
  });
  return columns;
}

function amountAt(row, column) {
  return parseApi().parseCurrency(row[column]);
}

/**
 * @param {unknown[][]} rows
 * @param {{ column: number, month: string }[]} months
 */
function legacyCashFlowLayout(rows, options) {
  const table = projectBody(rows, 'cash_flow', options);
  return {
    headerAt: table.headerAt,
    header: table.header,
    clientColumn: table.clientColumn,
    projectColumn: table.projectColumn,
    body: table.body,
    months: legacyMonthColumns(rows, table.headerAt, table.header),
  };
}

function parseCashGrid(rows, months, supplied) {
  const table = supplied || projectBody(rows, 'cash_flow');
  const idColumn = headerIndex(table.header, 'QB Project ID');
  const statusColumn = headerIndex(table.header, 'Contract Status');
  const typeColumn = headerIndex(table.header, 'Contract Type');
  const valueColumn = headerIndex(table.header, 'Total Contract Value');
  const termsColumn = headerIndex(table.header, 'Payment Terms');
  const notesColumn = headerIndex(table.header, 'Notes');
  /** @type {{ client: string, project: string, qb_project_id: string }[]} */
  const projects = [];
  /** @type {object[]} */
  const cells = [];
  let unparsedProjectId = 0;
  for (const entry of table.body) {
    const row = entry.row;
    const client = cellAt(row, table.clientColumn);
    const project = cellAt(row, table.projectColumn);
    const taken = takeProjectId(row, idColumn);
    if (taken.unparsed) unparsedProjectId += 1;
    const qbProjectId = taken.id;
    projects.push({
      client,
      project,
      qb_project_id: qbProjectId,
      manual: taken.manual === true,
      source_row: entry.sourceRow,
      blank_client: entry.blankClient === true,
    });
    if (!project) continue;
    for (const month of months) {
      const expected = amountAt(row, month.column);
      if (expected == null) continue;
      cells.push({
        client,
        project,
        manual: taken.manual === true,
        qb_project_id: blankToNull(qbProjectId),
        contract_status: blankToNull(cellAt(row, statusColumn)),
        contract_type: cellAt(row, typeColumn),
        total_contract_value: numberOrNull(row, valueColumn),
        payment_terms: blankToNull(cellAt(row, termsColumn)),
        notes: blankToNull(cellAt(row, notesColumn)),
        month: month.month,
        expected_amount: expected,
        source_row: entry.sourceRow,
      });
    }
  }
  return { projects, cells, unparsed_project_id: unparsedProjectId };
}

function parseLegacyCashFlow(rows, options) {
  const layout = legacyCashFlowLayout(rows, options);
  return parseCashGrid(rows, layout.months, layout);
}

function parseV2CashFlow(rows) {
  const table = projectBody(rows, 'cash_flow');
  return parseCashGrid(rows, dateMonthColumns(table.header), table);
}

function numberOrNull(row, column) {
  if (column < 0) return null;
  const amount = amountAt(row, column);
  return amount;
}

/**
 * @param {unknown[][]} rows
 * @param {{ column: number, month: string }[]} months
 */
function parseRetainerGrid(rows, months) {
  const table = projectBody(rows, 'retainers');
  const idColumn = headerIndex(table.header, 'QB Project ID');
  const statusColumn = headerIndex(table.header, 'Status');
  const rateColumn = headerIndex(table.header, 'Rate');
  const notesColumn = headerIndex(table.header, 'Notes');
  const contractColumn = headerIndex(table.header, 'Total Contract Value');
  const paidColumn = headerIndex(table.header, 'Total Paid');
  const earnedColumn = headerIndex(table.header, 'Earned To Date');
  const unearnedColumn = headerIndex(table.header, 'Unearned (Paid)');
  const thresholdColumn = headerIndex(table.header, 'Replenish Threshold');
  const replenishColumn = headerIndex(table.header, 'Replenish Amount');
  const leadColumn = headerIndex(table.header, 'Project Lead');
  /** @type {{ client: string, project: string, qb_project_id: string }[]} */
  const projects = [];
  /** @type {object[]} */
  const retainers = [];
  /** @type {object[]} */
  const earned = [];
  let unparsedProjectId = 0;
  for (const entry of table.body) {
    const row = entry.row;
    const client = cellAt(row, table.clientColumn);
    const project = cellAt(row, table.projectColumn);
    const taken = takeProjectId(row, idColumn);
    if (taken.unparsed) unparsedProjectId += 1;
    const qbProjectId = taken.id;
    projects.push({ client, project, qb_project_id: qbProjectId, manual: taken.manual === true });
    retainers.push({
      client,
      project,
      qb_project_id: blankToNull(qbProjectId),
      status: cellAt(row, statusColumn),
      rate: numberOrNull(row, rateColumn),
      notes: blankToNull(cellAt(row, notesColumn)),
      total_contract_value: numberOrNull(row, contractColumn),
      total_paid: numberOrNull(row, paidColumn),
      earned_to_date: numberOrNull(row, earnedColumn),
      unearned_paid: numberOrNull(row, unearnedColumn),
      replenish_threshold: numberOrNull(row, thresholdColumn),
      replenish_amount: numberOrNull(row, replenishColumn),
      project_lead: blankToNull(cellAt(row, leadColumn)),
    });
    for (const month of months) {
      const earnedAmount = amountAt(row, month.column);
      if (earnedAmount == null) continue;
      earned.push({
        client,
        project,
        qb_project_id: blankToNull(qbProjectId),
        month: month.month,
        earned_amount: earnedAmount,
      });
    }
  }
  return { projects, retainers, earned, unparsed_project_id: unparsedProjectId };
}

function parseLegacyRetainers(rows) {
  const table = projectBody(rows, 'retainers');
  return parseRetainerGrid(rows, legacyMonthColumns(rows, table.headerAt, table.header));
}

function parseV2Retainers(rows) {
  const table = projectBody(rows, 'retainers');
  return parseRetainerGrid(rows, dateMonthColumns(table.header));
}

if (typeof module !== 'undefined') {
  module.exports = {
    legacyCashFlowLayout,
    parseLegacyCashFlow,
    parseV2CashFlow,
    parseLegacyRetainers,
    parseV2Retainers,
  };
}
