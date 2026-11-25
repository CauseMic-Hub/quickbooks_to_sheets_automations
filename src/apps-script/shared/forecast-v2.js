/**
 * Build the v2 cash flow forecast model from a legacy grid.
 * No SpreadsheetApp, no network, no credentials.
 * The Apps Script layer renders the model and writes the hub check tab.
 */

var _v2Parse = null;
var _v2Sheet = null;
var _v2Picklist = null;
var _v2Match = null;
var _v2Validation = null;
var _v2Write = null;
if (typeof module !== 'undefined') {
  _v2Parse = require('./forecast-parse.js');
  _v2Sheet = require('./sheet-parse.js');
  _v2Picklist = require('./project-picklist.js');
  _v2Match = require('./project-match.js');
  _v2Validation = require('./project-id-validation.js');
  _v2Write = require('./sheet-write.js');
}

const V2_CARRY_FROM = '2026-01';

const V2_FORECAST_HEADERS = [
  'Client',
  'Project',
  'QB Project ID',
  'Contract Status',
  'Contract Type',
  'Total Contract Value',
  'Payment Terms',
  'Notes',
];

const MIGRATION_CHECK_HEADERS = [
  'check',
  'v2_row',
  'legacy_row',
  'client',
  'project',
  'month',
  'legacy_value',
  'v2_value',
  'difference',
  'status',
  'message',
];

const V2_PAID_FILL = '#6aa84f';

const LEGEND_FALLBACK = {
  paid: '#38761d',
  pending_signature: '#e69138',
  overdue: '#cc0000',
  retainer_replenishment: '#3c78d8',
  invoiced: '#000000',
};

const AUTOMATIC_LEGEND = new Set(['paid', 'pending_signature', 'overdue', 'invoiced']);
const QB_COLOR_KEYS = ['paid', 'overdue', 'invoiced'];
const SCRATCH_TAB = /^sheet\d+$/i;

function v2Api() {
  return {
    layout: _v2Parse ? _v2Parse.legacyCashFlowLayout : legacyCashFlowLayout,
    label: _v2Picklist ? _v2Picklist.qbProjectPicklistLabel : qbProjectPicklistLabel,
    manualLabel: _v2Picklist ? _v2Picklist.qbManualLabel : qbManualLabel,
    rowKey: _v2Match ? _v2Match.suggestionRowKey : suggestionRowKey,
    reviewed: _v2Validation ? _v2Validation.reviewedProjectId : reviewedProjectId,
    column: _v2Write ? _v2Write.columnToA1 : columnToA1,
  };
}

function parseAmount(value) {
  const parse = _v2Sheet ? _v2Sheet.parseCurrency : parseCurrency;
  return parse(value);
}

function roundCents(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round((number + Number.EPSILON) * 100) / 100;
}

function near(left, right) {
  const a = left == null || left === '' ? 0 : Number(left);
  const b = right == null || right === '' ? 0 : Number(right);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Math.abs(a - b) < 0.02;
}

function textOf(value) {
  if (value == null) return '';
  return String(value).trim();
}

