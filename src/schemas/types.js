/**
 * Canonical records emitted by source adapters.
 * Field lists are checked against the sibling JSON Schemas in schemas.test.js.
 */

/** @typedef {'qbo' | 'operating'} InvoiceSource */
/** @typedef {'qbt' | 'operating'} TimeSource */
/** @typedef {'paid' | 'overdue' | 'open'} InvoiceStatus */

/**
 * @typedef {object} Invoice
 * @property {InvoiceSource} source_system
 * @property {string} source_id
 * @property {string} doc_number
 * @property {string} customer
 * @property {string | null} project
 * @property {string} txn_date ISO date YYYY-MM-DD
 * @property {string | null} due_date
 * @property {number} total
 * @property {number} balance Amount still open. Zero means paid.
 * @property {InvoiceStatus} status
 * @property {string | null} paid_date
 */

/**
 * Payment against one or more invoices. QBO payments are customer-level, so there is no project.
 * @typedef {object} Payment
 * @property {InvoiceSource} source_system
 * @property {string} source_id
 * @property {string} txn_date ISO date YYYY-MM-DD
 * @property {string} customer
 * @property {number} total
 * @property {number} unapplied Portion not applied to invoices
 * @property {string[]} applied_to Invoice source_ids
 */

/**
 * @typedef {object} TimeEntry
 * @property {TimeSource} source_system
 * @property {string} source_id
 * @property {string} date ISO date YYYY-MM-DD
 * @property {string} user
 * @property {string} customer
 * @property {string | null} project
 * @property {number} hours
 * @property {boolean} billable Retainer usage counts billable hours only
 */

/**
 * Ending cash from the Balance Sheet; outflows from the Profit & Loss.
 * Outflows are positive amounts.
 * @typedef {object} CashSnapshot
 * @property {string} as_of ISO date YYYY-MM-DD
 * @property {number} ending_cash
 * @property {number} payroll_out
 * @property {number} other_out
 */

/**
 * Mapped from the read-only client_map tab before retainer math.
 * @typedef {object} ProjectTerms
 * @property {string} customer
 * @property {string} project
 * @property {number} allotment_hours
 * @property {number} replenish_threshold
 * @property {boolean} hold
 */

/**
 * @typedef {object} InvoiceException
 * @property {'overdue_invoice'} flag
 * @property {InvoiceSource} source_system
 * @property {string} source_id
 * @property {string} doc_number
 * @property {string} customer
 * @property {string | null} project
 * @property {string | null} due_date
 * @property {number} balance
 */

/**
 * @typedef {'below_threshold' | 'negative_balance' | 'unmapped' | null} RetainerFlag
 */

/**
 * @typedef {object} RetainerUsage
 * @property {string} row_key period::customer::project
 * @property {string} period YYYY-MM
 * @property {string} customer
 * @property {string | null} project
 * @property {number} hours_used Billable hours only
 * @property {number | null} hours_remaining Null when the project is not on client_map
 * @property {number | null} replenish_threshold
 * @property {boolean} hold
 * @property {RetainerFlag} flag
 */

export const invoiceFields = [
  'source_system',
  'source_id',
  'doc_number',
  'customer',
  'project',
  'txn_date',
  'due_date',
  'total',
  'balance',
  'status',
  'paid_date',
];

export const paymentFields = [
  'source_system',
  'source_id',
  'txn_date',
  'customer',
  'total',
  'unapplied',
  'applied_to',
];

export const timeEntryFields = [
  'source_system',
  'source_id',
  'date',
  'user',
  'customer',
  'project',
  'hours',
  'billable',
];

export const cashSnapshotFields = ['as_of', 'ending_cash', 'payroll_out', 'other_out'];

export const projectTermsFields = [
  'customer',
  'project',
  'allotment_hours',
  'replenish_threshold',
  'hold',
];
