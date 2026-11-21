const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const {
  qbProjectPicklistLabel,
  qbProjectPicklistRows,
  parseQbProjectIdCell,
  projectNotInForecastAlerts,
} = require('../src/apps-script/shared/project-picklist.js');

describe('qb project picklist label', () => {
  it('keeps parentheses, commas, braces, an em dash, and a trailing (deleted)', () => {
    assert.equal(
      qbProjectPicklistLabel('North Clinic, Inc.', 'Plan \u2014 {A} (phase)', '42'),
      'North Clinic, Inc. \u2014 Plan \u2014 {A} (phase) (42)',
    );
    const deleted = qbProjectPicklistLabel('North Clinic', 'Website (deleted)', '42');
    assert.equal(deleted, 'North Clinic \u2014 Website (deleted) (42)');
    assert.equal(parseQbProjectIdCell(deleted), '42');
    assert.equal(
      parseQbProjectIdCell(qbProjectPicklistLabel('North Clinic', 'Plan (phase)', '42')),
      '42',
    );
  });

  it('puts Manual first, then active projects sorted by customer and name', () => {
    const rows = qbProjectPicklistRows([
      { customer: 'cedar museum', project_name: 'Zebra', source_id: '3', active: true },
      { customer: 'Cedar Museum', project_name: 'atrium', source_id: '2', active: true },
      { customer: 'North Clinic', project_name: 'Plan (2)', source_id: '9', active: true },
      { customer: 'North Clinic', project_name: 'Website (deleted)', source_id: '8', active: false },
    ]);
    assert.deepEqual(rows.map((row) => row.project_id), ['manual', '2', '3', '9']);
    assert.equal(rows[0].label, 'Manual (no QuickBooks project)');
    assert.equal(rows[0].customer, '');
    assert.equal(rows[1].label, 'Cedar Museum \u2014 atrium (2)');
    assert.equal(rows[3].label, 'North Clinic \u2014 Plan (2) (9)');
    assert.equal(rows.some((row) => String(row.project_name).includes('(deleted)')), false);
  });
});

describe('parseQbProjectIdCell', () => {
  it('reads a finite number as its integer', () => {
    assert.equal(parseQbProjectIdCell(42), '42');
    assert.equal(parseQbProjectIdCell(42.9), '42');
    assert.equal(parseQbProjectIdCell(Number.NaN), null);
    assert.equal(parseQbProjectIdCell(Number.POSITIVE_INFINITY), null);
  });

  it('reads text that trims to digits', () => {
    assert.equal(parseQbProjectIdCell('  0042  '), '0042');
    assert.equal(parseQbProjectIdCell('42'), '42');
  });

  it('reads a trailing (digits) group, even when the name has its own parentheses', () => {
    assert.equal(parseQbProjectIdCell('North Clinic \u2014 Plan (phase) (42)'), '42');
    assert.equal(parseQbProjectIdCell('  (42) '), '42');
  });

  it('returns a manual sentinel for the Manual label and null for other text', () => {
    assert.deepEqual(parseQbProjectIdCell('Manual (no QuickBooks project)'), { manual: true });
    assert.deepEqual(parseQbProjectIdCell('  manual (no quickbooks project) '), { manual: true });
    assert.equal(parseQbProjectIdCell(null), null);
    assert.equal(parseQbProjectIdCell(undefined), null);
    assert.equal(parseQbProjectIdCell(''), null);
    assert.equal(parseQbProjectIdCell('   '), null);
    assert.equal(parseQbProjectIdCell('not-an-id'), null);
    assert.equal(parseQbProjectIdCell('North Clinic \u2014 Plan (phase)'), null);
  });
});

describe('project_not_in_forecast', () => {
  const createdAt = '2026-10-01T15:00:00.000Z';

  it('alerts an active project created inside the window and missing from the forecast', () => {
    const alerts = projectNotInForecastAlerts(
      [
        {
          customer: 'North Clinic',
          project_name: 'Website',
          source_id: '42',
          active: true,
          created_at: '2026-09-12',
        },
        {
          customer: 'North Clinic',
          project_name: 'Known',
          source_id: '43',
          active: true,
          created_at: '2026-09-20',
        },
        {
          customer: 'Cedar Museum',
          project_name: 'Old wing',
          source_id: '44',
          active: true,
          created_at: '2026-08-01',
        },
        {
          customer: 'Cedar Museum',
          project_name: 'Edge',
          source_id: '45',
          active: true,
          created_at: '2026-08-02',
        },
        {
          customer: 'North Clinic',
          project_name: 'Website (deleted)',
          source_id: '46',
          active: false,
          created_at: '2026-09-20',
        },
        {
          customer: 'North Clinic',
          project_name: 'Undated',
          source_id: '47',
          active: true,
        },
      ],
      [{ qb_project_id: '43' }, { qb_project_id: '' }],
      { asOf: '2026-10-01', windowDays: 60, createdAt },
    );
    assert.deepEqual(alerts.map((row) => row.project), ['Website', 'Edge']);
    assert.equal(alerts[0].severity, 'warning');
    assert.equal(alerts[0].alert_type, 'project_not_in_forecast');
    assert.equal(alerts[0].customer, 'North Clinic');
    assert.equal(alerts[0].period, '2026-09');
    assert.equal(alerts[0].status, 'new');
    assert.equal(
      alerts[0].message,
      'North Clinic project Website was created in QuickBooks on 2026-09-12 and is not on the cash flow forecast.',
    );
    assert.equal(alerts[1].period, '2026-08');
  });
});
