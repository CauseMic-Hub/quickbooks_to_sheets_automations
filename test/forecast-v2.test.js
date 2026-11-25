const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');
const { buildV2Forecast, migrationCountNote, v2StatusFormulas } = require('../src/apps-script/shared/forecast-v2.js');

const RETAINER = '#3c78d8';
const SOFT = '#fce5cd';

function suggestion(client, project, fields) {
  return {
    client,
    project,
    suggested_project_id: '',
    suggested_customer: '',
    suggested_project_name: '',
    confidence: '',
    confirmed: false,
    confirmed_project_id: '',
    ...fields,
  };
}

function projects() {
  return [
    { customer: 'Harbor Clinic', project_name: 'Annual Plan', project_id: '11', active: true },
    { customer: 'Harbor Clinic', project_name: 'Website', project_id: '12', active: true },
    { customer: 'Cedar Museum', project_name: 'Atrium', project_id: '13', active: true },
    { customer: 'North Clinic', project_name: 'Inactive Wing', project_id: '14', active: false },
    { customer: 'Cedar Museum', project_name: 'Wing', project_id: '15', active: true },
  ];
}

function legacyWorkbook() {
  return JSON.parse(readFileSync(path.join(__dirname, '../fixtures/static/v2-forecast-legacy.json'), 'utf8'));
}

function build() {
  return buildV2Forecast({
    legacy: legacyWorkbook(),
    suggestions: [
      suggestion('Harbor Clinic', 'Annual Plan', { confirmed_project_id: '11', suggested_project_id: '99', confidence: 'high' }),
      suggestion('Harbor Clinic', 'Website', { confirmed: true, suggested_project_id: '12', suggested_customer: 'Harbor Clinic', suggested_project_name: 'Website', confidence: 'low' }),
      suggestion('North Clinic', 'Advisory', { confirmed_project_id: 'manual' }),
      suggestion('Cedar Museum', 'Atrium', { suggested_project_id: '13', suggested_customer: 'Cedar Museum', suggested_project_name: 'Atrium', confidence: 'high' }),
      suggestion('Cedar Museum', 'Lobby', { suggested_project_id: '99', confidence: 'low' }),
      suggestion('North Clinic', 'Inactive Wing', { confirmed_project_id: '14' }),
      suggestion('Cedar Museum', 'East Wing', { confirmed_project_id: '15' }),
      suggestion('Cedar Museum', 'West Wing', { confirmed_project_id: '15' }),
      suggestion('Cedar Museum', 'Annex', { confirmed_project_id: '77' }),
    ],
    qbProjects: projects(),
    forecastStatus: [
      { qb_project_id: '12', month: '2026-01-01', status: 'paid' },
      { qb_project_id: '14', month: '2026-01-01', status: 'paid' },
      { qb_project_id: '15', month: '2026-01-01', status: 'invoiced' },
    ],
    options: { sourceSpreadsheetId: 'SAMPLE', createdOn: '2026-11-20' },
  });
}