function normHex(value) {
  const raw = textOf(value).toLowerCase();
  if (!raw) return '';
  const short = raw.match(/^#([0-9a-f]{3})$/);
  if (short) {
    const [r, g, b] = short[1].split('');
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  if (/^#[0-9a-f]{6}$/.test(raw)) return raw;
  return '';
}

function usableHex(value) {
  const hex = normHex(value);
  if (!hex || hex === '#ffffff') return '';
  return hex;
}

function legendKey(label) {
  const text = textOf(label).toLowerCase().replace(/\s+/g, ' ');
  if (!text) return '';
  if (text === 'paid') return 'paid';
  if (text === 'overdue') return 'overdue';
  if (text.includes('pending signature')) return 'pending_signature';
  if (text.includes('retainer replenishment')) return 'retainer_replenishment';
  if (text.includes('not set in stone')) return 'not_set_in_stone';
  if (text.includes('invoiced')) return 'invoiced';
  return '';
}

function summaryKey(label) {
  const text = textOf(label).toLowerCase().replace(/\s+/g, ' ');
  if (text === 'total') return 'total';
  if (text === 'starting cash balance') return 'starting_cash';
  if (text === 'cash in') return 'cash_in';
  if (text === 'cash out (payroll)') return 'payroll';
  if (text === 'cash out (other)') return 'other';
  if (text === 'ending balance') return 'ending';
  return '';
}

function amountOrNull(value) {
  try {
    const parsed = parseAmount(value);
    return parsed == null ? null : roundCents(parsed);
  } catch (err) {
    return { error: String(err && err.message ? err.message : err) };
  }
}

function formulaText(formulas, row, column) {
  if (!formulas || !formulas[row]) return '';
  const value = formulas[row][column];
  return typeof value === 'string' && value.trim().startsWith('=') ? value.trim() : '';
}

function swatchAt(backgrounds, row, column) {
  if (!backgrounds || !backgrounds[row]) return '';
  const own = usableHex(backgrounds[row][column]);
  if (own) return own;
  if (column > 0) {
    const left = usableHex(backgrounds[row][column - 1]);
    if (left) return left;
  }
  const right = backgrounds[row][column + 1];
  return usableHex(right);
}

function readLegend(values, backgrounds, headerAt, legendColors) {
  const found = [];
  const seen = new Set();
  for (let row = 0; row < headerAt; row += 1) {
    const line = values[row] || [];
    for (let column = 0; column < line.length; column += 1) {
      const label = textOf(line[column]);
      const key = legendKey(label);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const fromGrid = swatchAt(backgrounds, row, column);
      const supplied = legendColors && (legendColors[label] || legendColors[key]);
      const color = normHex(fromGrid || supplied || LEGEND_FALLBACK[key] || '');
      found.push({
        label,
        key,
        color,
        mode: AUTOMATIC_LEGEND.has(key) ? 'automatic' : 'manual',
        source: fromGrid ? 'legend' : 'fallback',
      });
    }
  }
  for (const key of Object.keys(LEGEND_FALLBACK)) {
    if (seen.has(key)) continue;
    found.push({
      label: key,
      key,
      color: normHex(LEGEND_FALLBACK[key]),
      mode: AUTOMATIC_LEGEND.has(key) ? 'automatic' : 'manual',
      source: 'fallback',
    });
  }
  return found;
}

function checkRow(fields) {
  return {
    check: fields.check,
    v2_row: fields.v2Row == null || fields.v2Row === '' ? '' : fields.v2Row,
    legacy_row: fields.legacyRow == null || fields.legacyRow === '' ? '' : fields.legacyRow,
    client: fields.client || '',
    project: fields.project || '',
    month: fields.month || '',
    legacy_value: fields.legacyValue == null ? '' : fields.legacyValue,
    v2_value: fields.v2Value == null ? '' : fields.v2Value,
    difference: fields.difference == null ? '' : fields.difference,
    status: fields.status,
    message: fields.message || '',
  };
}

function projectIdOf(project) {
  if (!project) return '';
  if (project.project_id != null && String(project.project_id).trim() !== '') {
    return String(project.project_id).trim();
  }
  if (project.source_id != null && String(project.source_id).trim() !== '') {
    return String(project.source_id).trim();
  }
  return '';
}

function projectActive(project) {
  return project && (project.active === true || String(project.active).toLowerCase() === 'true');
}

function indexProjects(projects) {
  const byId = new Map();
  for (const project of projects || []) {
    const id = projectIdOf(project);
    if (!id || id.toLowerCase() === 'manual') continue;
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push(project);
  }
  return byId;
}

function labelForId(byId, id) {
  const list = byId.get(String(id)) || [];
  if (!list.length) return String(id);
  const project = list[0];
  const customer = project.customer == null ? '' : project.customer;
  const name = project.project_name == null ? (project.project || '') : project.project_name;
  return v2Api().label(customer, name, id);
}

function indexSuggestions(suggestions) {
  const byKey = new Map();
  const rowKey = v2Api().rowKey;
  for (const row of suggestions || []) {
    const key = rowKey(row.client, row.project);
    if (key && !byKey.has(key)) byKey.set(key, row);
  }
  return byKey;
}

function indexStatus(rows) {
  const byKey = new Map();
  for (const row of rows || []) {
    const id = textOf(row.qb_project_id || row.project_id);
    const month = textOf(row.month).slice(0, 7);
    const status = textOf(row.status).toLowerCase();
    if (!id || !/^\d{4}-\d{2}$/.test(month) || !status) continue;
    const key = `${id}\u001f${month}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(status);
  }
  return byKey;
}

function dominantStatus(list) {
  const statuses = list || [];
  if (statuses.includes('paid')) return 'paid';
  if (statuses.includes('overdue')) return 'overdue';
  if (statuses.includes('invoiced')) return 'invoiced';
  return '';
}

function headerColumn(header, label) {
  const wanted = textOf(label);
  for (let index = 0; index < header.length; index += 1) {
    if (textOf(header[index]) === wanted) return index;
  }
  return -1;
}

function cellOn(row, column) {
  if (column < 0) return '';
  return textOf(row && row[column]);
}

/**
 * Ordered conditional-format formulas for the month grid.
 * The top-left amount cell is I2. Paid is first.
 *
 * @returns {{ key: string, formula: string }[]}
 */
function v2StatusFormulas(options) {
  const settings = options || {};
  const amountColumn = settings.amountColumn || 'I';
  const idColumn = settings.idColumn || 'C';
  const statusColumn = settings.statusColumn || 'D';
  const idExpr = `IFERROR(REGEXEXTRACT($${idColumn}2&"","\\((\\d+)\\)$"),IF(ISNUMBER($${idColumn}2),TEXT($${idColumn}2,"0"),IF(REGEXMATCH($${idColumn}2&"","^\\d+$"),$${idColumn}2&"","")))`;
  const count = (status) => (
    `IFERROR(COUNTIFS(INDIRECT("qb_status!A:A"),${idExpr},INDIRECT("qb_status!B:B"),${amountColumn}$1,INDIRECT("qb_status!C:C"),"${status}"),0)`
    + `+IFERROR(COUNTIFS(INDIRECT("qb_status!A:A"),IFERROR(VALUE(${idExpr}),""),INDIRECT("qb_status!B:B"),${amountColumn}$1,INDIRECT("qb_status!C:C"),"${status}"),0)`
  );
  const qb = (status) => `=IF(OR(NOT(ISNUMBER(${amountColumn}2)),${idExpr}=""),FALSE,${count(status)}>0)`;
  const rules = [
    { key: 'paid', formula: qb('paid') },
    { key: 'overdue', formula: qb('overdue') },
    { key: 'invoiced', formula: qb('invoiced') },
  ];
  if (settings.pending !== false) {
    rules.push({
      key: 'pending_signature',
      formula: `=AND(ISNUMBER(${amountColumn}2),$${statusColumn}2="Pending Signature")`,
    });
  }
  return rules;
}

function readmeLines(options) {
  const source = textOf(options && options.sourceSpreadsheetId) || '(legacy workbook)';
  const created = textOf(options && options.createdOn) || '';
  return [
    'This is a TEST copy of the cash flow forecast. It is not the live forecast.',
    '',
    `Source workbook: ${source}`,
    `Created: ${created}`,
    '',
    'Colors',
    'Paid, Overdue, and Invoiced are automatic. They follow QuickBooks through the hidden qb_status tab: the row\'s QB Project ID and the month header. Pending Signature is automatic on amount cells whose Contract Status is Pending Signature. Retainer Replenishment, Not set in stone, and any other legend color are manual fills copied from the legacy sheet. Automatic colors replace those legacy fills.',
    '',
    'Adding a project',
    'Add a row on Cash Flow Forecast. Pick the project from the QB Project ID dropdown. If the project is missing, open the hub spreadsheet and use QBO Sync → Refresh QuickBooks projects, then come back and pick it.',
    '',
    'Manual',
    'Choose "Manual (no QuickBooks project)" when the row is not a QuickBooks project. Manual rows are left out of invoice matching. A manual row is not missing an ID.',
    '',
    'Untagged invoices',
    'A QuickBooks invoice that has no project is not colored on this grid. It stays on the hub exceptions list until someone tags it with a project in QuickBooks.',
    '',
    'Reconciliation',
    'The comparison to the legacy workbook is on the hub tab forecast_migration_check. Color rows there are a review aid. They are not alerts.',
    'The first time you open this file, click Allow access on the qb_status tab and on the qb_projects_picklist tab.',
    '',
    'Do not edit the hidden tabs qb_status and qb_projects_picklist.',
  ];
}

function findSummary(values) {
  const rows = [];
  const seen = new Set();
  for (let index = 0; index < values.length; index += 1) {
    const label = textOf((values[index] || [])[0]);
    const key = summaryKey(label);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    rows.push({ key, label, index });
  }
  return rows;
}

function componentValue(entry, monthCols, values) {
  const out = {};
  if (!entry) return out;
  for (const month of monthCols) {
    const parsed = amountOrNull((values[entry.index] || [])[month.column]);
    out[month.month] = parsed && parsed.error ? null : parsed;
  }
  return out;
}

function buildSummary(summaryRows, monthCols, values, formulas, sums, carriedCount) {
  const byKey = new Map(summaryRows.map((row) => [row.key, row]));
  const months = monthCols.map((month) => month.month);
  const starting = componentValue(byKey.get('starting_cash'), monthCols, values);
  const cashIn = componentValue(byKey.get('cash_in'), monthCols, values);
  const payroll = componentValue(byKey.get('payroll'), monthCols, values);
  const other = componentValue(byKey.get('other'), monthCols, values);
  const ending = componentValue(byKey.get('ending'), monthCols, values);
  const total = componentValue(byKey.get('total'), monthCols, values);

  let cashMatches = Boolean(byKey.get('cash_in'));
  if (cashMatches) {
    for (const month of months) {
      if (!near(cashIn[month], sums[month])) cashMatches = false;
    }
  }
  let chain = Boolean(byKey.get('starting_cash')) && Boolean(byKey.get('ending'));
  for (let index = 1; index < months.length; index += 1) {
    if (!near(starting[months[index]], ending[months[index - 1]])) chain = false;
  }
  const subtractOk = chain && months.every((month) => near(
    ending[month],
    roundCents((starting[month] || 0) + (cashIn[month] || 0) - (payroll[month] || 0) - (other[month] || 0)),
  ));
  const addOk = chain && months.every((month) => near(
    ending[month],
    roundCents((starting[month] || 0) + (cashIn[month] || 0) + (payroll[month] || 0) + (other[month] || 0)),
  ));
  let mode = '';
  if (cashMatches && subtractOk) mode = 'subtract';
  else if (cashMatches && addOk) mode = 'add';
  const reproduced = Boolean(mode);
  const totalMatches = Boolean(byKey.get('total')) && months.every((month) => near(total[month], sums[month]));

  const order = summaryRows.map((row) => row.key);
  const rowNumber = {};
  order.forEach((key, index) => {
    rowNumber[key] = index + 2;
  });
  const column = v2Api().column;
  const lastForecastRow = Math.max(2, carriedCount + 1);

  const sheetRows = summaryRows.map((entry) => {
    const legacyValues = {
      total, starting_cash: starting, cash_in: cashIn, payroll, other, ending,
    }[entry.key];
    const cells = months.map((month, monthIndex) => {
      const legacyValue = legacyValues[month] == null ? '' : legacyValues[month];
      if (!reproduced || (entry.key === 'total' && !totalMatches)) {
        return { month, value: legacyValue === '' ? null : legacyValue, formula: '', legacyValue };
      }
      const col = column(1 + monthIndex);
      const forecastCol = column(V2_FORECAST_HEADERS.length + monthIndex);
      if (entry.key === 'cash_in' || (entry.key === 'total' && totalMatches)) {
        const formula = carriedCount
          ? `=SUM('Cash Flow Forecast'!${forecastCol}2:${forecastCol}${lastForecastRow})`
          : '=0';
        return { month, value: sums[month], formula, legacyValue };
      }
      if (entry.key === 'starting_cash' && monthIndex === 0) {
        return { month, value: legacyValue === '' ? null : legacyValue, formula: '', legacyValue };
      }
      if (entry.key === 'starting_cash') {
        const prev = column(monthIndex);
        return {
          month,
          value: ending[months[monthIndex - 1]] == null ? 0 : ending[months[monthIndex - 1]],
          formula: `=${prev}${rowNumber.ending}`,
          legacyValue,
        };
      }
      if (entry.key === 'ending') {
        const start = `${col}${rowNumber.starting_cash}`;
        const cash = `${col}${rowNumber.cash_in}`;
        const sign = mode === 'subtract' ? '-' : '+';
        const payRef = rowNumber.payroll ? `${sign}${col}${rowNumber.payroll}` : '';
        const otherRef = rowNumber.other ? `${sign}${col}${rowNumber.other}` : '';
        const formula = `=${start}+${cash}${payRef}${otherRef}`;
        const value = mode === 'subtract'
          ? roundCents((starting[month] || 0) + (sums[month] || 0) - (payroll[month] || 0) - (other[month] || 0))
          : roundCents((starting[month] || 0) + (sums[month] || 0) + (payroll[month] || 0) + (other[month] || 0));
        return { month, value, formula, legacyValue };
      }
      return { month, value: legacyValue === '' ? null : legacyValue, formula: '', legacyValue };
    });
    return { key: entry.key, label: entry.label, legacyRow: entry.index + 1, cells };
  });

  const formulaNotes = [];
  for (const entry of summaryRows) {
    if (entry.key !== 'payroll' && entry.key !== 'other') continue;
    for (const month of monthCols) {
      const formula = formulaText(formulas, entry.index, month.column);
      if (formula) formulaNotes.push({ label: entry.label, month: month.month, formula });
    }
  }

  return {
    reproduced,
    mode: mode || 'values',
    totalMatches,
    rows: sheetRows,
    formulaNotes,
  };
}

/**
 * @param {{
 *   legacy: { values: unknown[][], formulas?: unknown[][], backgrounds?: string[][], tabs?: string[] },
 *   suggestions?: object[],
 *   qbProjects?: object[],
 *   picklist?: object[],
 *   legendColors?: object,
 *   forecastStatus?: object[],
 *   options?: { startMonth?: string, sourceSpreadsheetId?: string, createdOn?: string }
 * }} input
 */
function buildV2Forecast(input) {
  const source = input || {};
  const legacy = source.legacy || {};
  const values = legacy.values || [];
  const formulas = legacy.formulas || [];
  const backgrounds = legacy.backgrounds || [];
  const options = source.options || {};
  const startMonth = options.startMonth || V2_CARRY_FROM;
  const layout = v2Api().layout(values, { includeBlankClient: true });
  const monthCols = layout.months.filter((month) => month.month >= startMonth);
  if (!monthCols.length) {
    throw new Error(`No legacy month columns on or after ${startMonth}`);
  }
  const months = monthCols.map((month) => month.month);
  const header = layout.header;
  const statusColumn = headerColumn(header, 'Contract Status');
  const typeColumn = headerColumn(header, 'Contract Type');
  const valueColumn = headerColumn(header, 'Total Contract Value');
  const termsColumn = headerColumn(header, 'Payment Terms');
  const notesColumn = headerColumn(header, 'Notes');
  const legend = readLegend(values, backgrounds, layout.headerAt, source.legendColors);
  const colorByHex = new Map();
  for (const entry of legend) {
    if (entry.color && !colorByHex.has(entry.color)) colorByHex.set(entry.color, entry.key);
  }
  for (const entry of legend) {
    if (entry.key === 'paid') entry.color = V2_PAID_FILL;
  }
  const suggestions = indexSuggestions(source.suggestions);
  const projectsById = indexProjects(source.qbProjects);
  const statusByKey = indexStatus(source.forecastStatus);
  const summaryFound = findSummary(values);
  const summaryIndexes = new Set(summaryFound.map((row) => row.index));
  const excluded = new Set(summaryIndexes);
  excluded.add(layout.headerAt);
  for (let index = 0; index < layout.headerAt; index += 1) excluded.add(index);

  const checks = [];
  const skipped = {
    completed_without_carried_amount: 0,
    blank: 0,
  };
  /** @type {object[]} */
  const forecastRows = [];
  const carriedSource = new Set();

  function takeRow(entry, extra) {
    const row = entry.row || [];
    const client = cellOn(row, layout.clientColumn);
    const project = cellOn(row, layout.projectColumn);
    const amounts = {};
    const fills = {};
    const formulaMonths = [];
    let anyCarried = false;
    let net = 0;
    for (const month of monthCols) {
      const parsed = amountOrNull(row[month.column]);
      const formula = formulaText(formulas, entry.sourceIndex, month.column);
      if (parsed && parsed.error) {
        amounts[month.month] = null;
        checks.push(checkRow({
          check: 'amount',
          legacyRow: entry.sourceRow,
          client,
          project,
          month: month.month,
          status: 'review',
          message: parsed.error,
        }));
      } else {
        amounts[month.month] = parsed;
        if (parsed != null) {
          anyCarried = true;
          net = roundCents(net + parsed);
        }
      }
      if (formula) formulaMonths.push({ month: month.month, formula });
      const hex = usableHex(backgrounds[entry.sourceIndex] && backgrounds[entry.sourceIndex][month.column]);
      const key = hex ? colorByHex.get(hex) : '';
      if (key && !AUTOMATIC_LEGEND.has(key)) fills[month.month] = hex;
    }
    const contractValue = amountOrNull(valueColumn < 0 ? null : row[valueColumn]);
    forecastRows.push({
      client,
      project,
      blankClient: client === '',
      contractStatus: cellOn(row, statusColumn),
      contractType: cellOn(row, typeColumn),
      totalContractValue: contractValue && contractValue.error ? null : contractValue,
      paymentTerms: cellOn(row, termsColumn),
      notes: cellOn(row, notesColumn),
      amounts,
      fills,
      formulaMonths,
      net,
      anyCarried,
      legacyRow: entry.sourceRow,
      sourceIndex: entry.sourceIndex,
      outsideBand: Boolean(extra && extra.outsideBand),
    });
    carriedSource.add(entry.sourceIndex);
  }

  for (const entry of layout.body) {
    const probe = {
      row: entry.row,
      sourceRow: entry.sourceRow,
      sourceIndex: entry.sourceRow - 1,
    };
    let anyCarried = false;
    for (const month of monthCols) {
      const parsed = amountOrNull((entry.row || [])[month.column]);
      if (parsed != null && !parsed.error) anyCarried = true;
    }
    if (entry.blankClient && !anyCarried) {
      skipped.completed_without_carried_amount += 1;
      continue;
    }
    if (!cellOn(entry.row, layout.clientColumn) && !cellOn(entry.row, layout.projectColumn)) {
      skipped.blank += 1;
      continue;
    }
    takeRow(probe);
  }

  for (let index = layout.headerAt + 1; index < values.length; index += 1) {
    if (excluded.has(index) || carriedSource.has(index)) continue;
    const row = values[index] || [];
    if (textOf(row[layout.clientColumn]).toLowerCase() === 'client') continue;
    let any = false;
    for (const month of monthCols) {
      const parsed = amountOrNull(row[month.column]);
      if (parsed != null && !parsed.error) any = true;
    }
    if (!any) continue;
    takeRow({
      row,
      sourceRow: index + 1,
      sourceIndex: index,
    }, { outsideBand: true });
  }

  const sums = {};
  for (const month of months) {
    let sum = 0;
    for (const row of forecastRows) {
      if (row.amounts[month] != null) sum = roundCents(sum + row.amounts[month]);
    }
    sums[month] = sum;
  }
  const legacySums = {};
  for (const month of monthCols) {
    let sum = 0;
    for (let index = 0; index < values.length; index += 1) {
      if (excluded.has(index)) continue;
      if (textOf((values[index] || [])[layout.clientColumn]).toLowerCase() === 'client') continue;
      const parsed = amountOrNull((values[index] || [])[month.column]);
      if (parsed == null || parsed.error) continue;
      sum = roundCents(sum + parsed);
    }
    legacySums[month.month] = sum;
  }

  const idCounts = { label: 0, manual: 0, blank: 0, inactive: 0, duplicate: 0, raw: 0 };
  const idUsers = new Map();
  const resolved = forecastRows.map((row) => {
    const suggestion = suggestions.get(v2Api().rowKey(row.client, row.project));
    const reviewed = v2Api().reviewed(suggestion || {});
    let kind = 'blank';
    let value = '';
    let inactive = false;
    if (reviewed.manual) {
      kind = 'manual';
      value = v2Api().manualLabel();
    } else if (reviewed.id) {
      const list = projectsById.get(reviewed.id) || [];
      if (!list.length) {
        kind = 'raw';
        value = reviewed.id;
        inactive = true;
      } else {
        kind = 'label';
        value = labelForId(projectsById, reviewed.id);
        inactive = list.every((project) => !projectActive(project));
      }
      idUsers.set(reviewed.id, (idUsers.get(reviewed.id) || 0) + 1);
    }
    return { ...row, suggestion, reviewed, idKind: kind, idValue: value, inactive };
  });
  resolved.forEach((row, index) => {
    const duplicate = Boolean(row.reviewed.id) && (idUsers.get(row.reviewed.id) || 0) > 1;
    row.duplicate = duplicate;
    row.v2Row = index + 2;
    if (row.idKind === 'label') idCounts.label += 1;
    else if (row.idKind === 'manual') idCounts.manual += 1;
    else if (row.idKind === 'blank') idCounts.blank += 1;
    else idCounts.raw += 1;
    if (row.inactive) idCounts.inactive += 1;
    if (duplicate) idCounts.duplicate += 1;
  });

  let monthDiffMax = 0;
  for (const month of months) {
    const difference = roundCents(sums[month] - legacySums[month]);
    monthDiffMax = Math.max(monthDiffMax, Math.abs(difference));
    checks.push(checkRow({
      check: 'month_total',
      month,
      legacyValue: legacySums[month],
      v2Value: sums[month],
      difference,
      status: difference === 0 ? 'ok' : 'review',
      message: difference === 0 ? '' : 'month total does not match the legacy grid',
    }));
  }

  const summary = buildSummary(summaryFound, monthCols, values, formulas, sums, resolved.length);
  for (const line of summary.rows) {
    for (const cell of line.cells) {
      const legacyValue = cell.legacyValue === '' ? null : cell.legacyValue;
      const v2Value = cell.value == null ? null : cell.value;
      const difference = roundCents((v2Value || 0) - (legacyValue || 0));
      const blankBoth = (legacyValue == null || legacyValue === '') && (v2Value == null || v2Value === '');
      checks.push(checkRow({
        check: 'summary',
        legacyRow: line.legacyRow,
        month: cell.month,
        legacyValue: cell.legacyValue,
        v2Value: cell.value == null ? '' : cell.value,
        difference: blankBoth ? 0 : difference,
        status: blankBoth || near(legacyValue, v2Value) ? 'ok' : 'review',
        message: line.label,
      }));
    }
  }
  if (!summary.reproduced) {
    checks.push(checkRow({
      check: 'summary_logic',
      status: 'review',
      message: 'summary logic could not be reproduced; values were carried',
    }));
  } else if (summaryFound.some((row) => row.key === 'total') && !summary.totalMatches) {
    checks.push(checkRow({
      check: 'summary_logic',
      status: 'review',
      message: 'TOTAL was carried as values',
    }));
  }

  let blankClientRows = 0;
  let blankClientTotal = 0;
  let formulaCount = 0;
  let colorDisagreements = 0;
  for (const row of resolved) {
    if (row.blankClient) {
      blankClientRows += 1;
      blankClientTotal = roundCents(blankClientTotal + row.net);
      checks.push(checkRow({
        check: 'blank_client',
        v2Row: row.v2Row,
        legacyRow: row.legacyRow,
        client: row.client,
        project: row.project,
        status: 'review',
        message: 'blank Client was carried; do not infer a client',
      }));
    }
    if (row.outsideBand) {
      checks.push(checkRow({
        check: 'outside_band',
        v2Row: row.v2Row,
        legacyRow: row.legacyRow,
        client: row.client,
        project: row.project,
        status: 'review',
        message: 'row was outside the project bands and was carried so the month total matches',
      }));
    }
    for (const item of row.formulaMonths) {
      formulaCount += 1;
      checks.push(checkRow({
        check: 'formula',
        v2Row: row.v2Row,
        legacyRow: row.legacyRow,
        client: row.client,
        project: row.project,
        month: item.month,
        v2Value: row.amounts[item.month] == null ? '' : row.amounts[item.month],
        status: 'review',
        message: `carried formula value; legacy formula ${item.formula}`,
      }));
    }
    if (!row.reviewed.manual && !row.reviewed.id) {
      let message = 'needs a QB Project ID';
      const suggestedId = textOf(row.suggestion && row.suggestion.suggested_project_id);
      const confidence = textOf(row.suggestion && row.suggestion.confidence).toLowerCase();
      if (suggestedId && confidence === 'high') {
        message = `suggested: ${labelForId(projectsById, suggestedId)}`;
      }
      checks.push(checkRow({
        check: 'needs_id',
        v2Row: row.v2Row,
        legacyRow: row.legacyRow,
        client: row.client,
        project: row.project,
        status: 'review',
        message,
      }));
    }
    if (row.inactive) {
      checks.push(checkRow({
        check: 'inactive_id',
        v2Row: row.v2Row,
        legacyRow: row.legacyRow,
        client: row.client,
        project: row.project,
        status: 'review',
        message: projectsById.has(row.reviewed.id)
          ? 'confirmed id is inactive on qb_projects'
          : 'confirmed id is not on qb_projects',
      }));
    }
    if (row.duplicate) {
      checks.push(checkRow({
        check: 'duplicate_id',
        v2Row: row.v2Row,
        legacyRow: row.legacyRow,
        client: row.client,
        project: row.project,
        status: 'review',
        message: `reviewed id ${row.reviewed.id} is on more than one row`,
      }));
    }
    for (const month of months) {
      const hex = usableHex(backgrounds[row.sourceIndex] && backgrounds[row.sourceIndex][monthCols.find((item) => item.month === month).column]);
      const key = hex ? colorByHex.get(hex) : '';
      if (!key || !QB_COLOR_KEYS.includes(key)) continue;
      if (row.reviewed.manual) {
        colorDisagreements += 1;
        checks.push(checkRow({
          check: 'color',
          v2Row: row.v2Row,
          legacyRow: row.legacyRow,
          client: row.client,
          project: row.project,
          month,
          status: 'review',
          message: `legacy fill is ${key}; row is manual`,
        }));
        continue;
      }
      const id = row.reviewed.id;
      const actual = id ? dominantStatus(statusByKey.get(`${id}\u001f${month}`)) : '';
      if (actual === key) continue;
      colorDisagreements += 1;
      checks.push(checkRow({
        check: 'color',
        v2Row: row.v2Row,
        legacyRow: row.legacyRow,
        client: row.client,
        project: row.project,
        month,
        status: 'review',
        message: id
          ? (actual ? `legacy fill is ${key}; forecast_status is ${actual}` : `legacy fill is ${key}; forecast_status has no row`)
          : `legacy fill is ${key}; no reviewed id`,
      }));
    }
  }

  const carriedNames = new Set(['Cash Flow Forecast', 'Retainers']);
  const skippedTabs = [];
  for (const tab of legacy.tabs || []) {
    if (carriedNames.has(tab) || SCRATCH_TAB.test(tab)) continue;
    skippedTabs.push(tab);
    checks.push(checkRow({
      check: 'uncarried_tab',
      status: 'review',
      message: `tab ${tab} was not carried`,
    }));
  }
  if ((legacy.tabs || []).length && !(legacy.tabs || []).includes('Retainers')) {
    checks.push(checkRow({
      check: 'uncarried_tab',
      status: 'review',
      message: 'Retainers tab is missing from the legacy workbook',
    }));
  }

  const skippedTotal = skipped.completed_without_carried_amount + skipped.blank;
  checks.push(checkRow({
    check: 'row_counts',
    status: 'ok',
    legacyValue: skippedTotal,
    v2Value: resolved.length,
    difference: 0,
    message: `carried=${resolved.length}; skipped=${skippedTotal}; completed_without_carried_amount=${skipped.completed_without_carried_amount}; blank=${skipped.blank}`,
  }));
  checks.push(checkRow({
    check: 'blank_client_total',
    status: 'ok',
    v2Value: blankClientTotal,
    message: `rows=${blankClientRows}`,
  }));
  checks.push(checkRow({
    check: 'id_status',
    status: 'ok',
    message: `label=${idCounts.label}; manual=${idCounts.manual}; blank=${idCounts.blank}; inactive=${idCounts.inactive}; duplicate=${idCounts.duplicate}; raw=${idCounts.raw}`,
  }));

  const counts = {
    monthDiffMax,
    label: idCounts.label,
    manual: idCounts.manual,
    blank: idCounts.blank,
    inactive: idCounts.inactive,
    duplicate: idCounts.duplicate,
    raw: idCounts.raw,
    blankClientRows,
    blankClientTotal,
    formulas: formulaCount,
    colorDisagreements,
    carried: resolved.length,
    skipped: skippedTotal,
    skippedCompleted: skipped.completed_without_carried_amount,
    formatCells: resolved.length * months.length,
    summaryReproduced: summary.reproduced,
  };

  return {
    months,
    headers: V2_FORECAST_HEADERS.slice(),
    rows: resolved.map((row) => ({
      v2Row: row.v2Row,
      legacyRow: row.legacyRow,
      client: row.client,
      project: row.project,
      blankClient: row.blankClient,
      qbProjectId: row.idValue,
      idKind: row.idKind,
      inactive: row.inactive,
      duplicate: row.duplicate,
      contractStatus: row.contractStatus,
      contractType: row.contractType,
      totalContractValue: row.totalContractValue,
      paymentTerms: row.paymentTerms,
      notes: row.notes,
      amounts: row.amounts,
      fills: row.fills,
    })),
    summary,
    legend,
    readme: readmeLines(options),
    reconciliation: checks,
    counts,
    statusFormulas: v2StatusFormulas(),
    skippedTabs,
    manualLabel: v2Api().manualLabel(),
  };
}

function migrationCountNote(model) {
  const counts = (model && model.counts) || {};
  return [
    `month_diff_max=${counts.monthDiffMax}`,
    `label=${counts.label}`,
    `manual=${counts.manual}`,
    `blank=${counts.blank}`,
    `inactive=${counts.inactive}`,
    `duplicate=${counts.duplicate}`,
    `raw=${counts.raw}`,
    `blank_client_rows=${counts.blankClientRows}`,
    `blank_client_total=${counts.blankClientTotal}`,
    `formulas=${counts.formulas}`,
    `color_disagreements=${counts.colorDisagreements}`,
    `carried=${counts.carried}`,
    `skipped=${counts.skipped}`,
    `format_cells=${counts.formatCells}`,
    `summary_reproduced=${counts.summaryReproduced ? 1 : 0}`,
  ].join(';');
}

if (typeof module !== 'undefined') {
  module.exports = {
    V2_CARRY_FROM,
    V2_FORECAST_HEADERS,
    MIGRATION_CHECK_HEADERS,
    LEGEND_FALLBACK,
    v2StatusFormulas,
    buildV2Forecast,
    migrationCountNote,
  };
}
