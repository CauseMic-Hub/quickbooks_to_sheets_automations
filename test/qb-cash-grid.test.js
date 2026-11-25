const test = require('node:test');
const assert = require('node:assert/strict');
const { buildQbCashGrid } = require('../src/apps-script/shared/qb-cash-grid.js');
const { sheetsDateSerial } = require('../src/apps-script/shared/sheet-write.js');

const projects = [
  { project_id: '11', customer: 'Harbor Clinic', project_name: 'Annual Plan' },
  { project_id: '12', customer: 'North Clinic', project_name: 'Website' },
];

test('an overdue invoice stays in its due month and a paid invoice moves to the paid month', () => {
  const model = buildQbCashGrid({
    year: '2026',
    projects,
    statusRows: [
      { qb_project_id: '11', month: '2026-10-01', status: 'overdue', amount: 10000 },
      { qb_project_id: '12', month: '2026-11-01', status: 'paid', amount: 400 },
      { qb_project_id: '12', month: '2026-03-01', status: 'paid', amount: 50 },
    ],
  });
  const harbor = model.rows.find((row) => row.project === 'Annual Plan');
  assert.equal(harbor.amounts['2026-10'], 10000);
  assert.equal(harbor.amounts['2026-11'], undefined);
  assert.equal(harbor.qbProjectId, 'Harbor Clinic — Annual Plan (11)');
  const north = model.rows.find((row) => row.project === 'Website');
  assert.equal(north.amounts['2026-11'], 400);
  assert.equal(north.amounts['2026-03'], 50);
  assert.equal(model.totals['2026-10'], 10000);
  assert.equal(model.totals['2026-11'], 400);
  assert.equal(model.months.length, 12);
  assert.equal(model.months[0], '2026-01');
  assert.equal(model.months[11], '2026-12');
});

test('reads a Sheets date serial the way the hub returns forecast_status months', () => {
  const model = buildQbCashGrid({
    year: '2026',
    projects,
    statusRows: [
      { qb_project_id: '11', month: sheetsDateSerial('2026-10-01'), status: 'overdue', amount: 10 },
    ],
  });
  assert.equal(model.rows[0].amounts['2026-10'], 10);
});

test('sums two invoices in one month and keeps an invoice with no project', () => {
  const model = buildQbCashGrid({
    year: '2026',
    projects,
    statusRows: [
      { qb_project_id: '11', month: '2026-01-01', status: 'invoiced', amount: 20 },
      { qb_project_id: '11', month: '2026-01-01', status: 'paid', amount: 5 },
      { qb_project_id: '', month: '2026-02-01', status: 'overdue', amount: 7 },
      { qb_project_id: '11', month: '2025-12-01', status: 'overdue', amount: 99 },
    ],
  });
  assert.equal(model.rows[0].amounts['2026-01'], 25);
  assert.equal(model.rows.at(-1).project, '(no QuickBooks project)');
  assert.equal(model.rows.at(-1).qbProjectId, '');
  assert.equal(model.rows.at(-1).amounts['2026-02'], 7);
  assert.equal(model.totals['2025-12'], undefined);
  assert.equal(model.totals['2026-01'], 25);
  assert.equal(model.statusFormulas.map((rule) => rule.key).join(','), 'paid,overdue,invoiced');
  assert.match(model.statusFormulas[0].formula, /D\$1/);
  assert.equal(model.readme.some((line) => line.includes('Harbor')), false);
});