describe('v2 forecast migration', () => {
  const model = build();

  it('carries 2026 months, keeps zero, and drops dash and pre-2026 amounts', () => {
    assert.deepEqual(model.months, ['2026-01', '2026-02', '2026-03']);
    const annual = model.rows.find((row) => row.project === 'Annual Plan');
    assert.deepEqual(annual.amounts, { '2026-01': 100, '2026-02': 0, '2026-03': null });
    const website = model.rows.find((row) => row.project === 'Website');
    assert.equal(website.amounts['2026-02'], null);
    assert.equal(model.rows.some((row) => row.project === 'Ancient Hall'), false);
    assert.equal(model.rows.find((row) => row.project === 'Old Annex').client, '');
    assert.equal(model.rows.find((row) => row.project === 'Zero Kept').amounts['2026-01'], 0);
  });

  it('reconciles month totals to zero and reproduces the summary', () => {
    const totals = model.reconciliation.filter((row) => row.check === 'month_total');
    assert.deepEqual(totals.map((row) => [row.month, row.legacy_value, row.v2_value, row.difference, row.status]), [
      ['2026-01', 390, 390, 0, 'ok'],
      ['2026-02', 0, 0, 0, 'ok'],
      ['2026-03', 0, 0, 0, 'ok'],
    ]);
    assert.equal(model.summary.reproduced, true);
    assert.equal(model.summary.mode, 'subtract');
    const starting = model.summary.rows.find((row) => row.key === 'starting_cash');
    assert.equal(starting.cells[0].formula, '');
    assert.equal(starting.cells[0].value, 1000);
    assert.equal(starting.cells[1].formula, '=B7');
    const cashIn = model.summary.rows.find((row) => row.key === 'cash_in');
    assert.equal(cashIn.cells[0].formula, "=SUM('Cash Flow Forecast'!I2:I12)");
    const ending = model.summary.rows.find((row) => row.key === 'ending');
    assert.equal(ending.cells[0].formula, '=B3+B4-B5-B6');
    assert.equal(ending.cells[0].value, 1240);
    const summaryChecks = model.reconciliation.filter((row) => row.check === 'summary');
    assert.equal(summaryChecks.every((row) => row.status === 'ok' && row.difference === 0), true);
  });

  it('writes reviewed ids only, and counts every id state', () => {
    const byProject = Object.fromEntries(model.rows.map((row) => [row.project, row]));
    assert.equal(byProject['Annual Plan'].qbProjectId, 'Harbor Clinic \u2014 Annual Plan (11)');
    assert.equal(byProject.Website.qbProjectId, 'Harbor Clinic \u2014 Website (12)');
    assert.equal(byProject.Advisory.qbProjectId, 'Manual (no QuickBooks project)');
    assert.equal(byProject.Atrium.qbProjectId, '');
    assert.equal(byProject.Lobby.qbProjectId, '');
    assert.equal(byProject['Inactive Wing'].qbProjectId, 'North Clinic \u2014 Inactive Wing (14)');
    assert.equal(byProject['Inactive Wing'].inactive, true);
    assert.equal(byProject['East Wing'].duplicate, true);
    assert.equal(byProject['West Wing'].duplicate, true);
    assert.equal(byProject.Annex.qbProjectId, '77');
    assert.equal(byProject.Annex.idKind, 'raw');
    const atrium = model.reconciliation.find((row) => row.check === 'needs_id' && row.project === 'Atrium');
    assert.equal(atrium.message, 'suggested: Cedar Museum \u2014 Atrium (13)');
    const lobby = model.reconciliation.find((row) => row.check === 'needs_id' && row.project === 'Lobby');
    assert.equal(lobby.message, 'needs a QB Project ID');
    assert.equal(model.reconciliation.some((row) => row.check === 'needs_id' && row.project === 'Advisory'), false);
    assert.deepEqual(model.counts, {
      ...model.counts,
      label: 5,
      manual: 1,
      blank: 4,
      inactive: 2,
      duplicate: 2,
      raw: 1,
      blankClientRows: 2,
      blankClientTotal: 25,
      formulas: 1,
      colorDisagreements: 3,
      carried: 11,
      skipped: 1,
      monthDiffMax: 0,
    });
  });

  it('copies manual fills and flags data-driven colors that disagree', () => {
    const advisory = model.rows.find((row) => row.project === 'Advisory');
    assert.equal(advisory.fills['2026-01'], RETAINER);
    const website = model.rows.find((row) => row.project === 'Website');
    assert.equal(website.fills['2026-01'], undefined);
    const east = model.rows.find((row) => row.project === 'East Wing');
    assert.equal(east.fills['2026-02'], SOFT);
    const colors = model.reconciliation.filter((row) => row.check === 'color');
    assert.equal(colors.length, 3);
    assert.equal(colors.every((row) => row.status === 'review'), true);
    const legend = Object.fromEntries(model.legend.map((entry) => [entry.key, entry.mode]));
    assert.equal(legend.paid, 'automatic');
    assert.equal(model.legend.find((entry) => entry.key === 'paid').color, '#6aa84f');
    assert.equal(legend.pending_signature, 'automatic');
    assert.equal(legend.overdue, 'automatic');
    assert.equal(legend.invoiced, 'automatic');
    assert.equal(legend.retainer_replenishment, 'manual');
    assert.equal(legend.not_set_in_stone, 'manual');
  });

  it('lists the blank-client carry, the formula, and the uncarried tab', () => {
    const blank = model.reconciliation.filter((row) => row.check === 'blank_client');
    assert.deepEqual(blank.map((row) => row.project).sort(), ['Old Annex', 'Zero Kept']);
    const total = model.reconciliation.find((row) => row.check === 'blank_client_total');
    assert.equal(total.v2_value, 25);
    assert.equal(total.message, 'rows=2');
    const formula = model.reconciliation.find((row) => row.check === 'formula');
    assert.equal(formula.project, 'Annual Plan');
    assert.equal(formula.month, '2026-01');
    assert.match(formula.message, /=50\+50/);
    const tabs = model.reconciliation.filter((row) => row.check === 'uncarried_tab');
    assert.deepEqual(tabs.map((row) => row.message), ['tab Notes was not carried']);
    const note = migrationCountNote(model);
    assert.equal(note.includes('Harbor'), false);
    assert.match(note, /month_diff_max=0/);
    assert.match(note, /blank_client_rows=2/);
    assert.match(note, /blank_client_total=25/);
  });

  it('orders status formulas paid, overdue, invoiced, then pending signature', () => {
    const formulas = v2StatusFormulas();
    assert.deepEqual(formulas.map((rule) => rule.key), ['paid', 'overdue', 'invoiced', 'pending_signature']);
    assert.match(formulas[0].formula, /INDIRECT\("qb_status!A:A"\)/);
    assert.match(formulas[3].formula, /Pending Signature/);
    assert.equal(model.readme.some((line) => line.includes('TEST copy')), true);
    assert.equal(model.readme.some((line) => line.includes('forecast_migration_check')), true);
    assert.equal(model.readme.some((line) => line.includes('Manual (no QuickBooks project)')), true);
  });
});
