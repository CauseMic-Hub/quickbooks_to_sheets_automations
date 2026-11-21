const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');
const {
  parseLegacyCashFlow,
  parseLegacyRetainers,
  parseV2CashFlow,
  parseV2Retainers,
} = require('../src/apps-script/shared/forecast-parse.js');
const { dateMonthKey } = require('../src/apps-script/shared/sheet-parse.js');
const { sheetsDateSerial } = require('../src/apps-script/shared/sheet-write.js');

function loadGrid(name) {
  return JSON.parse(readFileSync(path.join(__dirname, 'fixtures', `${name}.json`), 'utf8'));
}

function comparableCell(cell) {
  return {
    client: cell.client,
    project: cell.project,
    contract_status: cell.contract_status,
    contract_type: cell.contract_type,
    month: cell.month,
    expected_amount: cell.expected_amount,
  };
}

function comparableRetainer(row) {
  return {
    client: row.client,
    project: row.project,
    status: row.status,
    rate: row.rate,
    notes: row.notes,
    total_contract_value: row.total_contract_value,
    total_paid: row.total_paid,
    earned_to_date: row.earned_to_date,
    unearned_paid: row.unearned_paid,
  };
}

describe('date month headers', () => {
  it('reads a Sheets serial and an ISO date as YYYY-MM', () => {
    assert.equal(dateMonthKey(sheetsDateSerial('2026-01-01')), '2026-01');
    assert.equal(dateMonthKey('2026-02-01'), '2026-02');
    assert.equal(dateMonthKey('January'), null);
    assert.equal(dateMonthKey('Phase 1'), null);
  });
});

describe('legacy and v2 cash flow', () => {
  it('parses the legacy fixture amounts, including zero', () => {
    const parsed = parseLegacyCashFlow(loadGrid('cash-flow-forecast-grid'));
    const annual = parsed.cells.filter((cell) => cell.project === 'Annual Plan');
    assert.deepEqual(annual.map((cell) => [cell.month, cell.expected_amount]), [
      ['2022-10', 1234.5],
      ['2022-11', -216],
      ['2023-01', 800],
    ]);
    const website = parsed.cells.find((cell) => cell.project === 'Website' && cell.month === '2023-02');
    assert.equal(website.expected_amount, 0);
    assert.equal(website.qb_project_id, null);
  });

  it('emits the same canonical cell from both layouts', () => {
    const january = sheetsDateSerial('2026-01-01');
    const legacy = [
      ['', '', '', '', '', '', '', 2026],
      ['Client', 'Project', 'Contract Status', 'Contract Type', 'Total Contract Value', 'Payment Terms', 'Notes', 'January'],
      ['Harbor Clinic', 'Annual Plan', 'Signed', 'Retainer', 24000, 'Net 30', '', 1234.5],
      ['Client', 'Completed Projects'],
      ['', 'Old Website', '', '', '', '', '', 50],
      ['TOTAL', ''],
    ];
    const v2 = [
      ['Client', 'Project', 'QB Project ID', 'Contract Status', 'Contract Type', 'Total Contract Value', 'Payment Terms', 'Notes', january],
      ['Harbor Clinic', 'Annual Plan', '11', 'Signed', 'Retainer', 24000, 'Net 30', '', 1234.5],
      ['', 'Old Website', '99', '', '', '', '', '', 50],
    ];
    const legacyCells = parseLegacyCashFlow(legacy).cells.map(comparableCell);
    const v2Parsed = parseV2CashFlow(v2);
    assert.deepEqual(v2Parsed.cells.map(comparableCell), legacyCells);
    assert.equal(v2Parsed.cells[0].qb_project_id, '11');
    assert.equal(v2Parsed.projects[0].qb_project_id, '11');
    assert.equal(v2Parsed.cells.length, 1);
    assert.equal(v2Parsed.unparsed_project_id, 0);
  });

  it('keeps a completed-band row only when includeBlankClient is set', () => {
    const grid = [
      ['', '', '', '', '', '', '', 2026],
      ['Client', 'Project', 'Contract Status', 'Contract Type', 'Total Contract Value', 'Payment Terms', 'Notes', 'January'],
      ['Harbor Clinic', 'Annual Plan', 'Signed', 'Retainer', 24000, 'Net 30', '', 10],
      ['TOTAL', ''],
      ['Client', 'Completed Projects'],
      ['', 'Old Annex', '', '', '', '', '', 25],
    ];
    assert.equal(parseLegacyCashFlow(grid).cells.length, 1);
    const carried = parseLegacyCashFlow(grid, { includeBlankClient: true });
    assert.deepEqual(carried.cells.map((cell) => [cell.client, cell.project, cell.expected_amount]), [
      ['Harbor Clinic', 'Annual Plan', 10],
      ['', 'Old Annex', 25],
    ]);
    assert.equal(carried.projects[1].blank_client, true);
  });

  it('reads a numeric id, a digit string, and a picklist label, and counts other text', () => {
    const january = sheetsDateSerial('2026-01-01');
    const parsed = parseV2CashFlow([
      ['Client', 'Project', 'QB Project ID', january],
      ['North Clinic', 'Website', 42, 10],
      ['North Clinic', 'Plan (phase)', 'North Clinic \u2014 Plan (phase) (43)', 20],
      ['Cedar Museum', 'Atrium', '0044', 30],
      ['Cedar Museum', 'Lobby', '', 40],
      ['Cedar Museum', 'Annex', 'not-an-id', 50],
    ]);
    assert.deepEqual(parsed.projects.map((row) => row.qb_project_id), ['42', '43', '0044', '', '']);
    assert.equal(parsed.cells.find((cell) => cell.project === 'Plan (phase)').qb_project_id, '43');
    assert.equal(parsed.cells.find((cell) => cell.project === 'Annex').qb_project_id, null);
    assert.equal(parsed.unparsed_project_id, 1);
  });

  it('treats the Manual label as parsed and not an id', () => {
    const january = sheetsDateSerial('2026-01-01');
    const parsed = parseV2CashFlow([
      ['Client', 'Project', 'QB Project ID', january],
      ['North Clinic', 'Advisory', 'Manual (no QuickBooks project)', 40],
    ]);
    assert.equal(parsed.projects[0].manual, true);
    assert.equal(parsed.projects[0].qb_project_id, '');
    assert.equal(parsed.cells[0].manual, true);
    assert.equal(parsed.cells[0].qb_project_id, null);
    assert.equal(parsed.unparsed_project_id, 0);
  });
});

