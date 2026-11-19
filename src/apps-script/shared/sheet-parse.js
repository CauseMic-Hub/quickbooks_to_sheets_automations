const MONTHS = new Map([
  ['jan', 1],
  ['january', 1],
  ['feb', 2],
  ['february', 2],
  ['mar', 3],
  ['march', 3],
  ['apr', 4],
  ['april', 4],
  ['may', 5],
  ['jun', 6],
  ['june', 6],
  ['jul', 7],
  ['july', 7],
  ['aug', 8],
  ['august', 8],
  ['sep', 9],
  ['sept', 9],
  ['september', 9],
  ['oct', 10],
  ['october', 10],
  ['nov', 11],
  ['november', 11],
  ['dec', 12],
  ['december', 12],
]);

/**
 * Blank cells from a merged range are empty. Zero and "-" are real values.
 *
 * @param {unknown} value
 */
function isEmpty(value) {
  return value == null || (typeof value === 'string' && value.trim() === '');
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function cellText(value) {
  if (value == null) return '';
  return String(value).trim();
}

/**
 * First row whose column equals `label` after trimming. Column A is the default.
 * Pass `startRow` when a tab has a second table with the same header (Hours Worked).
 *
 * @param {unknown[][]} rows
 * @param {string} label
 * @param {{ column?: number, startRow?: number }} [options]
 * @returns {number} Zero-based row index
 */
function findHeaderRow(rows, label, options = {}) {
  const column = options.column ?? 0;
  const startRow = options.startRow ?? 0;
  const wanted = cellText(label);
  if (!wanted) throw new Error('header label is empty');
  if (!Number.isInteger(column) || column < 0) {
    throw new Error(`column must be a non-negative integer, got ${column}`);
  }
  if (!Number.isInteger(startRow) || startRow < 0) {
    throw new Error(`startRow must be a non-negative integer, got ${startRow}`);
  }

  for (let index = startRow; index < rows.length; index += 1) {
    const row = rows[index];
    if (!Array.isArray(row)) continue;
    if (cellText(row[column]) === wanted) return index;
  }

  throw new Error(`header ${wanted} not found in column ${column} at or after row ${startRow}`);
}

/**
 * Copy each non-empty cell across the empty cells to its right.
 * Leading empties stay empty. Used for year labels stored in merged cells.
 *
 * @param {unknown[]} cells
 * @returns {unknown[]}
 */
function forwardFill(cells) {
  /** @type {unknown[]} */
  const filled = [];
  let previous = null;
  let hasPrevious = false;
  for (const cell of cells) {
    if (isEmpty(cell)) {
      filled.push(hasPrevious ? previous : null);
    } else {
      previous = cell;
      hasPrevious = true;
      filled.push(cell);
    }
  }
  return filled;
}

/**
 * @param {unknown} monthLabel
 * @returns {number | null}
 */
function monthNumber(monthLabel) {
  const name = cellText(monthLabel).toLowerCase();
  if (!name) return null;
  return MONTHS.get(name) ?? null;
}

/**
 * Trim a month name and pair it with a four-digit year.
 *
 * @param {unknown} monthLabel "April " and "Oct" are both accepted
 * @param {unknown} year
 * @returns {string} YYYY-MM
 */
function monthKey(monthLabel, year) {
  const month = monthNumber(monthLabel);
  if (month == null) {
    throw new Error(`unknown month label ${JSON.stringify(monthLabel)}`);
  }
  const yearText = cellText(year);
  if (!/^\d{4}$/.test(yearText)) {
    throw new Error(`year must be four digits, got ${JSON.stringify(year)}`);
  }
  return `${yearText}-${String(month).padStart(2, '0')}`;
}

/**
 * A v2 month header is a real date, stored as a Sheets serial or YYYY-MM-DD.
 * Serial 0 is 1899-12-30, the same epoch as sheetsDateSerial. The key is YYYY-MM.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
function dateMonthKey(value) {
  if (typeof value === 'string') {
    const text = cellText(value);
    const iso = text.match(/^(\d{4})-(\d{2})-\d{2}$/);
    if (!iso) return null;
    return `${iso[1]}-${iso[2]}`;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > 80000) return null;
  const utc = Date.UTC(1899, 11, 30) + Math.round(value) * 86400000;
  const date = new Date(utc);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  if (year < 1990 || year > 2100) return null;
  return `${year}-${String(month).padStart(2, '0')}`;
}

/**
 * Pair a forward-filled year row with month names on the header row.
 * Columns whose header is not a month name (Client, Notes, Before 9/1/2024) are skipped.
 *
 * @param {unknown[]} yearRow
 * @param {unknown[]} headerRow
 * @returns {{ column: number, month: string }[]}
 */
function monthColumns(yearRow, headerRow) {
  const years = forwardFill(yearRow);
  /** @type {{ column: number, month: string }[]} */
  const columns = [];
  const width = Math.max(years.length, headerRow.length);
  for (let column = 0; column < width; column += 1) {
    const label = headerRow[column];
    if (monthNumber(label) == null) continue;
    columns.push({ column, month: monthKey(label, years[column]) });
  }
  return columns;
}

/**
 * Finished per-client project tabs are named with this prefix.
 *
 * @param {unknown} tabName
 */
function isCompletedProjectTab(tabName) {
  return cellText(tabName).toUpperCase().startsWith('COMPLETED');
}

/**
 * "$1,234.50" and "-$216.00" become numbers. "-", blank, and "N/A" become null.
 * Parentheses are a negative amount. An already-numeric cell is returned as-is.
 * A broken formula such as "#REF!" still throws.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
function parseCurrency(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`currency is not finite: ${value}`);
    return value;
  }
  if (value == null) return null;

  let text = cellText(value);
  if (text === '' || text === '-' || text === '—' || text === '–') return null;
  const marker = text.toLowerCase();
  if (marker === 'n/a' || marker === 'na' || marker === '#n/a') return null;

  let negative = false;
  if (text.startsWith('(') && text.endsWith(')')) {
    negative = true;
    text = text.slice(1, -1).trim();
  }
  if (text.startsWith('-')) {
    negative = true;
    text = text.slice(1).trim();
  }
  if (text.startsWith('$')) text = text.slice(1).trim();
  if (text.startsWith('-')) {
    negative = true;
    text = text.slice(1).trim();
  }
  if (text === '') throw new Error(`currency is not a number: ${JSON.stringify(value)}`);

  if (!/^\d{1,3}(,\d{3})*(\.\d+)?$|^\d+(\.\d+)?$/.test(text)) {
    throw new Error(`currency is not a number: ${JSON.stringify(value)}`);
  }

  const amount = Number(text.replaceAll(',', ''));
  if (!Number.isFinite(amount)) throw new Error(`currency is not a number: ${JSON.stringify(value)}`);
  return negative ? -amount : amount;
}

if (typeof module !== 'undefined') {
  module.exports = {
    findHeaderRow,
    forwardFill,
    monthNumber,
    monthKey,
    monthColumns,
    dateMonthKey,
    isCompletedProjectTab,
    parseCurrency,
  };
}
