const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');
const { suggestionRowKey } = require('../src/apps-script/shared/project-match.js');
const qbo = require('../src/apps-script/shared/qbo-transform.js');
const {
  PROJECT_ID_VALIDATION_HEADERS,
  accumulatePaymentCash,
  buildProjectIdValidation,
  effectiveProjectId,
  extractYearTokens,
  formatValidationSummary,
  monthEndIso,
  nextMonthKey,
  scoreCashSeries,
  validationLogNote,
} = require('../src/apps-script/shared/project-id-validation.js');

const projects = JSON.parse(readFileSync(
  path.join(__dirname, '../fixtures/static/project-id-validation.json'),
  'utf8',
)).projects;

const thresholds = {
  strongWithin1: 0.7,
  strongTotalDiffPct: 10,
  partialWithin1: 0.3,
  splitLift: 0.2,
};

function series(start, count, amount) {
  const out = {};
  let month = start;
  for (let index = 0; index < count; index += 1) {
    out[month] = amount;
    month = nextMonthKey(month);
  }
  return out;
}

function cellsFor(client, project, amounts) {
  return Object.entries(amounts).map(([month, expected_amount]) => ({
    client,
    project,
    month,
    expected_amount,
  }));
}

function suggestion(client, project, overrides = {}) {
  return {
    client,
    project,
    source_tabs: 'cash_flow',
    suggested_project_id: '',
    confidence: '',
    confirmed: false,
    confirmed_project_id: '',
    row_key: suggestionRowKey(client, project),
    ...overrides,
  };
}

function run(overrides) {
  return buildProjectIdValidation({
    suggestions: [],
    projects,
    forecastProjects: [],
    forecastCells: [],
    cashByProject: {},
    unassignedByParent: {},
    closedMonth: '2026-10',
    historyStart: '2022-10',
    tolerance: 1,
    thresholds,
    ...overrides,
  });
}

function one(result) {
  assert.equal(result.rows.length, 1);
  return result.rows[0];
}

describe('effective project id', () => {
  it('uses a typed id whether or not the box is checked', () => {
    assert.deepEqual(effectiveProjectId({
      confirmed: false,
      confirmed_project_id: ' 14 ',
      suggested_project_id: '11',
      confidence: 'high',
    }), { id: '14', mapping_source: 'confirmed_id' });
  });

  it('uses the suggestion when the box is checked and the typed id is blank', () => {
    assert.deepEqual(effectiveProjectId({
      confirmed: 'TRUE',
      confirmed_project_id: ' ',
      suggested_project_id: ' 12 ',
      confidence: 'low',
    }), { id: '12', mapping_source: 'confirmed_suggestion' });
  });

  it('scores a blank confirmation as an exception', () => {
    assert.deepEqual(effectiveProjectId({
      confirmed: true,
      confirmed_project_id: '',
      suggested_project_id: '',
    }), { id: '', mapping_source: 'confirmed_blank' });
  });

  it('keeps an unreviewed suggestion out of the v2 id', () => {
    const { reviewedProjectId } = require('../src/apps-script/shared/project-id-validation.js');
    assert.deepEqual(reviewedProjectId({
      confirmed: false,
      confirmed_project_id: ' Manual ',
      suggested_project_id: '11',
      confidence: 'high',
    }), { id: '', manual: true });
    assert.deepEqual(reviewedProjectId({
      confirmed: true,
      confirmed_project_id: '',
      suggested_project_id: '12',
      confidence: 'low',
    }), { id: '12', manual: false });
    assert.deepEqual(reviewedProjectId({
      confirmed: false,
      confirmed_project_id: '',
      suggested_project_id: '11',
      confidence: 'high',
    }), { id: '', manual: false });
  });

  it('uses an unreviewed high suggestion and ignores a low one', () => {
    assert.deepEqual(effectiveProjectId({
      confirmed: false,
      suggested_project_id: '11',
      confidence: 'high',
    }), { id: '11', mapping_source: 'unreviewed_suggestion' });
    assert.deepEqual(effectiveProjectId({
      confirmed: false,
      suggested_project_id: '11',
      confidence: 'low',
    }), { id: '', mapping_source: '' });
  });
});

