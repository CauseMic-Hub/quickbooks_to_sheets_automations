const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeMatchName,
  buildForecastExceptions,
  cashFlowAlerts,
  forecastHubRows,
} = require('../src/apps-script/shared/match.js');
const { previousCalendarMonth, missingLinkedInvoiceIds, forecastStatusRows } = require('../src/apps-script/shared/cash-window.js');

const window = { start: '2026-09-01', end: '2026-09-30' };

test('match names ignore case, space, and punctuation', () => {
  assert.equal(normalizeMatchName('Harbor  Clinic, Inc.'), 'harbor clinic inc');
  assert.equal(normalizeMatchName('A & B'), 'a & b');
});

test('a project id match is high and a duplicate id is not used for amounts', () => {
  const cells = [
    cell('Harbor', 'Website', '2026-09', 1000, '11'),
    cell('Other', 'Website', '2026-09', 1000, '11'),
  ];
  const rows = buildForecastExceptions({
    invoices: [invoice({ source_id: '1', project_id: '11', status: 'open', due_date: '2026-09-15', total: 1000 })],
    payments: [],
    cells,
    clientMap: [],
    window,
    tolerance: 1,
  });
  const missing = rows.find((row) => row.exception_type === 'missing_from_forecast');
  assert.equal(missing.match_method, 'project_id');
  assert.equal(missing.confidence, 'low');
  assert.equal(rows.some((row) => row.exception_type === 'amount_mismatch'), false);
});

test('one project id is a high match and compares the month total', () => {
  const rows = buildForecastExceptions({
    invoices: [
      invoice({ source_id: '1', doc_number: 'A', project_id: '11', status: 'paid', paid_date: '2026-09-10', total: 600 }),
      invoice({ source_id: '2', doc_number: 'B', project_id: '11', status: 'paid', paid_date: '2026-09-12', total: 500 }),
    ],
    payments: [
      { source_id: 'p1', date: '2026-09-10', linked_invoice_ids: ['1'] },
      { source_id: 'p2', date: '2026-09-12', linked_invoice_ids: ['2'] },
    ],
    cells: [cell('Harbor', 'Website', '2026-09', 1000, '11')],
    clientMap: [],
    window,
    tolerance: 1,
  });
  const mismatch = rows.find((row) => row.exception_type === 'amount_mismatch');
  assert.equal(mismatch.invoice_amount, 1100);
  assert.equal(mismatch.forecast_amount, 1000);
  assert.equal(mismatch.difference, 100);
  assert.equal(mismatch.doc_number, 'A, B');
  assert.equal(mismatch.source_id, '');
  assert.equal(rows.filter((row) => row.exception_type === 'paid_this_period').length, 2);
  assert.equal(rows.some((row) => row.exception_type === 'missing_from_forecast'), false);
});

test('a difference inside the tolerance is not a mismatch', () => {
  const rows = buildForecastExceptions({
    invoices: [invoice({ project_id: '11', status: 'open', due_date: '2026-09-02', total: 1000.5 })],
    payments: [],
    cells: [cell('Harbor', 'Website', '2026-09', 1000, '11')],
    clientMap: [],
    window,
    tolerance: 1,
  });
  assert.deepEqual(rows, []);
});

test('client_map is an exact name match and a duplicate map is ignored', () => {
  const cells = [cell('Harbor Clinic', 'FY27 Website', '2026-09', 4000, '')];
  const mapped = buildForecastExceptions({
    invoices: [invoice({ status: 'overdue', due_date: '2026-09-01', total: 4000, customer: 'QBO Harbor', project: 'Site' })],
    payments: [],
    cells,
    clientMap: [{
      qbo_customer: 'QBO Harbor',
      qbo_project: 'Site',
      forecast_client: 'Harbor Clinic',
      forecast_project: 'FY27 Website',
    }],
    window,
    tolerance: 1,
  });
  const overdue = mapped.find((row) => row.exception_type === 'overdue');
  assert.equal(overdue.match_method, 'name');
  assert.equal(overdue.confidence, 'high');
  assert.equal(mapped.some((row) => row.exception_type === 'amount_mismatch'), false);

  const duplicated = buildForecastExceptions({
    invoices: [invoice({ status: 'overdue', due_date: '2026-09-01', customer: 'QBO Harbor', project: 'Site' })],
    payments: [],
    cells,
    clientMap: [
      { qbo_customer: 'QBO Harbor', qbo_project: 'Site', forecast_client: 'Harbor Clinic', forecast_project: 'FY27 Website' },
      { qbo_customer: 'qbo harbor', qbo_project: 'site', forecast_client: 'Other', forecast_project: 'Site' },
    ],
    window,
    tolerance: 1,
  });
  const fallback = duplicated.find((row) => row.exception_type === 'overdue');
  assert.equal(fallback.match_method, '');
  assert.equal(fallback.confidence, 'low');
});

