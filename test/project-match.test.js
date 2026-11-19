const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');
const {
  applyKeptConfirmations,
  droppedConfirmationCount,
  buildProjectIdSuggestions,
  normalizeProjectLabel,
  qbProjectRows,
  suggestProjectMatch,
  summarizeProjectIdSuggestions,
  SUGGESTION_HEADERS,
} = require('../src/apps-script/shared/project-match.js');
const { listForecastProjects, tabValues } = require('../src/apps-script/shared/forecast-projects.js');

function loadGrid(name) {
  return JSON.parse(readFileSync(path.join(__dirname, 'fixtures', `${name}.json`), 'utf8'));
}

const harbor = [
  {
    customer: 'Harbor Clinic',
    project_name: 'Annual Plan',
    project_id: '11',
    parent_customer_id: '10',
    active: true,
  },
  {
    customer: 'Harbor Clinic',
    project_name: 'Website',
    project_id: '12',
    parent_customer_id: '10',
    active: true,
  },
  {
    customer: 'Harbor Clinic',
    project_name: 'Ad Hoc Marketing Support',
    project_id: '13',
    parent_customer_id: '10',
    active: false,
  },
  {
    customer: 'North Clinic',
    project_name: 'Website',
    project_id: '21',
    parent_customer_id: '20',
    active: true,
  },
];

describe('normalizeProjectLabel', () => {
  it('folds case, punctuation, Inc., and year tokens', () => {
    assert.equal(normalizeProjectLabel('Harbor Clinic, Inc.'), 'harbor clinic');
    assert.equal(normalizeProjectLabel('  HARBOR   CLINIC '), 'harbor clinic');
    assert.equal(normalizeProjectLabel('FY27 Marketing Support'), 'marketing support');
    assert.equal(normalizeProjectLabel("FY '27 Marketing Support"), 'marketing support');
    assert.equal(normalizeProjectLabel('2025 Marketing Support'), 'marketing support');
    assert.equal(normalizeProjectLabel('26 Ad Hoc Retainer'), 'ad hoc retainer');
    assert.equal(normalizeProjectLabel('27 Marketing Support'), 'marketing support');
    assert.equal(normalizeProjectLabel('FY27 Marketing Support'), normalizeProjectLabel('2027 Marketing Support'));
    assert.equal(normalizeProjectLabel('27 FY Marketing Support'), 'marketing support');
    assert.equal(normalizeProjectLabel('Room 22 Rebuild'), 'room 22 rebuild');
    assert.equal(normalizeProjectLabel('Phase 1A'), 'phase 1a');
    assert.equal(normalizeProjectLabel('12 Month Plan'), '12 month plan');
    assert.equal(normalizeProjectLabel('JJ&M Mandel'), normalizeProjectLabel('JJ & M Mandel'));
  });
});

