/**
 * Canonical records emitted by source adapters.
 * Field lists are checked against the sibling JSON Schemas in schemas.test.js.
 */

/** @typedef {'qbo' | 'operating' | 'bonsai'} InvoiceSource */
/** @typedef {'qbt' | 'operating' | 'bonsai'} TimeSource */
/** @typedef {'qbo' | 'operating' | 'bonsai'} ProjectSource */
/** @typedef {'paid' | 'overdue' | 'open'} InvoiceStatus */

/**
 * @typedef {object} Invoice
 * @property {InvoiceSource} source_system
 * @property {string} source_id
 * @property {string} doc_number
 * @property {string} customer
 * @property {string | null} project
 * @property {string | null} project_id
 * @property {string} txn_date ISO date YYYY-MM-DD
 * @property {string | null} due_date
 * @property {number} total
 * @property {number} balance Amount still open. Zero means paid.
 * @property {InvoiceStatus} status
 * @property {string | null} paid_date
 */

/**
 * @typedef {object} Payment
 * @property {InvoiceSource} source_system
 * @property {string} source_id
 * @property {string} customer
 * @property {string | null} project_id
 * @property {string} date ISO date YYYY-MM-DD
 * @property {number} amount
 * @property {string[]} linked_invoice_ids Invoice source_ids
 */

/**
 * @typedef {object} Project
 * @property {ProjectSource} source_system
 * @property {string} source_id
 * @property {string} customer
 * @property {string} project_name
 * @property {string} [parent_customer_id]
 * @property {boolean} active
 * @property {string} [created_at] YYYY-MM-DD from the source CreateTime, when the source sent one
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
 * One expected cash-in cell from the read-only Cash Flow Forecast tab.
 * @typedef {object} ForecastCell
 * @property {string} client
 * @property {string} project
 * @property {string} contract_type
 * @property {string} month YYYY-MM
 * @property {number | null} expected_amount
 * @property {string} [background_color]
 */

/**
 * One project from the read-only forecast Retainers tab. `rate` is its only hourly rate.
 * @typedef {object} RetainerRow
 * @property {string} client
 * @property {string} project
 * @property {string} status
 * @property {number} rate
 * @property {string | null} notes
 * @property {number | null} total_contract_value
 * @property {number | null} total_paid
 * @property {number | null} earned_to_date
 * @property {number | null} unearned_paid
 */

/**
 * Hub alerts-tab row. Delivery is a later step.
 * @typedef {object} Alert
 * @property {string} created_at ISO-8601 timestamp
 * @property {string} recipe
 * @property {string} severity
 * @property {string} alert_type
 * @property {string | null} customer
 * @property {string | null} project
 * @property {string | null} period YYYY-MM
 * @property {string} message
 * @property {string | null} lead
 * @property {string} status
 */

/**
 * Earlier hour-bank input still accepted by evaluateRetainers.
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
  'project_id',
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
  'customer',
  'project_id',
  'date',
  'amount',
  'linked_invoice_ids',
];

export const projectFields = [
  'source_system',
  'source_id',
  'customer',
  'project_name',
  'active',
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

export const forecastCellFields = [
  'client',
  'project',
  'contract_type',
  'month',
  'expected_amount',
];

export const retainerRowFields = [
  'client',
  'project',
  'status',
  'rate',
  'notes',
  'total_contract_value',
  'total_paid',
  'earned_to_date',
  'unearned_paid',
];

export const alertFields = [
  'created_at',
  'recipe',
  'severity',
  'alert_type',
  'customer',
  'project',
  'period',
  'message',
  'lead',
  'status',
];

export const projectTermsFields = [
  'customer',
  'project',
  'allotment_hours',
  'replenish_threshold',
  'hold',
];
