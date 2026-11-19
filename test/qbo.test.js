const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');
const { deriveInvoiceStatus } = require('../src/apps-script/shared/cash-flow.js');
const qbo = require('../src/apps-script/shared/qbo-transform.js');

const entities = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'qbo-entities.json'), 'utf8'));
const reports = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'qbo-reports.json'), 'utf8'));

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

  it('reports a ProjectRef that is not the project customer', () => {
    const customers = [
      { Id: '10', DisplayName: 'Harbor Food Bank', IsProject: false },
      {
        Id: '11',
        DisplayName: 'Website',
        IsProject: true,
        ParentRef: { value: '10', name: 'Harbor Food Bank' },
      },
    ];
    const invoice = {
      Id: '500',
      TxnDate: '2026-09-15',
      DueDate: '2026-10-15',
      TotalAmt: 100,
      Balance: 0,
      CustomerRef: { value: '11', name: 'Harbor Food Bank:Website' },
      ProjectRef: { value: '900', name: 'Website' },
    };
    const payment = {
      Id: '800',
      TxnDate: '2026-10-02',
      CustomerRef: { value: '11', name: 'Harbor Food Bank:Website' },
      Line: [{ Amount: 100, LinkedTxn: [{ TxnId: '500', TxnType: 'Invoice' }] }],
    };
    const text = qbo.describeInvoiceProjectLink(invoice, payment, customers);
    assert.match(text, /CustomerRef: 11 Harbor Food Bank:Website \(project customer, parent 10\)/);
    assert.match(text, /ProjectRef: 900 Website \(not a customer\)/);
    assert.match(text, /Filed project_id: 11/);
    assert.match(text, /Filed line invoice 500: project_id 11, parent 10/);
  });

  it('leaves an Id IN clause ungrouped so QuickBooks can parse it', () => {
    const query = qbo.buildEntityQuery('Invoice', { where: qbo.invoiceIdWhere(['2001', '2002']) }, 1);
    assert.equal(
      query,
      "SELECT * FROM Invoice WHERE Id IN ('2001','2002') STARTPOSITION 1 MAXRESULTS 1000",
    );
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

  it('attributes payment lines and skips zero invoices, credit memos, and journals', () => {
    const bundle = JSON.parse(readFileSync(
      path.join(__dirname, '../fixtures/static/payment-lines.json'),
      'utf8',
    ));
    const invoices = qbo.mapInvoices(bundle.invoices, bundle.payments, bundle.customers, '2023-07-01');
    const lines = qbo.mapPaymentLines(bundle.payments, bundle.customers, invoices);
    const byPayment = {};
    for (const line of lines) {
      if (!byPayment[line.payment_id]) byPayment[line.payment_id] = [];
      byPayment[line.payment_id].push(line);
    }
    assert.deepEqual(byPayment['800'].map((line) => [line.project_id, line.amount, line.date]), [
      ['11', 200, '2023-01-20'],
      ['12', 80, '2023-01-20'],
    ]);
    assert.equal(byPayment['801'][0].amount, 100);
    assert.equal(byPayment['801'][0].date, '2023-02-10');
    assert.equal(byPayment['802'][0].amount, 50);
    assert.equal(byPayment['802'][0].date, '2023-03-10');
    assert.equal(byPayment['801'][0].project_id, '11');
    assert.equal(byPayment['803'], undefined);
    assert.equal(byPayment['805'], undefined);
    assert.equal(byPayment['806'], undefined);
    assert.equal(byPayment['804'][0].project_id, '');
    assert.equal(byPayment['804'][0].parent_customer_id, '10');
    assert.equal(byPayment['804'][0].amount, 150);
    assert.equal(qbo.invoiceIdWhere(['2001', "20'05"]), "Id IN ('2001','20''05')");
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
      parent_customer_id: '10',
      active: true,
    });
    const withInvoices = qbo.mapQboRun(
      { mode: 'entity', entity: 'Invoice', asOf, includeProjects: true },
      pages(),
    );
    assert.equal(withInvoices.at(-1).project_name, 'Website');
  });

  it('maps MetaData.CreateTime onto optional created_at', () => {
    const projects = qbo.mapProjects([
      {
        Id: '20',
        DisplayName: 'North Clinic',
        Active: true,
        Job: false,
        IsProject: false,
      },
      {
        Id: '21',
        DisplayName: 'Annual Plan',
        Active: true,
        Job: true,
        IsProject: true,
        ParentRef: { value: '20', name: 'North Clinic' },
        FullyQualifiedName: 'North Clinic:Annual Plan',
        MetaData: { CreateTime: '2026-09-12T15:04:05-07:00' },
      },
    ]);
    assert.equal(projects.length, 1);
    assert.equal(projects[0].created_at, '2026-09-12');
    assert.equal(projects[0].customer, 'North Clinic');
    assert.equal(Object.hasOwn(qbo.mapProjects(entities.customers)[0], 'created_at'), false);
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
