import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { rowsMatchingAlerts } from './alerts.js';
import { cashSnapshotSheetRow, deriveInvoiceStatus, invoiceExceptions } from './cash-flow.js';

const invoices = JSON.parse(
  await readFile(new URL('./fixtures/invoices.json', import.meta.url), 'utf8'),
);

describe('deriveInvoiceStatus', () => {
  const asOf = '2026-09-01';

  it('marks a past-due open balance overdue and a balance due today as open', () => {
    assert.equal(deriveInvoiceStatus(invoices[0], asOf), 'overdue');
    assert.equal(deriveInvoiceStatus(invoices[1], asOf), 'open');
  });

  it('marks a zero balance paid even when the due date has passed', () => {
    assert.equal(deriveInvoiceStatus(invoices[2], asOf), 'paid');
  });

  it('keeps a partial payment overdue when the due date is past', () => {
    assert.equal(deriveInvoiceStatus(invoices[3], asOf), 'overdue');
  });

  it('leaves an open balance without a due date as open', () => {
    assert.equal(
      deriveInvoiceStatus({ ...invoices[0], due_date: null, balance: 10 }, asOf),
      'open',
    );
  });
});

describe('invoiceExceptions', () => {
  it('lists overdue invoices and leaves the source records unchanged', () => {
    const originalStatus = invoices[0].status;
    const exceptions = invoiceExceptions(invoices, '2026-09-01');

    assert.deepEqual(
      exceptions.map((row) => row.source_id),
      ['1001', '1004'],
    );
    assert.equal(exceptions[0].flag, 'overdue_invoice');
    assert.equal(invoices[0].status, originalStatus);
    assert.deepEqual(rowsMatchingAlerts(exceptions, ['overdue_invoice']), exceptions);
  });
});

describe('cashSnapshotSheetRow', () => {
  it('uses as_of as the hub key column source_id', () => {
    const snapshot = {
      as_of: '2026-08-31',
      ending_cash: 12000,
      payroll_out: 8000,
      other_out: 1500,
    };
    assert.equal(cashSnapshotSheetRow(snapshot).source_id, '2026-08-31');
    assert.equal(snapshot.source_id, undefined);
  });
});