describe('payment cash and month matching', () => {
  it('sums split, partial, and unassigned lines and drops a zero invoice', () => {
    const bundle = JSON.parse(readFileSync(
      path.join(__dirname, '../fixtures/static/payment-lines.json'),
      'utf8',
    ));
    const invoices = qbo.mapInvoices(bundle.invoices, bundle.payments, bundle.customers, '2023-07-01');
    const lines = qbo.mapPaymentLines(bundle.payments, bundle.customers, invoices);
    const cash = accumulatePaymentCash({ by_project: {}, unassigned: {} }, lines);
    assert.equal(cash.by_project['11']['2023-01'], 200);
    assert.equal(cash.by_project['12']['2023-01'], 80);
    assert.equal(cash.by_project['11']['2023-02'], 100);
    assert.equal(cash.by_project['11']['2023-03'], 50);
    assert.equal(cash.by_project['11']['2023-04'], undefined);
    assert.equal(cash.unassigned['10'], 150);
    assert.equal(monthEndIso('2024-02'), '2024-02-29');
    assert.equal(nextMonthKey('2022-12'), '2023-01');
  });

  it('matches a neighbor month once and keeps an exact month for its own forecast row', () => {
    const shifted = scoreCashSeries({ '2023-03': 1000 }, { '2023-04': 1000 }, 1);
    assert.equal(shifted.matched_months, 0);
    assert.equal(shifted.matched_within_1, 1);
    assert.equal(shifted.forecast_total, 0);
    assert.equal(shifted.total_diff_pct, '');

    const exactWins = scoreCashSeries(
      { '2023-01': 100, '2023-02': 100 },
      { '2023-02': 100 },
      1,
    );
    assert.equal(exactWins.matched_months, 1);
    assert.equal(exactWins.matched_within_1, 1);

    const sharedNeighbor = scoreCashSeries(
      { '2023-01': 100, '2023-03': 100 },
      { '2023-02': 100 },
      1,
    );
    assert.equal(sharedNeighbor.matched_within_1, 1);

    const tolerance = scoreCashSeries({ '2023-01': 100 }, { '2023-01': 101 }, 1);
    assert.equal(tolerance.matched_months, 1);
    const outside = scoreCashSeries({ '2023-01': 100 }, { '2023-01': 102 }, 1);
    assert.equal(outside.matched_months, 0);
    assert.equal(outside.matched_within_1, 0);
  });
});

