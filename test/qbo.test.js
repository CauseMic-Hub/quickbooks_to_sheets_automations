import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { deriveInvoiceStatus } from './cash-flow.js';

function loadN8n(file) {
  const code = readFileSync(new URL(file, import.meta.url), 'utf8');
  return new Function(
    '$input',
    '$',
    '$now',
    `${code}\nreturn { buildEntityQuery, nextPageQuery, pageExhausted, planQboRequests, mapQboRun, mapInvoices, mapPayments, mapProjects, toCashSnapshot, invoiceStatus };`,
  )(undefined, undefined, undefined);
}

const qbo = loadN8n('./qbo.js');
const entities = JSON.parse(readFileSync(new URL('./fixtures/qbo-entities.json', import.meta.url), 'utf8'));
const reports = JSON.parse(readFileSync(new URL('./fixtures/qbo-reports.json', import.meta.url), 'utf8'));

function pages() {
  return [
    { QueryResponse: { Invoice: entities.invoices, startPosition: 1, maxResults: 1000 } },
    { QueryResponse: { Payment: entities.payments, startPosition: 1, maxResults: 1000 } },
    { QueryResponse: { Customer: entities.customers, startPosition: 1, maxResults: 1000 } },
  ];
}

describe('qbo queries', () => {
  const input = {
    entity: 'Invoice',
    where: "Balance > '0'",
    startDate: '2026-08-01',
    endDate: '2026-08-31',
  };

  it('pages invoices with the where clause and date range', () => {
    const query = qbo.buildEntityQuery('Invoice', input, 1);
    assert.match(query, /SELECT \* FROM Invoice WHERE/);
    assert.match(query, /Balance > '0'/);
    assert.match(query, /TxnDate >= '2026-08-01'/);
    assert.match(query, /STARTPOSITION 1 MAXRESULTS 1000/);
  });

  it('keeps the invoice where clause off the customer lookup', () => {
    const query = qbo.buildEntityQuery('Customer', input, 1);
    assert.match(query, /FROM Customer WHERE Active IN \(true, false\)/);
    assert.doesNotMatch(query, /TxnDate/);
    assert.doesNotMatch(query, /Balance/);
  });

  it('advances STARTPOSITION until a short page', () => {
    const first = qbo.buildEntityQuery('Invoice', input, 1);
    const body = { QueryResponse: { Invoice: [{ Id: '1' }, { Id: '2' }], startPosition: 1 } };
    assert.equal(qbo.pageExhausted(body, 'Invoice'), true);
    const full = { QueryResponse: { Invoice: Array.from({ length: 1000 }, (_, i) => ({ Id: String(i) })), startPosition: 1 } };
    assert.equal(qbo.pageExhausted(full, 'Invoice'), false);
    assert.match(qbo.nextPageQuery(first, full, 'Invoice'), /STARTPOSITION 1001/);
  });
});

describe('qbo canonical records', () => {
  const asOf = '2026-09-01';

  it('maps invoices to projects and derives status and paid_date', () => {
    const records = qbo.mapQboRun({ mode: 'entity', entity: 'Invoice', asOf }, pages());
    const byId = Object.fromEntries(records.map((row) => [row.source_id, row]));

    assert.equal(byId['1001'].customer, 'Harbor Food Bank');
    assert.equal(byId['1001'].project, 'Website');
    assert.equal(byId['1001'].project_id, '11');
    assert.equal(byId['1001'].status, 'overdue');
    assert.equal(byId['1001'].paid_date, null);

    assert.equal(byId['1002'].project_id, '11');
    assert.equal(byId['1002'].customer, 'Harbor Food Bank');
    assert.equal(byId['1002'].status, 'open');

    assert.equal(byId['1003'].status, 'paid');
    assert.equal(byId['1003'].paid_date, '2026-08-20');

    assert.equal(byId['1004'].project_id, null);
    assert.equal(byId['1004'].project, null);
    assert.equal(byId['1004'].customer, 'Old job');
    assert.equal(byId['1004'].paid_date, null);

    for (const row of records) {
      assert.equal(row.status, deriveInvoiceStatus(row, asOf));
    }
  });

  it('sets payment.project_id from the customer when it is a project, else from one shared invoice', () => {
    const records = qbo.mapQboRun({ mode: 'entity', entity: 'Payment', asOf }, pages());
    const byId = Object.fromEntries(records.map((row) => [row.source_id, row]));
    assert.equal(byId['500'].customer, 'Harbor Food Bank');
    assert.equal(byId['500'].project_id, '11');
    assert.deepEqual(byId['500'].linked_invoice_ids, ['1003']);
    assert.equal(byId['502'].project_id, '11');
    assert.equal(byId['502'].customer, 'Harbor Food Bank');
  });

  it('leaves payment.project_id empty when linked invoices disagree', () => {
    const payments = [{
      Id: '700',
      TxnDate: '2026-08-01',
      TotalAmt: 10,
      CustomerRef: { value: '10', name: 'Harbor Food Bank' },
      Line: [{
        LinkedTxn: [
          { TxnId: '1001', TxnType: 'Invoice' },
          { TxnId: '1004', TxnType: 'Invoice' },
        ],
      }],
    }];
    const mapped = qbo.mapPayments(payments, entities.customers, [
      { source_id: '1001', project_id: '11' },
      { source_id: '1004', project_id: null },
    ]);
    assert.equal(mapped[0].project_id, null);
  });

  it('returns canonical projects and can append them to an invoice run', () => {
    const only = qbo.mapQboRun({ mode: 'entity', entity: 'Project' }, pages());
    assert.equal(only.length, 1);
    assert.deepEqual(only[0], {
      source_system: 'qbo',
      source_id: '11',
      customer: 'Harbor Food Bank',
      project_name: 'Website',
      active: true,
    });
    const withInvoices = qbo.mapQboRun(
      { mode: 'entity', entity: 'Invoice', asOf, includeProjects: true },
      pages(),
    );
    assert.equal(withInvoices.at(-1).project_name, 'Website');
  });

  it('builds a cash snapshot from the balance sheet and profit and loss', () => {
    const snapshot = qbo.toCashSnapshot({
      asOf: '2026-08-31',
      balanceSheet: reports.balanceSheet,
      profitAndLoss: reports.profitAndLoss,
    });
    assert.deepEqual(snapshot, {
      as_of: '2026-08-31',
      ending_cash: 15000.5,
      payroll_out: 10000,
      other_out: 1500,
    });
    const extract = qbo.mapQboRun(
      { mode: 'report', reportName: 'BalanceSheet', asOf: '2026-08-31' },
      [reports.balanceSheet],
    );
    assert.equal(extract[0].ending_cash, 15000.5);
  });
});