describe('legacy and v2 retainers', () => {
  it('emits the same retainer and earned records, and reads the v2 lead columns', () => {
    const april = sheetsDateSerial('2026-04-01');
    const legacy = [
      ['', '', '', '', '', '', '', '', '', '', '', 2026],
      ['Client', 'Project', 'Status', 'Rate', 'Notes', 'Total Contract Value', 'Total Paid', 'Earned To Date', 'Unearned (Contract Value)', 'Unearned (Paid)', 'Before 9/1/2024', 'April'],
      ['Harbor Clinic', 'Annual Plan', 'On Track', 150, '', 24000, 18000, 12000, 12000, 6000, 3000, 1500],
    ];
    const v2 = [
      ['Client', 'Project', 'QB Project ID', 'Status', 'Rate', 'Notes', 'Total Contract Value', 'Total Paid', 'Earned To Date', 'Unearned (Paid)', 'Replenish Threshold', 'Replenish Amount', 'Project Lead', april],
      ['Harbor Clinic', 'Annual Plan', '11', 'On Track', 150, '', 24000, 18000, 12000, 6000, 5000, 8000, 'Alex', 1500],
    ];
    const legacyParsed = parseLegacyRetainers(legacy);
    const v2Parsed = parseV2Retainers(v2);
    assert.deepEqual(v2Parsed.retainers.map(comparableRetainer), legacyParsed.retainers.map(comparableRetainer));
    assert.deepEqual(
      v2Parsed.earned.map(({ month, earned_amount: amount }) => [month, amount]),
      legacyParsed.earned.map(({ month, earned_amount: amount }) => [month, amount]),
    );
    assert.equal(v2Parsed.retainers[0].qb_project_id, '11');
    assert.equal(v2Parsed.retainers[0].replenish_threshold, 5000);
    assert.equal(v2Parsed.retainers[0].replenish_amount, 8000);
    assert.equal(v2Parsed.retainers[0].project_lead, 'Alex');
    assert.equal(legacyParsed.retainers[0].qb_project_id, null);
    assert.equal(legacyParsed.retainers[0].project_lead, null);
    assert.equal(legacyParsed.earned[0].month, '2026-04');
  });
});

describe('live forecast snapshots', () => {
  const legacyPath = path.join(__dirname, '../fixtures/live/legacy.json');
  const v2Path = path.join(__dirname, '../fixtures/live/v2.json');
  const live = existsSync(legacyPath) && existsSync(v2Path);

  (live ? it : it.skip)('matches canonical records for rows that exist in both snapshots', () => {
    const legacySnapshot = JSON.parse(readFileSync(legacyPath, 'utf8'));
    const v2Snapshot = JSON.parse(readFileSync(v2Path, 'utf8'));
    const legacyCash = valuesFor(legacySnapshot, 'Cash Flow Forecast');
    const v2Cash = valuesFor(v2Snapshot, 'Cash Flow Forecast');
    const legacyRetainers = valuesFor(legacySnapshot, 'Retainers');
    const v2Retainers = valuesFor(v2Snapshot, 'Retainers');
    const legacyCells = parseLegacyCashFlow(legacyCash).cells;
    const v2Cells = parseV2CashFlow(v2Cash).cells;
    assert.ok(legacyCells.length > 0);
    assert.ok(v2Cells.length > 0);
    const v2ByKey = new Map(v2Cells.map((cell) => [cellKey(cell), cell]));
    const overlap = legacyCells.filter((cell) => v2ByKey.has(cellKey(cell)));
    for (const cell of overlap) {
      assert.deepEqual(comparableCell(v2ByKey.get(cellKey(cell))), comparableCell(cell));
    }
    const legacyRows = parseLegacyRetainers(legacyRetainers).retainers;
    const v2Rows = parseV2Retainers(v2Retainers).retainers;
    assert.ok(legacyRows.length > 0);
    assert.ok(v2Rows.length > 0);
  });
});

function valuesFor(snapshot, title) {
  const sheet = (snapshot.sheets || []).find((item) => item.title === title);
  if (!sheet) throw new Error(`live snapshot is missing ${title}`);
  return sheet.values;
}

function cellKey(cell) {
  return `${cell.client}\u001f${cell.project}\u001f${cell.month}`;
}
