const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');
const {
  findHeaderRow,
  forwardFill,
  isCompletedProjectTab,
  monthColumns,
  monthKey,
  parseCurrency,
} = require('../src/apps-script/shared/sheet-parse.js');

function loadGrid(name) {
  return JSON.parse(readFileSync(path.join(__dirname, 'fixtures', `${name}.json`), 'utf8'));
}

describe('findHeaderRow', () => {
  it('finds Client after the title, last-updated line, and color legend', async () => {
    const grid = await loadGrid('cash-flow-forecast-grid');
    assert.equal(findHeaderRow(grid, 'Client'), 10);
    assert.equal(grid[10][0], 'Client');
  });

  it('finds the Retainers header by label rather than a fixed index', async () => {
    const grid = await loadGrid('retainers-grid');
    assert.notEqual(findHeaderRow(grid, 'Client'), findHeaderRow(await loadGrid('cash-flow-forecast-grid'), 'Client'));
    assert.equal(findHeaderRow(grid, 'Client'), 4);
  });

  it('finds the second Date header on a per-client tab', async () => {
    const grid = await loadGrid('client-retainer-grid');
    const retainerHeader = findHeaderRow(grid, 'Date');
    const hoursHeader = findHeaderRow(grid, 'Date', { startRow: retainerHeader + 1 });
    assert.equal(grid[retainerHeader - 1][0], 'Retainer');
    assert.equal(grid[hoursHeader - 1][0], 'Hours Worked');
    assert.equal(findHeaderRow(grid, 'Contract Notes'), 2);
    assert.equal(findHeaderRow(grid, 'Current Retainer Remaining'), 15);
  });

  it('rejects a missing label', async () => {
    const grid = await loadGrid('cash-flow-forecast-grid');
    assert.throws(() => findHeaderRow(grid, 'QB Project ID'), /header QB Project ID not found/);
  });
});

describe('forwardFill', () => {
  it('spreads a merged year across the blank columns to its right', () => {
    assert.deepEqual(forwardFill(['', '', '2022', '', '', '2023', '']), [
      null,
      null,
      '2022',
      '2022',
      '2022',
      '2023',
      '2023',
    ]);
  });

  it('keeps an explicit year and does not fill backward', () => {
    assert.deepEqual(forwardFill([2022, null, 2024]), [2022, 2022, 2024]);
  });
});

describe('monthKey and monthColumns', () => {
  it('trims month names and builds YYYY-MM from the year row above', async () => {
    assert.equal(monthKey('April ', 2026), '2026-04');
    assert.equal(monthKey('Oct', '2022'), '2022-10');
    assert.equal(monthKey('September', '2026'), '2026-09');

    const grid = await loadGrid('cash-flow-forecast-grid');
    const header = findHeaderRow(grid, 'Client');
    assert.deepEqual(monthColumns(grid[header - 1], grid[header]), [
      { column: 7, month: '2022-10' },
      { column: 8, month: '2022-11' },
      { column: 9, month: '2022-12' },
      { column: 10, month: '2023-01' },
      { column: 11, month: '2023-02' },
    ]);
  });

  it('skips Before 9/1/2024 and trims trailing spaces on retainer months', async () => {
    const grid = await loadGrid('retainers-grid');
    const header = findHeaderRow(grid, 'Client');
    assert.deepEqual(monthColumns(grid[header - 1], grid[header]), [
      { column: 11, month: '2026-04' },
      { column: 12, month: '2026-05' },
      { column: 13, month: '2026-06' },
    ]);
  });

  it('rejects a month that has no year', () => {
    assert.throws(() => monthColumns(['', ''], ['Client', 'Oct']), /year must be four digits/);
  });
});

describe('parseCurrency', () => {
  it('parses cash-flow amounts and treats a dash as empty', async () => {
    const grid = await loadGrid('cash-flow-forecast-grid');
    const header = findHeaderRow(grid, 'Client');
    const columns = monthColumns(grid[header - 1], grid[header]);
    const annual = grid[header + 1];

    assert.deepEqual(
      columns.map((column) => parseCurrency(annual[column.column])),
      [1234.5, -216, null, 800, null],
    );
    assert.equal(parseCurrency(annual[4]), 24000);
    assert.equal(parseCurrency('($216.00)'), -216);
    assert.equal(parseCurrency(0), 0);
    assert.equal(parseCurrency(null), null);
    assert.equal(parseCurrency('  '), null);
  });

  it('parses the retainer rate and leaves an inactive month null', async () => {
    const grid = await loadGrid('retainers-grid');
    const header = findHeaderRow(grid, 'Client');
    const row = grid[header + 1];
    assert.equal(parseCurrency(row[3]), 150);
    assert.equal(parseCurrency(row[12]), null);
    assert.equal(parseCurrency(grid[header + 2][3]), 175);
  });

  it('treats N/A as empty and still rejects a broken formula', () => {
    assert.equal(parseCurrency('N/A'), null);
    assert.equal(parseCurrency('n/a'), null);
    assert.equal(parseCurrency('#N/A'), null);
    assert.throws(() => parseCurrency('#REF!'), /currency is not a number/);
  });
});

describe('isCompletedProjectTab', () => {
  it('skips finished project tabs and keeps active ones', () => {
    assert.equal(isCompletedProjectTab('COMPLETED'), true);
    assert.equal(isCompletedProjectTab('COMPLETED - Website'), true);
    assert.equal(isCompletedProjectTab(' completed annual plan'), true);
    assert.equal(isCompletedProjectTab('Annual Plan'), false);
    assert.equal(isCompletedProjectTab('Not Completed'), false);
  });
});