describe('suggestProjectMatch', () => {
  it('returns a high-confidence id and never confirms it', () => {
    const match = suggestProjectMatch(
      { client: 'Harbor Clinic, Inc.', project: 'Annual Plan FY27' },
      harbor,
      { minScore: 0.72 },
    );
    assert.equal(match.suggested_project_id, '11');
    assert.equal(match.confidence, 'high');
    assert.equal(match.reason, 'exact client and project');
    assert.equal(match.score, 1);
  });

  it('stays inside the matched customer', () => {
    const match = suggestProjectMatch(
      { client: 'North Clinic', project: 'Website' },
      harbor,
      { minScore: 0.72 },
    );
    assert.equal(match.suggested_project_id, '21');
    assert.equal(match.suggested_customer, 'North Clinic');
  });

  it('leaves a weak overlap blank with reason no match', () => {
    const match = suggestProjectMatch(
      { client: 'Harbor Clinic', project: 'Unrelated Rebuild' },
      harbor,
      { minScore: 0.72 },
    );
    assert.equal(match.suggested_project_id, '');
    assert.equal(match.suggested_customer, '');
    assert.equal(match.reason, 'no match');
    assert.equal(match.confidence, '');
  });

  it('keeps a partial project match and marks it low confidence', () => {
    const match = suggestProjectMatch(
      { client: 'Harbor Clinic', project: 'Ad Hoc Support' },
      harbor,
      { minScore: 0.72 },
    );
    assert.equal(match.suggested_project_id, '13');
    assert.equal(match.confidence, 'low');
    assert.equal(match.score, 0.75);
    assert.match(match.reason, /project 0.75/);
  });

  it('marks two close projects low confidence', () => {
    const projects = [
      { customer: 'Harbor Clinic', project_name: 'Ad Hoc Support Extra', project_id: '30', active: true },
      { customer: 'Harbor Clinic', project_name: 'Ad Hoc Support Team', project_id: '20', active: true },
    ];
    const match = suggestProjectMatch(
      { client: 'Harbor Clinic', project: 'Ad Hoc Support' },
      projects,
      { minScore: 0.72 },
    );
    assert.equal(match.confidence, 'low');
    assert.match(match.reason, /^close match/);
    assert.equal(match.suggested_project_id, '20');
  });

  it('prefers the candidate whose year token agrees and keeps that match high confidence', () => {
    const projects = [
      { customer: 'Harbor Clinic', project_name: 'Marketing Support', project_id: '1', active: true },
      { customer: 'Harbor Clinic', project_name: 'FY26 Marketing Support', project_id: '2', active: true },
      { customer: 'Harbor Clinic', project_name: '2027 Marketing Support', project_id: '3', active: true },
    ];
    const match = suggestProjectMatch(
      { client: 'Harbor Clinic', project: 'FY27 Marketing Support' },
      projects,
      { minScore: 0.72 },
    );
    assert.equal(match.suggested_project_id, '3');
    assert.equal(match.confidence, 'high');
    assert.equal(match.reason, 'exact client and project; year agrees');
  });

  it('does not treat a conflicting year as an exact match', () => {
    const match = suggestProjectMatch(
      { client: 'Harbor Clinic', project: 'FY27 Marketing Support' },
      [{ customer: 'Harbor Clinic', project_name: '27 Marketing Support', project_id: '9', active: true },
        { customer: 'Harbor Clinic', project_name: 'FY26 Marketing Support', project_id: '8', active: true }],
      { minScore: 0.72 },
    );
    assert.equal(match.suggested_project_id, '9');
    assert.equal(match.confidence, 'high');

    const conflict = suggestProjectMatch(
      { client: 'Harbor Clinic', project: 'FY27 Marketing Support' },
      [{ customer: 'Harbor Clinic', project_name: 'FY26 Marketing Support', project_id: '8', active: true }],
      { minScore: 0.72 },
    );
    assert.equal(conflict.suggested_project_id, '8');
    assert.equal(conflict.confidence, 'low');
    assert.match(conflict.reason, /year differs/);
  });

  it('uses a v2 QB Project ID and still leaves confirmation to a person', () => {
    const rows = buildProjectIdSuggestions(
      [{ client: 'North Clinic', project: 'Something Else', qb_project_id: '12', source_tabs: 'cash_flow' }],
      harbor,
      { minScore: 0.72 },
    );
    assert.equal(rows[0].suggested_project_id, '12');
    assert.equal(rows[0].confidence, 'high');
    assert.equal(rows[0].reason, 'forecast QB Project ID');
    assert.equal(rows[0].confirmed, false);
  });

  it('matches a blank project only to a blank project', () => {
    const projects = [
      { customer: 'Museum', project_name: 'Website', project_id: '2', active: true },
      { customer: 'Museum', project_name: '', project_id: '1', active: true },
    ];
    const match = suggestProjectMatch({ client: 'Museum', project: '' }, projects, { minScore: 0.72 });
    assert.equal(match.suggested_project_id, '1');
    assert.equal(match.confidence, 'high');
  });
});

describe('buildProjectIdSuggestions', () => {
  it('writes confirmed false and a stable row key', () => {
    const rows = buildProjectIdSuggestions(
      [{ client: 'Harbor Clinic ', project: 'Website', source_tabs: 'both' }],
      harbor,
      { minScore: 0.72 },
    );
    assert.deepEqual(Object.keys(rows[0]), SUGGESTION_HEADERS);
    assert.equal(rows[0].confirmed, false);
    assert.equal(rows[0].confirmed_project_id, '');
    assert.equal(rows[0].suggested_project_id, '12');
    assert.equal(rows[0].row_key, 'harbor clinic|website');
    assert.equal(rows[0].client, 'Harbor Clinic');
  });

  it('keeps two forecast projects that differ only by a year', () => {
    const cash = [
      ['Client', 'Project'],
      ['Harbor Clinic', 'FY27 Marketing Support'],
      ['Harbor Clinic', 'Marketing Support'],
    ];
    const rows = listForecastProjects(cash, [['Client', 'Project']], 'legacy');
    assert.deepEqual(rows.map((row) => row.project), ['FY27 Marketing Support', 'Marketing Support']);
  });
});

