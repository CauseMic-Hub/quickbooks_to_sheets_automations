/**
 * Match QuickBooks invoices to forecast cells and build exception rows.
 * No network and no Apps Script globals.
 */

const FUZZY_FLOOR = 0.85;
const FUZZY_GAP = 0.15;

function normalizeMatchName(value) {
  return String(value == null ? '' : value)
    .trim()
    .toLowerCase()
    .replace(/[.,'"]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenOverlap(left, right) {
  if (left === right) return left ? 1 : 0;
  if (!left || !right) return 0;
  const a = new Set(left.split(' '));
  const b = new Set(right.split(' '));
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  const union = a.size + b.size - shared;
  return union ? shared / union : 0;
}

function monthOf(iso) {
  const text = String(iso || '');
  return /^\d{4}-\d{2}/.test(text) ? text.slice(0, 7) : '';
}

function forecastIdentities(cells) {
  const grouped = new Map();
  for (const cell of cells || []) {
    if (cell.manual === true) continue;
    const id = cell.qb_project_id || '';
    const key = `${cell.client}\u001f${cell.project}\u001f${id}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        client: cell.client,
        project: cell.project,
        qb_project_id: id,
        clientKey: normalizeMatchName(cell.client),
        projectKey: normalizeMatchName(cell.project),
        months: new Map(),
      });
    }
    grouped.get(key).months.set(cell.month, cell.expected_amount);
  }
  return [...grouped.values()];
}

/**
 * Cash flow uses a map row only when the QuickBooks customer and both
 * forecast names are filled. Duplicate QuickBooks keys are dropped.
 *
 * @param {object[]} rows
 */
function usableClientMap(rows) {
  const seen = new Map();
  for (const row of rows || []) {
    const customer = String(row.qbo_customer || '').trim();
    const client = String(row.forecast_client || '').trim();
    const project = String(row.forecast_project || '').trim();
    if (!customer || !client || !project) continue;
    const key = `${normalizeMatchName(customer)}\u001f${normalizeMatchName(row.qbo_project)}`;
    if (!seen.has(key)) seen.set(key, []);
    seen.get(key).push({
      forecast_client: client,
      forecast_project: project,
    });
  }
  const applied = new Map();
  for (const [key, matches] of seen) {
    if (matches.length === 1) applied.set(key, matches[0]);
  }
  return applied;
}

function paymentMonths(invoice, payments) {
  const months = new Set();
  for (const payment of payments || []) {
    const links = payment.linked_invoice_ids || [];
    if (!links.map(String).includes(String(invoice.source_id))) continue;
    const month = monthOf(payment.date);
    if (month) months.add(month);
  }
  return [...months].sort();
}

function paymentIds(invoice, payments) {
  return (payments || [])
    .filter((payment) => (payment.linked_invoice_ids || []).map(String).includes(String(invoice.source_id)))
    .map((payment) => String(payment.source_id))
    .filter(Boolean);
}

/**
 * @param {object} invoice
 * @param {object[]} identities
 * @param {Map<string, { forecast_client: string, forecast_project: string }>} clientMap
 */
function matchInvoice(invoice, identities, clientMap) {
  const projectId = String(invoice.project_id || '');
  const blank = {
    match_method: '',
    confidence: 'low',
    forecast_client: '',
    forecast_project: '',
    qb_project_id: '',
  };
  if (projectId) {
    const hits = identities.filter((row) => row.qb_project_id === projectId);
    if (hits.length === 1) {
      return {
        match_method: 'project_id',
        confidence: 'high',
        forecast_client: hits[0].client,
        forecast_project: hits[0].project,
        qb_project_id: projectId,
        identity: hits[0],
      };
    }
    if (hits.length > 1) {
      return { ...blank, match_method: 'project_id', qb_project_id: projectId };
    }
  }

  const mapped = clientMap.get(
    `${normalizeMatchName(invoice.customer)}\u001f${normalizeMatchName(invoice.project)}`,
  );
  if (mapped) {
    const clientKey = normalizeMatchName(mapped.forecast_client);
    const projectKey = normalizeMatchName(mapped.forecast_project);
    const hits = identities.filter((row) => row.clientKey === clientKey && row.projectKey === projectKey);
    if (hits.length === 1) {
      return {
        match_method: 'name',
        confidence: 'high',
        forecast_client: hits[0].client,
        forecast_project: hits[0].project,
        qb_project_id: hits[0].qb_project_id,
        identity: hits[0],
      };
    }
  }

  const customerKey = normalizeMatchName(invoice.customer);
  const projectKey = normalizeMatchName(invoice.project);
  const exact = identities.filter((row) => row.clientKey === customerKey && row.projectKey === projectKey);
  if (exact.length === 1) {
    return {
      match_method: 'name',
      confidence: 'high',
      forecast_client: exact[0].client,
      forecast_project: exact[0].project,
      qb_project_id: exact[0].qb_project_id,
      identity: exact[0],
    };
  }
  if (exact.length > 1) return { ...blank, match_method: 'name' };

  const scored = identities.map((row) => {
    const clientScore = tokenOverlap(normalizeMatchName(invoice.customer), row.clientKey);
    const projectScore = tokenOverlap(normalizeMatchName(invoice.project), row.projectKey);
    return { row, clientScore, projectScore, score: Math.min(clientScore, projectScore) };
  }).sort((a, b) => b.score - a.score);
  const best = scored[0];
  const next = scored[1];
  const clear = best
    && best.clientScore >= FUZZY_FLOOR
    && best.projectScore >= FUZZY_FLOOR
    && (!next || next.score <= best.score - FUZZY_GAP);
  if (clear) {
    return {
      match_method: 'fuzzy',
      confidence: 'low',
      forecast_client: best.row.client,
      forecast_project: best.row.project,
      qb_project_id: best.row.qb_project_id,
      identity: best.row,
    };
  }
  return blank;
}

function cashMonth(invoice, payments) {
  if (invoice.status === 'paid') {
    const months = paymentMonths(invoice, payments);
    const latest = months.length ? months[months.length - 1] : monthOf(invoice.paid_date);
    return {
      month: latest,
      split: months.length > 1,
      missing: !latest,
    };
  }
  const month = monthOf(invoice.due_date);
  return { month, split: false, missing: !month };
}

function inLookback(isoDate, window) {
  const day = String(isoDate || '').slice(0, 10);
  return Boolean(day) && day >= window.start && day <= window.end;
}

function sentence(type, invoice, month, amount, forecastAmount) {
  const doc = invoice.doc_number || invoice.source_id || 'invoice';
  if (type === 'paid_this_period') return `Invoice ${doc} was paid in ${month}.`;
  if (type === 'overdue') return `Invoice ${doc} is overdue.`;
  if (type === 'missing_from_forecast') {
    return month
      ? `Invoice ${doc} has no high-confidence forecast amount for ${month}.`
      : `Invoice ${doc} has no date to place on the forecast.`;
  }
  return `Invoices total ${amount} against a forecast of ${forecastAmount} for ${month}.`;
}

function exceptionRow(type, invoice, match, month, extras) {
  const extra = extras || {};
  const sourceId = extra.source_id == null ? String(invoice.source_id || '') : extra.source_id;
  const projectId = invoice.project_id || '';
  const amountKey = projectId || `${invoice.customer || ''}|${invoice.project || ''}`;
  const rowKey = type === 'amount_mismatch'
    ? `${type}|${amountKey}|${month}`
    : `${type}|${sourceId}|${month}`;
  return {
    exception_type: type,
    match_method: match.match_method || '',
    confidence: match.confidence || 'low',
    source_system: 'qbo',
    source_id: sourceId,
    doc_number: extra.doc_number == null ? (invoice.doc_number || '') : extra.doc_number,
    customer: invoice.customer || '',
    project: invoice.project || '',
    project_id: projectId,
    forecast_client: match.forecast_client || '',
    forecast_project: match.forecast_project || '',
    qb_project_id: match.qb_project_id || '',
    month,
    invoice_amount: extra.invoice_amount == null ? invoice.total : extra.invoice_amount,
    forecast_amount: extra.forecast_amount == null ? '' : extra.forecast_amount,
    difference: extra.difference == null ? '' : extra.difference,
    payment_ids: extra.payment_ids || '',
    message: extra.message || sentence(type, invoice, month),
    row_key: rowKey,
  };
}

/**
 * @param {{ invoices: object[], payments: object[], cells: object[], clientMap: object[], window: { start: string, end: string }, tolerance: number }} input
 */
function buildForecastExceptions(input) {
  const identities = forecastIdentities(input.cells);
  const clientMap = usableClientMap(input.clientMap);
  const tolerance = input.tolerance == null ? 1 : input.tolerance;
  const exceptions = [];
  /** @type {Map<string, { match: object, month: string, invoices: object[], expected: number }>} */
  const amountGroups = new Map();

  for (const invoice of input.invoices || []) {
    const timing = cashMonth(invoice, input.payments);
    const match = matchInvoice(invoice, identities, clientMap);
    if (timing.split || timing.missing) match.confidence = 'low';
    const high = match.confidence === 'high' && match.identity;
    const expected = high && timing.month ? match.identity.months.get(timing.month) : undefined;
    const hasCell = expected != null;
    const paidHere = invoice.status === 'paid' && inLookback(invoice.paid_date, input.window);
    const ids = paymentIds(invoice, input.payments).join(',');

    if (paidHere) {
      exceptions.push(exceptionRow('paid_this_period', invoice, match, timing.month, {
        forecast_amount: hasCell ? expected : '',
        difference: hasCell ? roundMoney(invoice.total - expected) : '',
        payment_ids: ids,
      }));
    }
    if (invoice.status === 'overdue') {
      exceptions.push(exceptionRow('overdue', invoice, match, timing.month, {
        forecast_amount: hasCell ? expected : '',
        difference: hasCell ? roundMoney(invoice.total - expected) : '',
      }));
    }
    const inScope = invoice.status === 'open' || invoice.status === 'overdue' || paidHere;
    if (inScope && !hasCell) {
      exceptions.push(exceptionRow('missing_from_forecast', invoice, match, timing.month, {
        payment_ids: ids,
      }));
    }
    if (high && hasCell && timing.month) {
      const key = `${match.identity.client}\u001f${match.identity.project}\u001f${timing.month}`;
      if (!amountGroups.has(key)) {
        amountGroups.set(key, { match, month: timing.month, invoices: [], expected });
      }
      amountGroups.get(key).invoices.push(invoice);
    }
  }

  for (const group of amountGroups.values()) {
    const total = roundMoney(group.invoices.reduce((sum, invoice) => sum + Number(invoice.total || 0), 0));
    const difference = roundMoney(total - group.expected);
    if (Math.abs(difference) <= tolerance) continue;
    const first = group.invoices[0];
    const docs = group.invoices.map((invoice) => invoice.doc_number).filter(Boolean).join(', ');
    exceptions.push(exceptionRow('amount_mismatch', first, group.match, group.month, {
      source_id: '',
      doc_number: docs,
      invoice_amount: total,
      forecast_amount: group.expected,
      difference,
      message: sentence('amount_mismatch', first, group.month, total, group.expected),
    }));
  }
  return exceptions;
}

function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

/**
 * One alert per type, customer, project, and month. paid_this_period is omitted.
 *
 * @param {object[]} exceptions
 * @param {string} createdAt
 */
function cashFlowAlerts(exceptions, createdAt) {
  const groups = new Map();
  for (const row of exceptions || []) {
    if (!['overdue', 'missing_from_forecast', 'amount_mismatch'].includes(row.exception_type)) continue;
    const key = [row.exception_type, row.customer, row.project, row.month].join('\u001f');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()].map((rows) => {
    const first = rows[0];
    const docs = [...new Set(rows.flatMap((row) => String(row.doc_number || '').split(',').map((part) => part.trim()).filter(Boolean)))];
    const message = docs.length > 1
      ? `${first.message} Documents: ${docs.join(', ')}.`
      : first.message;
    return {
      created_at: createdAt,
      recipe: 'cashflow',
      severity: first.exception_type === 'missing_from_forecast' ? 'warning' : 'high',
      alert_type: first.exception_type,
      customer: first.customer,
      project: first.project,
      period: first.month,
      message,
      lead: '',
      status: 'new',
    };
  });
}

function forecastHubRows(cells) {
  return (cells || []).map((cell) => ({
    client: cell.client,
    project: cell.project,
    qb_project_id: cell.qb_project_id || '',
    contract_status: cell.contract_status || '',
    contract_type: cell.contract_type || '',
    total_contract_value: cell.total_contract_value == null ? '' : cell.total_contract_value,
    payment_terms: cell.payment_terms || '',
    notes: cell.notes || '',
    month: cell.month,
    expected_amount: cell.expected_amount,
    source_row: cell.source_row,
    row_key: `${normalizeMatchName(cell.client)}|${normalizeMatchName(cell.project)}|${cell.month}`,
  }));
}

const EXCEPTION_HEADERS = [
  'exception_type', 'match_method', 'confidence', 'source_system', 'source_id', 'doc_number',
  'customer', 'project', 'project_id', 'forecast_client', 'forecast_project', 'qb_project_id',
  'month', 'invoice_amount', 'forecast_amount', 'difference', 'payment_ids', 'message', 'row_key',
];

const FORECAST_HEADERS = [
  'client', 'project', 'qb_project_id', 'contract_status', 'contract_type', 'total_contract_value',
  'payment_terms', 'notes', 'month', 'expected_amount', 'source_row', 'row_key',
];

if (typeof module !== 'undefined') {
  module.exports = {
    normalizeMatchName,
    usableClientMap,
    matchInvoice,
    forecastIdentities,
    buildForecastExceptions,
    cashFlowAlerts,
    forecastHubRows,
    EXCEPTION_HEADERS,
    FORECAST_HEADERS,
  };
}
