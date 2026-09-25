const PAGE_SIZE = 1000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const PAYROLL = /payroll|wage|salary|compensation/i;

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') return [value];
  return [];
}

function dateOnly(value) {
  if (value == null || value === '') return null;
  const text = String(value).slice(0, 10);
  if (!ISO_DATE.test(text)) {
    throw new Error(`Expected a YYYY-MM-DD date, got ${value}`);
  }
  return text;
}

function money(colData) {
  if (!Array.isArray(colData) || colData.length < 2) return null;
  const raw = colData[colData.length - 1]?.value;
  if (raw == null || raw === '') return null;
  const parsed = Number(String(raw).replace(/,/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Same rule as deriveInvoiceStatus in cash-flow.js.
 * Paid when the balance is zero or less. Overdue when the due date is before asOf.
 *
 * @param {number} balance
 * @param {string | null} dueDate
 * @param {string} asOf
 */
function invoiceStatus(balance, dueDate, asOf) {
  if (!ISO_DATE.test(asOf)) {
    throw new Error(`asOf must be YYYY-MM-DD, got ${asOf}`);
  }
  if (balance <= 0) return 'paid';
  if (dueDate && dueDate < asOf) return 'overdue';
  return 'open';
}

function isProjectCustomer(customer) {
  return Boolean(customer) && (customer.IsProject === true || customer.IsProject === 'true');
}

function indexCustomers(customers) {
  const byId = new Map();
  for (const customer of customers) {
    if (customer && customer.Id != null) byId.set(String(customer.Id), customer);
  }
  return byId;
}

function parentCustomerName(projectCustomer, customersById) {
  const parentRef = projectCustomer.ParentRef;
  if (parentRef && parentRef.value != null) {
    const parent = customersById.get(String(parentRef.value));
    if (parent && parent.DisplayName) return parent.DisplayName;
    if (parentRef.name) return parentRef.name;
  }
  const qualified = String(projectCustomer.FullyQualifiedName || '');
  const split = qualified.split(':');
  if (split.length > 1 && split[0]) return split[0];
  return projectCustomer.DisplayName || 'Unknown';
}

function resolveParty(ref, customersById) {
  if (!ref || ref.value == null) {
    return { customer: 'Unknown', project: null, project_id: null };
  }
  const id = String(ref.value);
  const record = customersById.get(id);
  if (isProjectCustomer(record)) {
    return {
      customer: parentCustomerName(record, customersById),
      project: record.DisplayName || ref.name || id,
      project_id: id,
    };
  }
  return {
    customer: (record && record.DisplayName) || ref.name || 'Unknown',
    project: null,
    project_id: null,
  };
}

function linkedInvoiceIds(payment) {
  const ids = [];
  for (const line of asArray(payment && payment.Line)) {
    for (const txn of asArray(line && line.LinkedTxn)) {
      if (txn && String(txn.TxnType).toLowerCase() === 'invoice' && txn.TxnId != null) {
        ids.push(String(txn.TxnId));
      }
    }
  }
  return [...new Set(ids)];
}

function indexPaymentDates(payments) {
  const byInvoice = new Map();
  for (const payment of payments) {
    const paid = dateOnly(payment.TxnDate);
    if (!paid) continue;
    for (const invoiceId of linkedInvoiceIds(payment)) {
      if (!byInvoice.has(invoiceId)) byInvoice.set(invoiceId, []);
      byInvoice.get(invoiceId).push(paid);
    }
  }
  return byInvoice;
}

function latestPaymentDate(invoiceId, paymentsByInvoice) {
  const dates = paymentsByInvoice.get(String(invoiceId)) || [];
  if (!dates.length) return null;
  return dates.slice().sort().at(-1);
}

function mapProjects(customers) {
  const customersById = indexCustomers(customers);
  return customers.filter(isProjectCustomer).map((customer) => ({
    source_system: 'qbo',
    source_id: String(customer.Id),
    customer: parentCustomerName(customer, customersById),
    project_name: customer.DisplayName || String(customer.Id),
    active: customer.Active !== false && customer.Active !== 'false',
  }));
}

function mapInvoices(invoices, payments, customers, asOf) {
  const customersById = indexCustomers(customers);
  const paymentsByInvoice = indexPaymentDates(payments);
  return invoices.map((raw) => {
    let party = resolveParty(raw.CustomerRef, customersById);
    if (raw.ProjectRef && raw.ProjectRef.value != null) {
      const projectId = String(raw.ProjectRef.value);
      const project = customersById.get(projectId);
      party = {
        customer: project && isProjectCustomer(project)
          ? parentCustomerName(project, customersById)
          : party.customer,
        project: raw.ProjectRef.name || (project && project.DisplayName) || party.project || projectId,
        project_id: projectId,
      };
    }
    const balance = Number(raw.Balance ?? 0);
    const due = dateOnly(raw.DueDate);
    const status = invoiceStatus(balance, due, asOf);
    const sourceId = String(raw.Id);
    return {
      source_system: 'qbo',
      source_id: sourceId,
      doc_number: raw.DocNumber ? String(raw.DocNumber) : sourceId,
      customer: party.customer,
      project: party.project,
      project_id: party.project_id,
      txn_date: dateOnly(raw.TxnDate),
      due_date: due,
      total: Number(raw.TotalAmt ?? 0),
      balance,
      status,
      paid_date: status === 'paid' ? latestPaymentDate(sourceId, paymentsByInvoice) : null,
    };
  });
}

function mapPayments(payments, customers, invoices) {
  const customersById = indexCustomers(customers);
  const projectByInvoice = new Map();
  for (const invoice of invoices) {
    if (invoice && invoice.source_id) projectByInvoice.set(String(invoice.source_id), invoice.project_id ?? null);
  }
  return payments.map((raw) => {
    const party = resolveParty(raw.CustomerRef, customersById);
    const linked = linkedInvoiceIds(raw);
    let projectId = null;
    if (raw.ProjectRef && raw.ProjectRef.value != null) projectId = String(raw.ProjectRef.value);
    else if (party.project_id) projectId = party.project_id;
    else if (linked.length) {
      const fromInvoices = linked.map((id) => projectByInvoice.get(id));
      const known = fromInvoices.filter((id) => id);
      const unique = [...new Set(known)];
      if (unique.length === 1 && known.length === linked.length) projectId = unique[0];
    }
    return {
      source_system: 'qbo',
      source_id: String(raw.Id),
      customer: party.customer,
      project_id: projectId,
      date: dateOnly(raw.TxnDate),
      amount: Number(raw.TotalAmt ?? 0),
      linked_invoice_ids: linked,
    };
  });
}

function sqlString(value) {
  return String(value).replaceAll("'", "''");
}

/**
 * QBO query for one page. Customer queries ignore invoice date filters.
 * Caller `where` is applied only to the entity being requested.
 *
 * @param {'Invoice' | 'Payment' | 'Customer' | 'Project'} entity
 * @param {{ entity?: string, where?: string, startDate?: string, endDate?: string }} input
 * @param {number} startPosition
 */
function buildEntityQuery(entity, input, startPosition) {
  const qboEntity = entity === 'Project' ? 'Customer' : entity;
  const requested = input.entity || entity;
  const clauses = [];
  if (qboEntity === 'Customer') clauses.push('Active IN (true, false)');
  const applyWhere = requested === entity || (requested === 'Project' && entity === 'Customer');
  if (applyWhere && input.where) clauses.push(`(${input.where})`);
  if (qboEntity === 'Invoice' || qboEntity === 'Payment') {
    if (input.startDate) clauses.push(`TxnDate >= '${sqlString(input.startDate)}'`);
    if (input.endDate) clauses.push(`TxnDate <= '${sqlString(input.endDate)}'`);
  }
  const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
  const start = startPosition || 1;
  return `SELECT * FROM ${qboEntity}${where} STARTPOSITION ${start} MAXRESULTS ${PAGE_SIZE}`;
}

function nextPageQuery(query, body, entityName) {
  const qr = (body && body.QueryResponse) || {};
  const rows = asArray(qr[entityName]);
  const start = (Number(qr.startPosition) || 1) + rows.length;
  return query.replace(/STARTPOSITION \d+/, `STARTPOSITION ${start}`);
}

function pageExhausted(body, entityName) {
  const qr = (body && body.QueryResponse) || {};
  return asArray(qr[entityName]).length < PAGE_SIZE;
}

function planQboRequests(input) {
  const reportParams = { minorversion: '75' };
  if (input.reportParams && typeof input.reportParams === 'object') {
    Object.assign(reportParams, input.reportParams);
  }
  return {
    mode: input.mode,
    entity: input.entity,
    includeProjects: input.includeProjects === true,
    asOf: input.asOf || input.endDate || '',
    reportName: input.reportName || '',
    reportParams,
    queries: {
      invoice: buildEntityQuery('Invoice', input, 1),
      payment: buildEntityQuery('Payment', input, 1),
      customer: buildEntityQuery('Customer', input, 1),
    },
  };
}

function walkRows(rowsNode, visit) {
  const list = asArray(rowsNode && rowsNode.Row);
  for (const row of list) {
    visit(row);
    if (row && row.Rows) walkRows(row.Rows, visit);
  }
}

function findSection(report, groupName) {
  let found = null;
  walkRows(report && report.Rows, (row) => {
    if (row && row.group === groupName) found = row;
  });
  return found;
}

function collectDataRows(rowsNode, acc) {
  for (const row of asArray(rowsNode && rowsNode.Row)) {
    if (!row) continue;
    if (row.Rows) collectDataRows(row.Rows, acc);
    else if (row.ColData && !row.Summary) {
      const amount = money(row.ColData);
      if (amount != null) acc.push({ label: row.ColData[0]?.value || '', amount: Math.abs(amount) });
    }
  }
}

function extractEndingCash(report) {
  const bank = findSection(report, 'BankAccounts');
  if (bank && bank.Summary) {
    const total = money(bank.Summary.ColData);
    if (total != null) return total;
  }
  let ending = null;
  walkRows(report && report.Rows, (row) => {
    const cols = (row && row.Summary && row.Summary.ColData) || (row && row.ColData);
    const name = cols && cols[0] ? cols[0].value : '';
    if (/total bank accounts|cash and cash equivalents|^total cash$/i.test(String(name))) {
      const total = money(cols);
      if (total != null) ending = total;
    }
  });
  return ending;
}

function extractOutflows(report) {
  let section = findSection(report, 'Expenses');
  if (!section) {
    walkRows(report && report.Rows, (row) => {
      const header = row && row.Header && row.Header.ColData && row.Header.ColData[0];
      if (header && /^expenses$/i.test(String(header.value))) section = row;
    });
  }
  const data = [];
  if (section) collectDataRows(section.Rows, data);
  const payroll = data
    .filter((row) => PAYROLL.test(row.label))
    .reduce((sum, row) => sum + row.amount, 0);
  const summary = section && section.Summary ? money(section.Summary.ColData) : null;
  const total = summary == null ? data.reduce((sum, row) => sum + row.amount, 0) : Math.abs(summary);
  return {
    payroll_out: payroll,
    other_out: Math.max(0, total - payroll),
  };
}

function mapReport(reportName, report, asOf) {
  const as_of = asOf || (report && report.Header && report.Header.EndPeriod) || '';
  if (reportName === 'BalanceSheet') {
    return { report: 'BalanceSheet', as_of, ending_cash: extractEndingCash(report) };
  }
  if (reportName === 'ProfitAndLoss') {
    const flows = extractOutflows(report);
    return { report: 'ProfitAndLoss', as_of, ...flows };
  }
  throw new Error(`Unknown report ${reportName}`);
}

function toCashSnapshot({ asOf, balanceSheet, profitAndLoss }) {
  if (!ISO_DATE.test(asOf || '')) {
    throw new Error(`asOf must be YYYY-MM-DD, got ${asOf}`);
  }
  const ending = extractEndingCash(balanceSheet);
  if (ending == null) throw new Error('Balance Sheet did not include ending cash');
  const flows = extractOutflows(profitAndLoss);
  return {
    as_of: asOf,
    ending_cash: ending,
    payroll_out: flows.payroll_out,
    other_out: flows.other_out,
  };
}

function collectPages(pages) {
  const invoices = [];
  const payments = [];
  const customers = [];
  const reports = [];
  for (const page of pages) {
    if (!page || typeof page !== 'object') continue;
    if (page.QueryResponse) {
      invoices.push(...asArray(page.QueryResponse.Invoice));
      payments.push(...asArray(page.QueryResponse.Payment));
      customers.push(...asArray(page.QueryResponse.Customer));
    } else if (page.Header || page.Rows) {
      reports.push(page);
    }
  }
  return { invoices, payments, customers, reports };
}

function mapQboRun(trigger, pages) {
  const { invoices, payments, customers, reports } = collectPages(pages);
  if (trigger.mode === 'report') {
    const report = reports[0];
    if (!report) return [];
    return [mapReport(trigger.reportName, report, trigger.asOf || trigger.endDate || '')];
  }
  const projects = mapProjects(customers);
  const entity = trigger.entity;
  const asOf = trigger.asOf || trigger.endDate || '';
  let records;
  if (entity === 'Invoice') {
    records = mapInvoices(invoices, payments, customers, asOf);
  } else if (entity === 'Payment') {
    const mappedInvoices = mapInvoices(invoices, payments, customers, asOf || '1970-01-01');
    records = mapPayments(payments, customers, mappedInvoices);
  } else if (entity === 'Customer' || entity === 'Project') {
    records = projects;
  } else {
    throw new Error(`Unknown entity ${entity}`);
  }
  if (trigger.includeProjects === true && entity !== 'Customer' && entity !== 'Project') {
    records = records.concat(projects);
  }
  return records;
}

function n8nRun() {
  const trigger = $('When called').first().json;
  const incoming = $input.all().map((item) => item.json);
  const fetched = incoming.some((body) => body && (body.QueryResponse || body.Header || body.Rows));
  if (!fetched) return [{ json: planQboRequests(trigger) }];
  return mapQboRun(trigger, incoming).map((json) => ({ json }));
}

if (typeof $input !== 'undefined') {
  return n8nRun();
}