test('an exact normalized name is high, and fuzzy stays low', () => {
  const exact = buildForecastExceptions({
    invoices: [invoice({ status: 'open', due_date: '2026-09-01', total: 10, customer: 'Harbor  Clinic', project: 'Website' })],
    payments: [],
    cells: [cell('Harbor Clinic', 'Website', '2026-09', 10, '')],
    clientMap: [],
    window,
    tolerance: 1,
  });
  assert.equal(exact.length, 0);

  const long = 'alpha beta gamma delta epsilon zeta eta';
  const fuzzy = buildForecastExceptions({
    invoices: [invoice({
      status: 'open',
      due_date: '2026-09-01',
      customer: 'Harbor Clinic',
      project: `${long} extra`,
    })],
    payments: [],
    cells: [cell('Harbor Clinic', long, '2026-09', 10, '')],
    clientMap: [],
    window,
    tolerance: 1,
  });
  const row = fuzzy.find((item) => item.exception_type === 'missing_from_forecast');
  assert.equal(row.match_method, 'fuzzy');
  assert.equal(row.confidence, 'low');
  assert.equal(row.forecast_project, long);
});

test('a close second candidate is left unmatched', () => {
  const stem = 'alpha beta gamma delta epsilon zeta eta';
  const close = buildForecastExceptions({
    invoices: [invoice({ status: 'open', due_date: '2026-09-01', customer: 'Harbor Clinic', project: `${stem} hh` })],
    payments: [],
    cells: [
      cell('Harbor Clinic', stem, '2026-09', 10, ''),
      cell('Harbor Clinic', `${stem} ii`, '2026-09', 10, ''),
    ],
    clientMap: [],
    window,
    tolerance: 1,
  });
  const unmatched = close.find((item) => item.exception_type === 'missing_from_forecast');
  assert.equal(unmatched.match_method, '');
  assert.equal(unmatched.forecast_client, '');
});

test('payments in two months force low confidence and the latest month', () => {
  const rows = buildForecastExceptions({
    invoices: [invoice({
      source_id: '9',
      project_id: '11',
      status: 'paid',
      paid_date: '2026-09-20',
      total: 1000,
    })],
    payments: [
      { source_id: 'p1', date: '2026-08-20', linked_invoice_ids: ['9'] },
      { source_id: 'p2', date: '2026-09-20', linked_invoice_ids: ['9'] },
    ],
    cells: [cell('Harbor', 'Website', '2026-09', 1000, '11')],
    clientMap: [],
    window,
    tolerance: 1,
  });
  const paid = rows.find((row) => row.exception_type === 'paid_this_period');
  assert.equal(paid.month, '2026-09');
  assert.equal(paid.confidence, 'low');
  assert.equal(paid.payment_ids, 'p1,p2');
  assert.ok(rows.some((row) => row.exception_type === 'missing_from_forecast'));
});

test('alerts cover overdue, missing, and mismatches, and skip paid rows', () => {
  const exceptions = buildForecastExceptions({
    invoices: [invoice({
      source_id: '3',
      doc_number: '1044',
      status: 'overdue',
      due_date: '2026-08-01',
      total: 50,
    })],
    payments: [],
    cells: [],
    clientMap: [],
    window,
    tolerance: 1,
  });
  const alerts = cashFlowAlerts(exceptions, '2026-10-01T13:00:00.000Z');
  assert.deepEqual(alerts.map((row) => row.alert_type).sort(), ['missing_from_forecast', 'overdue']);
  assert.equal(alerts.every((row) => row.recipe === 'cashflow' && row.status === 'new'), true);
});

