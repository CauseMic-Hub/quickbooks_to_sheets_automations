const SHEET_ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// Names that do not match the machine-owned pattern and are still hub writes.
const HUB_WRITE_TAB_EXTRAS = [
  'project_id_suggestions',
  'qb_project_picklist',
  'retainer_entries',
  'project_id_validation',
  'project_id_validation_detail',
  'forecast_migration_check',
];

const HUB_WRITE_TAB_PATTERN = /^(raw_[a-z0-9_]+|qb_projects|qb_project_picklist|[a-z0-9_]+_exceptions|[a-z0-9_]+_status|alerts|_sync_log)$/;

/**
 * Hub tabs writeTab may create. Forecast workbooks are a different file
 * and never reach this check. client_map is human-maintained.
 *
 * @param {unknown} tab
 */
function assertHubWriteTab(tab) {
  const name = String(tab == null ? '' : tab);
  if (HUB_WRITE_TAB_EXTRAS.includes(name) || HUB_WRITE_TAB_PATTERN.test(name)) return name;
  throw new Error(
    `Refusing to write hub tab ${name}. `
    + 'Allowed names match raw_*, qb_projects, qb_project_picklist, *_exceptions, *_status, alerts, _sync_log, '
    + `or one of: ${HUB_WRITE_TAB_EXTRAS.join(', ')}`,
  );
}

function isIsoDateOnly(value) {
  return typeof value === 'string' && SHEET_ISO_DATE.test(value);
}

/**
 * Google Sheets serial for a calendar date. Serial 0 is 1899-12-30.
 * 2026-09-15 is 46280, the same serial as the cash-flow sample.
 *
 * @param {string} isoDate YYYY-MM-DD
 */
function sheetsDateSerial(isoDate) {
  if (!isIsoDateOnly(isoDate)) throw new Error(`Expected YYYY-MM-DD, got ${isoDate}`);
  const [year, month, day] = isoDate.split('-').map(Number);
  const utc = Date.UTC(year, month - 1, day);
  const check = new Date(utc);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new Error(`Invalid date ${isoDate}`);
  }
  return Math.round((utc - Date.UTC(1899, 11, 30)) / 86400000);
}

function headersWithSyncedAt(headers) {
  if (!Array.isArray(headers) || headers.length === 0) throw new Error('headers are required');
  const next = headers.map((header) => String(header));
  if (next.some((header) => header.trim() === '')) throw new Error('headers contain a blank column');
  if (!next.includes('synced_at')) next.push('synced_at');
  return next;
}

function trimSheetHeaderRow(row) {
  const headers = (row || []).map((cell) => (cell == null ? '' : String(cell).trim()));
  while (headers.length && headers[headers.length - 1] === '') headers.pop();
  if (headers.some((header) => header === '')) throw new Error('header row has a blank column');
  return headers;
}

/**
 * replace always uses the caller's headers. append and upsert keep an
 * existing header row and add any missing names, including synced_at.
 */
function resolveSheetHeaders(mode, requested, existingHeaderRow) {
  const base = headersWithSyncedAt(requested);
  if (mode === 'replace') return base;
  const existing = trimSheetHeaderRow(existingHeaderRow);
  if (!existing.length) return base;
  const headers = existing.slice();
  for (const header of base) {
    if (!headers.includes(header)) headers.push(header);
  }
  return headers;
}

function columnToA1(index) {
  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`column index must be >= 0, got ${index}`);
  }
  let number = index + 1;
  let letters = '';
  while (number > 0) {
    const remainder = (number - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    number = Math.floor((number - 1) / 26);
  }
  return letters;
}

function quoteSheetName(name) {
  return `'${String(name).replaceAll("'", "''")}'`;
}

function sheetA1Range(sheetTitle, rowCount, columnCount) {
  const rows = Math.max(1, rowCount);
  const columns = Math.max(1, columnCount);
  return `${quoteSheetName(sheetTitle)}!A1:${columnToA1(columns - 1)}${rows}`;
}

function sheetRowKey(row, keyColumns) {
  return keyColumns.map((column) => String(row[column] ?? '')).join('\u001f');
}

/**
 * Update rows that share keyColumns and append the rest. Rows absent from
 * incoming stay as they are.
 */
function mergeUpsertRows(existing, incoming, keyColumns) {
  if (!Array.isArray(keyColumns) || keyColumns.length === 0) {
    throw new Error('upsert requires keyColumns');
  }
  const merged = (existing || []).map((row) => ({ ...row }));
  const index = new Map();
  merged.forEach((row, position) => index.set(sheetRowKey(row, keyColumns), position));
  for (const row of incoming || []) {
    const key = sheetRowKey(row, keyColumns);
    if (index.has(key)) merged[index.get(key)] = { ...merged[index.get(key)], ...row };
    else {
      index.set(key, merged.length);
      merged.push({ ...row });
    }
  }
  return merged;
}

/**
 * Header plus body. YYYY-MM-DD strings become Sheets date serials.
 * Other values are written as-is so numbers and booleans stay typed.
 */
function planSheetGrid(headers, rows) {
  const dateColumns = new Set();
  const values = [headers.slice()];
  for (const row of rows || []) {
    values.push(headers.map((header, index) => {
      const value = row == null ? '' : row[header];
      if (value == null) return '';
      if (isIsoDateOnly(value)) {
        dateColumns.add(index);
        return sheetsDateSerial(value);
      }
      return value;
    }));
  }
  return {
    values,
    dateColumnIndexes: [...dateColumns].sort((left, right) => left - right),
  };
}

function objectsFromGrid(values) {
  if (!values || !values.length) return { headers: [], rows: [] };
  const headers = trimSheetHeaderRow(values[0]);
  const rows = [];
  for (let index = 1; index < values.length; index += 1) {
    const line = values[index] || [];
    const row = {};
    let blank = true;
    headers.forEach((header, column) => {
      const cell = line[column];
      const value = cell == null ? '' : cell;
      if (value !== '') blank = false;
      row[header] = value;
    });
    if (!blank) rows.push(row);
  }
  return { headers, rows };
}

if (typeof module !== 'undefined') {
  module.exports = {
    assertHubWriteTab,
    HUB_WRITE_TAB_EXTRAS,
    isIsoDateOnly,
    sheetsDateSerial,
    headersWithSyncedAt,
    resolveSheetHeaders,
    columnToA1,
    quoteSheetName,
    sheetA1Range,
    mergeUpsertRows,
    planSheetGrid,
    objectsFromGrid,
  };
}