describe('qb projects and summary', () => {
  it('maps hub columns including the parent customer id', () => {
    assert.deepEqual(qbProjectRows(harbor).map((row) => row.project_id), ['11', '12', '13', '21']);
    assert.equal(qbProjectRows(harbor)[0].parent_customer_id, '10');
    assert.equal(qbProjectRows(harbor)[2].active, false);
  });

  it('counts unmatched QuickBooks projects', () => {
    const suggestions = buildProjectIdSuggestions(
      [{ client: 'Harbor Clinic', project: 'Website', source_tabs: 'cash_flow' }],
      harbor,
      { minScore: 0.72 },
    );
    const summary = summarizeProjectIdSuggestions(suggestions, harbor);
    assert.deepEqual(summary, { rows: 1, high: 1, low: 0, none: 0, notInForecast: 3 });
  });
});

describe('listForecastProjects', () => {
  it('reads both fixture tabs by header and folds the shared projects', () => {
    const rows = listForecastProjects(
      loadGrid('cash-flow-forecast-grid'),
      loadGrid('retainers-grid'),
      'legacy',
    );
    assert.deepEqual(rows, [
      { client: 'Harbor Clinic', project: 'Annual Plan', qb_project_id: '', source_tabs: 'both' },
      { client: 'Harbor Clinic', project: 'Website', qb_project_id: '', source_tabs: 'both' },
    ]);
    assert.deepEqual(
      listForecastProjects(loadGrid('cash-flow-forecast-grid'), loadGrid('retainers-grid'), 'v2'),
      rows,
    );
  });

  it('skips a blank client, a second header, and retainer totals', () => {
    const cash = [
      ['Client', 'Project'],
      ['Harbor Clinic', 'Website'],
      ['Client', 'Completed Projects'],
      ['', 'Old Website'],
      ['TOTAL', ''],
      ['After Total', 'Should Not Appear'],
    ];
    const retainers = [
      ['Client', 'Project'],
      ['Museum', ''],
      ['Total Invoiced (Paid)', '100'],
    ];
    assert.deepEqual(listForecastProjects(cash, retainers, 'v2'), [
      { client: 'Harbor Clinic', project: 'Website', qb_project_id: '', source_tabs: 'cash_flow' },
      { client: 'Museum', project: '', qb_project_id: '', source_tabs: 'retainers' },
    ]);
  });

  it('reads values out of a snapshot keyed by tab', () => {
    const grid = loadGrid('cash-flow-forecast-grid');
    const snapshot = {
      spreadsheetId: 'sample',
      sheets: [{ title: 'Cash Flow Forecast', values: grid }],
    };
    assert.equal(tabValues(snapshot, 'Cash Flow Forecast')[10][0], 'Client');
    assert.throws(() => listForecastProjects(grid, grid, 'other'), /forecastLayout/);
  });
});

describe('applyKeptConfirmations', () => {
  it('keeps a typed id and a checked box, and still replaces column D', () => {
    const rebuilt = applyKeptConfirmations(
      [{
        client: 'Activate',
        project: 'Retainer',
        row_key: 'activate|retainer',
        suggested_project_id: '',
        confirmed: false,
        confirmed_project_id: '',
      }],
      [{
        row_key: 'activate|retainer',
        suggested_project_id: '999',
        confirmed: true,
        confirmed_project_id: '1042',
      }],
    );
    assert.equal(rebuilt[0].suggested_project_id, '');
    assert.equal(rebuilt[0].confirmed, true);
    assert.equal(rebuilt[0].confirmed_project_id, '1042');
  });

  it('drops a row_key that is no longer on the forecast and counts it', () => {
    const rebuilt = applyKeptConfirmations(
      [{
        client: 'Linden Library',
        project: 'Reading Room',
        row_key: 'linden library|reading room',
        suggested_project_id: '11',
        confirmed: false,
        confirmed_project_id: '',
      }],
      [
        {
          row_key: 'linden library|reading room',
          confirmed: 'TRUE',
          confirmed_project_id: ' 11 ',
        },
        {
          row_key: 'linden library|old wing',
          confirmed: true,
          confirmed_project_id: '99',
        },
        { row_key: '', confirmed: true, confirmed_project_id: '100' },
      ],
    );
    assert.equal(rebuilt.length, 1);
    assert.equal(rebuilt[0].confirmed, true);
    assert.equal(rebuilt[0].confirmed_project_id, '11');
    assert.equal(rebuilt[0].suggested_project_id, '11');
    assert.equal(droppedConfirmationCount(rebuilt, [
      { row_key: 'linden library|reading room', confirmed: true },
      { row_key: 'linden library|old wing', confirmed: true },
      { row_key: '', confirmed: true },
    ]), 2);
  });
});
