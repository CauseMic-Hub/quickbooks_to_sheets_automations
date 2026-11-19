// Hour-bank draft. The retainer model in AGENTS.md uses the forecast Retainers tab and one hourly rate.
const PERIOD = /^\d{4}-\d{2}$/;

/**
 * @param {string} period
 * @param {string} customer
 * @param {string | null | undefined} project
 */
function retainerRowKey(period, customer, project) {
  return `${period}::${customer}::${project ?? ''}`;
}

/**
 * Identity column for raw_time_entries under the retainers recipe.
 *
 * @param {import('../../schemas/types.js').TimeEntry[]} entries
 */
function withTimeEntryRowKeys(entries) {
  return entries.map((entry) => ({
    ...entry,
    row_key: `${entry.source_system}::${entry.source_id}`,
  }));
}

/**
 * Billable hours against each project's hour bank.
 * Held projects keep a balance and get a null flag.
 * Billable hours with no client_map row are flagged unmapped.
 *
 * @param {object} input
 * @param {import('../../schemas/types.js').TimeEntry[]} input.entries
 * @param {import('../../schemas/types.js').ProjectTerms[]} input.terms
 * @param {string} input.period YYYY-MM
 * @returns {import('../../schemas/types.js').RetainerUsage[]}
 */
function evaluateRetainers({ entries, terms, period }) {
  if (!PERIOD.test(period)) {
    throw new Error(`period must be YYYY-MM, got ${period}`);
  }

  const used = new Map();
  for (const entry of entries) {
    if (entry.billable !== true) continue;
    if (!Number.isFinite(entry.hours)) {
      throw new Error(`hours must be a finite number for ${entry.source_id}`);
    }
    const key = retainerRowKey(period, entry.customer, entry.project);
    used.set(key, (used.get(key) ?? 0) + entry.hours);
  }

  /** @type {Map<string, import('../../schemas/types.js').RetainerUsage>} */
  const rows = new Map();

  for (const term of terms) {
    const key = retainerRowKey(period, term.customer, term.project);
    if (rows.has(key)) {
      throw new Error(`Duplicate project terms: ${term.customer} / ${term.project}`);
    }
    const hoursUsed = roundRetainerHours(used.get(key) ?? 0);
    const hoursRemaining = roundRetainerHours(term.allotment_hours - hoursUsed);
    rows.set(key, {
      row_key: key,
      period,
      customer: term.customer,
      project: term.project,
      hours_used: hoursUsed,
      hours_remaining: hoursRemaining,
      replenish_threshold: term.replenish_threshold,
      hold: term.hold,
      flag: term.hold ? null : flagFor(hoursRemaining, term.replenish_threshold),
    });
    used.delete(key);
  }

  for (const [key, hours] of used) {
    const [, customer, project] = splitRowKey(key);
    rows.set(key, {
      row_key: key,
      period,
      customer,
      project: project || null,
      hours_used: roundRetainerHours(hours),
      hours_remaining: null,
      replenish_threshold: null,
      hold: false,
      flag: 'unmapped',
    });
  }

  return [...rows.values()].sort((a, b) => a.row_key.localeCompare(b.row_key));
}

/**
 * Exceptions tab: threshold breaches, negative balances, and unmapped projects.
 * Held projects are absent because their flag is null.
 *
 * @param {import('../../schemas/types.js').RetainerUsage[]} rows
 */
function retainerExceptions(rows) {
  return rows.filter((row) => row.flag != null);
}

/**
 * @param {number} remaining
 * @param {number} threshold
 * @returns {'below_threshold' | 'negative_balance' | null}
 */
function flagFor(remaining, threshold) {
  if (remaining < 0) return 'negative_balance';
  if (remaining < threshold) return 'below_threshold';
  return null;
}

function roundRetainerHours(value) {
  return Math.round(value * 100) / 100;
}

function splitRowKey(key) {
  const [period, customer, project] = key.split('::');
  return [period, customer, project];
}

if (typeof module !== 'undefined') {
  module.exports = {
    retainerRowKey,
    withTimeEntryRowKeys,
    evaluateRetainers,
    retainerExceptions,
  };
}