test('forecast status uses the payment month for paid invoices and the due month otherwise', () => {
  const rows = forecastStatusRows([
    invoice({ project_id: '11', status: 'paid', paid_date: '2026-09-04', due_date: '2026-08-01', total: 40, doc_number: '1' }),
    invoice({ project_id: '11', status: 'paid', paid_date: '2026-09-18', due_date: '2026-08-01', total: 60, doc_number: '2' }),
    invoice({ project_id: '11', status: 'open', due_date: '2026-10-15', total: 15, doc_number: '3' }),
    invoice({ project_id: '11', status: 'overdue', due_date: '2026-07-01', total: 5, doc_number: '4' }),
  ]);
  assert.deepEqual(rows, [
    { qb_project_id: '11', month: '2026-07-01', status: 'overdue', amount: 5, doc_number: '4', note: '' },
    { qb_project_id: '11', month: '2026-09-01', status: 'paid', amount: 100, doc_number: '1, 2', note: '2 invoices' },
    { qb_project_id: '11', month: '2026-10-01', status: 'invoiced', amount: 15, doc_number: '3', note: '' },
  ]);
});

test('status history adds payment invoices that are outside the lookback list', () => {
  const extra = missingLinkedInvoiceIds(
    [{ source_id: '1' }],
    [{ linked_invoice_ids: ['1', '2'] }, { linked_invoice_ids: ['2', '3'] }],
  );
  assert.deepEqual(extra, ['2', '3']);
});

test('the closed month is the previous calendar month', () => {
  assert.deepEqual(previousCalendarMonth('2026-10-01'), {
    start: '2026-09-01',
    end: '2026-09-30',
    asOf: '2026-09-30',
  });
  assert.equal(previousCalendarMonth('2026-03-10').end, '2026-02-28');
  assert.equal(previousCalendarMonth('2026-01-02').start, '2025-12-01');
});

test('a manual forecast row is excluded from id, name, and fuzzy matching', () => {
  const rows = buildForecastExceptions({
    invoices: [invoice({
      customer: 'Harbor Clinic',
      project: 'Website',
      project_id: '11',
      status: 'open',
      due_date: '2026-09-02',
      total: 1000,
    })],
    payments: [],
    cells: [{
      ...cell('Harbor Clinic', 'Website', '2026-09', 1000, '11'),
      manual: true,
    }],
    clientMap: [{
      qbo_customer: 'Harbor Clinic',
      qbo_project: 'Website',
      forecast_client: 'Harbor Clinic',
      forecast_project: 'Website',
    }],
    window,
    tolerance: 1,
  });
  const missing = rows.find((row) => row.exception_type === 'missing_from_forecast');
  assert.ok(missing);
  assert.equal(missing.match_method, '');
  assert.equal(missing.confidence, 'low');
});

test('forecast hub rows keep the source row and a stable key', () => {
  const [row] = forecastHubRows([cell('Harbor Clinic', 'Website', '2026-09', 10, '11')]);
  assert.equal(row.row_key, 'harbor clinic|website|2026-09');
  assert.equal(row.source_row, 8);
  assert.equal(row.qb_project_id, '11');
});

function cell(client, project, month, amount, projectId) {
  return {
    client,
    project,
    qb_project_id: projectId,
    contract_type: 'Retainer',
    month,
    expected_amount: amount,
    source_row: 8,
  };
}

function invoice(overrides) {
  return {
    source_system: 'qbo',
    source_id: '1',
    doc_number: '1042',
    customer: 'Harbor Clinic',
    project: 'Website',
    project_id: '',
    txn_date: '2026-08-01',
    due_date: '2026-09-01',
    total: 1000,
    balance: 1000,
    status: 'open',
    paid_date: null,
    ...overrides,
  };
}
