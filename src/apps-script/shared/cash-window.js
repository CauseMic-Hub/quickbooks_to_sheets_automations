/**
 * Closed-month window and the forecast_status rows the v2 workbook imports.
 */

function previousCalendarMonth(todayIso) {
  const match = String(todayIso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) throw new Error('today must be YYYY-MM-DD');
  const cursor = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  cursor.setUTCMonth(cursor.getUTCMonth() - 1);
  const year = cursor.getUTCFullYear();
  const month = cursor.getUTCMonth() + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, '0');
  const end = `${year}-${mm}-${String(last).padStart(2, '0')}`;
  return { start: `${year}-${mm}-01`, end, asOf: end };
}

function monthOf(iso) {
  const text = String(iso || '');
  return /^\d{4}-\d{2}/.test(text) ? text.slice(0, 7) : '';
}

function forecastStatusOf(invoice) {
  if (invoice.status === 'paid') return 'paid';
  if (invoice.status === 'overdue') return 'overdue';
  if (invoice.status === 'open') return 'invoiced';
  return '';
}

function activityMonth(invoice) {
  if (invoice.status === 'paid') return monthOf(invoice.paid_date);
  return monthOf(invoice.due_date);
}

/**
 * One row per project, month, and status. Month is the first of that month
 * so the sheet stores a date. synced_at is added by the writer, outside A:F.
 *
 * @param {object[]} invoices
 */
/**
 * Invoice ids on payments that are not already in the lookback invoice list.
 * Used to color forecast_status back to the v2 carry start without widening
 * the one-month payment extract.
 *
 * @param {object[]} invoices
 * @param {object[]} payments
 */
function missingLinkedInvoiceIds(invoices, payments) {
  const seen = new Set();
  for (const invoice of invoices || []) {
    if (invoice && invoice.source_id != null) seen.add(String(invoice.source_id));
  }
  const extra = [];
  for (const payment of payments || []) {
    for (const id of (payment && payment.linked_invoice_ids) || []) {
      const key = String(id);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      extra.push(key);
    }
  }
  return extra;
}

function forecastStatusRows(invoices) {
  const groups = new Map();
  for (const invoice of invoices || []) {
    const status = forecastStatusOf(invoice);
    const month = activityMonth(invoice);
    if (!status || !month) continue;
    const projectId = String(invoice.project_id || '');
    const key = `${projectId}\u001f${month}\u001f${status}`;
    if (!groups.has(key)) {
      groups.set(key, {
        qb_project_id: projectId,
        month: `${month}-01`,
        status,
        amount: 0,
        docs: [],
        notes: [],
      });
    }
    const group = groups.get(key);
    group.amount = Math.round((group.amount + Number(invoice.total || 0) + Number.EPSILON) * 100) / 100;
    if (invoice.doc_number) group.docs.push(String(invoice.doc_number));
  }
  return [...groups.values()]
    .sort((a, b) => a.month.localeCompare(b.month) || a.qb_project_id.localeCompare(b.qb_project_id) || a.status.localeCompare(b.status))
    .map((group) => ({
      qb_project_id: group.qb_project_id,
      month: group.month,
      status: group.status,
      amount: group.amount,
      doc_number: group.docs.join(', '),
      note: group.docs.length > 1 ? `${group.docs.length} invoices` : '',
    }));
}

function invoiceHubRows(invoices) {
  return (invoices || []).map((invoice) => ({
    source_system: invoice.source_system || 'qbo',
    source_id: invoice.source_id,
    doc_number: invoice.doc_number || '',
    customer: invoice.customer || '',
    project: invoice.project || '',
    project_id: invoice.project_id || '',
    txn_date: invoice.txn_date || '',
    due_date: invoice.due_date || '',
    total: invoice.total,
    balance: invoice.balance,
    status: invoice.status,
    paid_date: invoice.paid_date || '',
    paid_month: monthOf(invoice.paid_date),
    due_month: monthOf(invoice.due_date),
    row_key: String(invoice.source_id),
  }));
}

function paymentHubRows(payments) {
  return (payments || []).map((payment) => ({
    source_system: payment.source_system || 'qbo',
    source_id: payment.source_id,
    customer: payment.customer || '',
    project_id: payment.project_id || '',
    date: payment.date || '',
    amount: payment.amount,
    linked_invoice_ids: (payment.linked_invoice_ids || []).join(','),
    row_key: String(payment.source_id),
  }));
}

function cashHubRow(snapshot) {
  return {
    as_of: snapshot.as_of,
    ending_cash: snapshot.ending_cash,
    payroll_out: snapshot.payroll_out,
    other_out: snapshot.other_out,
    row_key: snapshot.as_of,
  };
}

const INVOICE_HEADERS = [
  'source_system', 'source_id', 'doc_number', 'customer', 'project', 'project_id',
  'txn_date', 'due_date', 'total', 'balance', 'status', 'paid_date', 'paid_month',
  'due_month', 'row_key',
];

const PAYMENT_HEADERS = [
  'source_system', 'source_id', 'customer', 'project_id', 'date', 'amount',
  'linked_invoice_ids', 'row_key',
];

const CASH_HEADERS = ['as_of', 'ending_cash', 'payroll_out', 'other_out', 'row_key'];

const FORECAST_STATUS_HEADERS = ['qb_project_id', 'month', 'status', 'amount', 'doc_number', 'note'];

if (typeof module !== 'undefined') {
  module.exports = {
    previousCalendarMonth,
    missingLinkedInvoiceIds,
    forecastStatusRows,
    invoiceHubRows,
    paymentHubRows,
    cashHubRow,
    INVOICE_HEADERS,
    PAYMENT_HEADERS,
    CASH_HEADERS,
    FORECAST_STATUS_HEADERS,
  };
}
