const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');
const { rowsMatchingAlerts } = require('../src/apps-script/shared/alerts.js');
const {
  evaluateRetainers,
  retainerExceptions,
  withTimeEntryRowKeys,
} = require('../src/apps-script/shared/retainers.js');

const fixture = JSON.parse(
  readFileSync(path.join(__dirname, 'fixtures', 'retainer-inputs.json'), 'utf8'),
);

function evaluate(overrides = {}) {
  return evaluateRetainers({
    period: fixture.period,
    terms: fixture.terms,
    entries: fixture.entries,
    ...overrides,
  });
}

describe('evaluateRetainers', () => {
  it('sums billable hours, flags threshold and negative balances, and holds alerts', () => {
    const rows = evaluate();
    const byProject = Object.fromEntries(rows.map((row) => [row.project, row]));

    assert.deepEqual(
      rows.map((row) => row.project),
      ['Data', 'Quiet', 'Advisory', 'Website', 'Audit'],
    );

    assert.equal(byProject.Website.hours_used, 16.5);
    assert.equal(byProject.Website.hours_remaining, 3.5);
    assert.equal(byProject.Website.flag, 'below_threshold');

    assert.equal(byProject.Advisory.hours_remaining, -2);
    assert.equal(byProject.Advisory.hold, true);
    assert.equal(byProject.Advisory.flag, null);

    assert.equal(byProject.Data.flag, 'negative_balance');
    assert.equal(byProject.Quiet.hours_used, 0);
    assert.equal(byProject.Quiet.flag, null);

    assert.equal(byProject.Audit.flag, 'unmapped');
    assert.equal(byProject.Audit.hours_remaining, null);
    assert.equal(byProject.Volunteer, undefined);
  });

  it('treats remaining hours equal to the threshold as healthy', () => {
    const [row] = evaluateRetainers({
      period: '2026-08',
      terms: [
        {
          customer: 'Cedar Clinic',
          project: 'Quiet',
          allotment_hours: 5,
          replenish_threshold: 5,
          hold: false,
        },
      ],
      entries: [],
    });
    assert.equal(row.hours_remaining, 5);
    assert.equal(row.flag, null);
  });

  it('rejects duplicate project terms', () => {
    const term = fixture.terms[0];
    assert.throws(
      () => evaluate({ terms: [term, { ...term }] }),
      /Duplicate project terms/,
    );
  });
});

describe('retainerExceptions', () => {
  it('keeps threshold, negative, and unmapped rows, and drops held projects', () => {
    const rows = evaluate();
    const exceptions = retainerExceptions(rows);
    assert.deepEqual(
      exceptions.map((row) => row.project),
      ['Data', 'Website', 'Audit'],
    );

    const alerted = rowsMatchingAlerts(exceptions, ['below_threshold', 'negative_balance']);
    assert.deepEqual(
      alerted.map((row) => row.project),
      ['Data', 'Website'],
    );
  });
});

describe('withTimeEntryRowKeys', () => {
  it('adds the recipe key without changing the source entry', () => {
    const [entry] = fixture.entries;
    const [keyed] = withTimeEntryRowKeys([entry]);
    assert.equal(keyed.row_key, 'qbt::t1');
    assert.equal(entry.row_key, undefined);
  });
});