describe('verdicts', () => {
  const client = 'Linden Library';

  it('marks an unknown id, a shared id, a blank confirmation, and an unscored row', () => {
    const strongCash = series('2023-01', 4, 100);
    const result = run({
      suggestions: [
        suggestion(client, 'Archive', { confirmed_project_id: '999' }),
        suggestion(client, 'Archive', { confirmed_project_id: '12', row_key: 'one' }),
        suggestion(client, 'Reading Room', { confirmed_project_id: '12', row_key: 'two' }),
        suggestion(client, 'Old Stacks', { confirmed: true }),
        suggestion(client, 'Pamphlets', { suggested_project_id: '11', confidence: 'low' }),
        suggestion(client, 'Retainers Only', { source_tabs: 'retainers', confirmed_project_id: '12' }),
      ],
      forecastCells: [
        ...cellsFor(client, 'Archive', strongCash),
        ...cellsFor(client, 'Reading Room', strongCash),
      ],
      cashByProject: { 12: strongCash, 11: strongCash },
    });
    const byKey = Object.fromEntries(result.rows.map((row) => [row.row_key, row]));
    assert.equal(byKey[suggestionRowKey(client, 'Archive')].verdict, 'invalid_id');
    assert.equal(byKey.one.verdict, 'duplicate_id');
    assert.equal(byKey.two.verdict, 'duplicate_id');
    assert.equal(byKey[suggestionRowKey(client, 'Old Stacks')].verdict, 'confirmed_blank');
    assert.equal(byKey[suggestionRowKey(client, 'Old Stacks')].mapping_source, 'confirmed_blank');
    assert.equal(byKey[suggestionRowKey(client, 'Pamphlets')].verdict, '');
    assert.equal(byKey[suggestionRowKey(client, 'Pamphlets')].note, 'not_scored');
    assert.equal(byKey[suggestionRowKey(client, 'Retainers Only')], undefined);
  });

  it('names a row with no past cells and a row with no QuickBooks cash', () => {
    const history = run({
      suggestions: [suggestion(client, 'Archive', { confirmed_project_id: '12' })],
    });
    assert.equal(one(history).verdict, 'no_forecast_history');

    const quiet = run({
      suggestions: [suggestion(client, 'Archive', { confirmed_project_id: '12' })],
      forecastCells: cellsFor(client, 'Archive', series('2023-01', 3, 100)),
    });
    assert.equal(one(quiet).verdict, 'no_qbo_activity');
    assert.equal(one(quiet).forecast_months, 3);
    assert.equal(one(quiet).qbo_months, 0);
  });

  it('prefers a sibling, then strong, partial, and mismatch', () => {
    const forecast = series('2023-01', 10, 100);
    const better = run({
      suggestions: [suggestion(client, 'Archive', { confirmed_project_id: '12' })],
      forecastCells: cellsFor(client, 'Archive', forecast),
      cashByProject: {
        12: series('2023-01', 4, 100),
        11: series('2023-01', 8, 100),
        21: series('2023-01', 10, 100),
      },
    });
    const alt = one(better);
    assert.equal(alt.verdict, 'alternative_better');
    assert.equal(alt.best_alt_project_id, '11');
    assert.equal(alt.best_alt_matched_within_1, 8);
    assert.equal(alt.needs_review, true);
    assert.match(alt.review_reason, /alternative_better/);

    const aligned = run({
      suggestions: [suggestion(client, 'Pamphlets', { confirmed_project_id: '12' })],
      forecastProjects: [{ client, project: 'Pamphlets' }],
      forecastCells: cellsFor(client, 'Pamphlets', forecast),
      cashByProject: { 12: forecast },
    });
    assert.equal(one(aligned).verdict, 'strong');
    assert.equal(one(aligned).matched_within_1, 10);
    assert.equal(one(aligned).total_diff_pct, 0);
    assert.equal(one(aligned).needs_review, false);

    const partial = run({
      suggestions: [suggestion(client, 'Pamphlets', { confirmed_project_id: '12' })],
      forecastProjects: [{ client, project: 'Pamphlets' }],
      forecastCells: cellsFor(client, 'Pamphlets', forecast),
      cashByProject: { 12: series('2023-01', 4, 100) },
    });
    assert.equal(one(partial).verdict, 'partial');
    assert.equal(one(partial).matched_within_1, 4);

    const mismatch = run({
      suggestions: [suggestion(client, 'Pamphlets', { confirmed_project_id: '12' })],
      forecastProjects: [{ client, project: 'Pamphlets' }],
      forecastCells: cellsFor(client, 'Pamphlets', forecast),
      cashByProject: { 12: series('2023-01', 2, 100) },
    });
    assert.equal(one(mismatch).verdict, 'mismatch');
    assert.equal(one(mismatch).matched_within_1, 2);

    const amounts = series('2023-01', 10, 100);
    amounts['2023-02'] = 1000;
    const qboAmounts = series('2023-01', 10, 100);
    const offTotal = run({
      suggestions: [suggestion(client, 'Pamphlets', { confirmed_project_id: '12' })],
      forecastProjects: [{ client, project: 'Pamphlets' }],
      forecastCells: cellsFor(client, 'Pamphlets', amounts),
      cashByProject: { 12: qboAmounts },
    });
    assert.equal(one(offTotal).matched_within_1, 9);
    assert.equal(one(offTotal).total_diff_pct, -47.4);
    assert.equal(one(offTotal).verdict, 'partial');
  });

  it('scores an unreviewed high suggestion and ignores months after the closed month', () => {
    const row = one(run({
      suggestions: [suggestion(client, 'Pamphlets', {
        suggested_project_id: '12',
        confidence: 'high',
      })],
      forecastProjects: [{ client, project: 'Pamphlets' }],
      forecastCells: cellsFor(client, 'Pamphlets', {
        '2023-01': 100,
        '2026-11': 500,
      }),
      cashByProject: { 12: { '2023-01': 100, '2026-12': 900 } },
      closedMonth: '2026-10',
    }));
    assert.equal(row.mapping_source, 'unreviewed_suggestion');
    assert.equal(row.verdict, 'strong');
    assert.equal(row.forecast_months, 1);
    assert.equal(row.qbo_months, 1);
    assert.equal(row.forecast_total, 100);
  });
});

