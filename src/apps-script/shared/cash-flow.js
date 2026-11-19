const CASH_FLOW_ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Paid when nothing remains open. Overdue when a due date is strictly before asOf.
 * Dates are YYYY-MM-DD strings, compared in calendar order.
 *
 * @param {import('../../schemas/types.js').Invoice} invoice
 * @param {string} asOf
 * @returns {'paid' | 'overdue' | 'open'}
 */
function deriveInvoiceStatus(invoice, asOf) {
  if (!CASH_FLOW_ISO_DATE.test(asOf)) {
    throw new Error(`asOf must be YYYY-MM-DD, got ${asOf}`);
  }
  if (invoice.balance <= 0) return 'paid';
  if (invoice.due_date && invoice.due_date < asOf) return 'overdue';
  return 'open';
}

/**
 * Overdue invoices for the exceptions tab. Does not modify the input records.
 *
 * @param {import('../../schemas/types.js').Invoice[]} invoices
 * @param {string} asOf
 * @returns {import('../../schemas/types.js').InvoiceException[]}
 */
function invoiceExceptions(invoices, asOf) {
  return invoices
    .filter((invoice) => deriveInvoiceStatus(invoice, asOf) === 'overdue')
    .map((invoice) => ({
      flag: 'overdue_invoice',
      source_system: invoice.source_system,
      source_id: invoice.source_id,
      doc_number: invoice.doc_number,
      customer: invoice.customer,
      project: invoice.project,
      due_date: invoice.due_date,
      balance: invoice.balance,
    }));
}

/**
 * Sheet row for raw_cash. The recipe key column is source_id; as_of is that id.
 *
 * @param {import('../../schemas/types.js').CashSnapshot} snapshot
 */
function cashSnapshotSheetRow(snapshot) {
  return {
    source_id: snapshot.as_of,
    as_of: snapshot.as_of,
    ending_cash: snapshot.ending_cash,
    payroll_out: snapshot.payroll_out,
    other_out: snapshot.other_out,
  };
}

if (typeof module !== 'undefined') {
  module.exports = {
    deriveInvoiceStatus,
    invoiceExceptions,
    cashSnapshotSheetRow,
  };
}