describe('review flags', () => {
  const client = 'Linden Library';

  it('flags an exact sibling name, a deleted sibling, and disagreeing years', () => {
    const exact = one(run({
      suggestions: [suggestion(client, 'Archive', { confirmed_project_id: '12' })],
      forecastCells: cellsFor(client, 'Archive', { '2023-01': 100 }),
      cashByProject: { 12: { '2023-01': 100 } },
    }));
    assert.equal(exact.verdict, 'strong');
    assert.equal(exact.review_reason, 'exact_name_sibling');

    const deleted = one(run({
      suggestions: [suggestion(client, 'Old Stacks', { confirmed_project_id: '12' })],
      forecastCells: cellsFor(client, 'Old Stacks', { '2023-01': 100 }),
      cashByProject: { 12: { '2023-01': 100 } },
    }));
    assert.equal(deleted.review_reason, 'deleted_sibling');

    const years = one(run({
      suggestions: [suggestion(client, '2025 Reading Room', { confirmed_project_id: '14' })],
      forecastProjects: [{ client, project: '2025 Reading Room' }],
      forecastCells: cellsFor(client, '2025 Reading Room', { '2023-01': 100 }),
      cashByProject: { 14: { '2023-01': 100 } },
    }));
    assert.equal(years.verdict, 'strong');
    assert.match(years.review_reason, /year_token_mismatch/);
    assert.equal(years.needs_review, true);

    const fiscal = one(run({
      suggestions: [suggestion(client, 'FY26 Reading Room', { confirmed_project_id: '14' })],
      forecastProjects: [{ client, project: 'FY26 Reading Room' }],
      forecastCells: cellsFor(client, 'FY26 Reading Room', { '2023-01': 100 }),
      cashByProject: { 14: { '2023-01': 100 } },
    }));
    assert.equal(fiscal.verdict, 'strong');
    assert.match(fiscal.review_reason, /fy_vs_calendar/);
    assert.doesNotMatch(fiscal.review_reason, /year_token_mismatch/);
    assert.deepEqual(
      [...extractYearTokens('Support 23-24').years],
      [...extractYearTokens('Support 2023-2024').years],
    );
  });

  it('flags history that only lines up when a sibling is added', () => {
    const forecast = series('2023-01', 10, 100);
    const row = one(run({
      suggestions: [suggestion(client, 'Pamphlets', { confirmed_project_id: '12' })],
      forecastProjects: [{ client, project: 'Pamphlets' }],
      forecastCells: cellsFor(client, 'Pamphlets', forecast),
      cashByProject: {
        12: series('2023-01', 7, 100),
        11: series('2023-08', 2, 100),
      },
    }));
    assert.equal(row.verdict, 'strong');
    assert.equal(row.matched_within_1, 7);
    assert.equal(row.review_reason, 'split_history');
    assert.equal(row.best_alt_project_id, '11');
    assert.equal(row.best_alt_project_name, 'Reading Room');
    assert.equal(row.combined_matched_within_1, 9);
    assert.equal(row.needs_review, true);
  });

  it('flags two legacy rows that share a key and keeps zeros in the total', () => {
    const row = one(run({
      suggestions: [suggestion(client, 'Pamphlets', { confirmed_project_id: '12' })],
      forecastProjects: [
        { client, project: 'Pamphlets' },
        { client, project: 'Pamphlets' },
      ],
      forecastCells: [
        ...cellsFor(client, 'Pamphlets', { '2023-01': 100, '2023-02': 0 }),
        ...cellsFor(client, 'Pamphlets', { '2023-01': 40 }),
      ],
      cashByProject: { 12: { '2023-01': 140 } },
    }));
    assert.equal(row.forecast_total, 140);
    assert.equal(row.forecast_months, 1);
    assert.match(row.review_reason, /duplicate_forecast_key/);
    assert.match(row.note, /duplicate_forecast_key/);
  });
});

describe('validation sheet rows', () => {
  it('writes detail for nonzero months and leaves amounts out of the summary', () => {
    const client = 'Linden Library';
    const result = run({
      suggestions: [suggestion(client, 'Pamphlets', { confirmed_project_id: '12' })],
      forecastProjects: [{ client, project: 'Pamphlets' }],
      forecastCells: cellsFor(client, 'Pamphlets', { '2023-03': 1000 }),
      cashByProject: { 12: { '2023-04': 1000 } },
      unassignedByParent: { 10: 98765 },
    });
    const row = one(result);
    assert.equal(row.parent_unassigned_cash, 98765);
    assert.equal(row.qbo_customer, 'Linden Library');
    assert.equal(row.qbo_active, true);
    assert.deepEqual(result.detail.map((item) => item.month), ['2023-03-01', '2023-04-01']);
    assert.equal(result.detail[0].forecast_amount, 1000);
    assert.equal(result.detail[0].qbo_cash, 0);
    assert.equal(result.detail[1].difference, 1000);
    const verdictIndex = PROJECT_ID_VALIDATION_HEADERS.indexOf('verdict');
    assert.equal(PROJECT_ID_VALIDATION_HEADERS[verdictIndex + 1], 'needs_review');
    assert.equal(PROJECT_ID_VALIDATION_HEADERS[verdictIndex + 2], 'review_reason');
    assert.equal(
      PROJECT_ID_VALIDATION_HEADERS[PROJECT_ID_VALIDATION_HEADERS.indexOf('best_alt_matched_within_1') + 1],
      'combined_matched_within_1',
    );
    const summary = formatValidationSummary(result.rows);
    assert.equal(summary.includes('98765'), false);
    assert.equal(summary.includes('1000'), false);
    assert.match(summary, /partial: 1/);
    assert.match(summary, /Needs review:\n\(none\)/);
    assert.match(validationLogNote(result.rows), /partial=1/);
    assert.equal(summary.includes(row.row_key), false);
  });
});
