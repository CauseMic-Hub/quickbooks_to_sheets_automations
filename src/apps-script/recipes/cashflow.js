/**
 * Monthly cash flow sync. Writes the hub only. The forecast workbook is read.
 */

function runCashflowSync() {
  return logRun('cashflow', function () {
    var today = Utilities.formatDate(new Date(), CONFIG.timezone, 'yyyy-MM-dd');
    var window = previousCalendarMonth(today);
    var openInvoices = qboQuery('Invoice', "Balance > '0'", { asOf: window.asOf });
    var payments = qboQuery('Payment', '', {
      startDate: window.start,
      endDate: window.end,
      asOf: window.asOf,
    });
    var seen = {};
    openInvoices.forEach(function (invoice) { seen[String(invoice.source_id)] = true; });
    var linkedIds = [];
    payments.forEach(function (payment) {
      (payment.linked_invoice_ids || []).forEach(function (id) {
        var key = String(id);
        if (!seen[key]) linkedIds.push(key);
      });
    });
    var invoices = openInvoices.concat(_invoicesByIds(_uniqueIds(linkedIds), window.asOf));
    var balance = qboReport('BalanceSheet', { end_date: window.asOf, as_of: window.asOf });
    var profit = qboReport('ProfitAndLoss', {
      start_date: window.start,
      end_date: window.end,
      as_of: window.asOf,
    });
    if (balance.ending_cash == null) {
      throw new Error('Balance Sheet did not include a cash total for ' + window.asOf);
    }
    var activeProjects = qboProjects();
    var statusFrom = V2_CARRY_FROM + '-01';
    var statusTo = V2_CARRY_FROM.slice(0, 4) + '-12-31';
    var statusInvoices = invoices;
    if (statusFrom <= statusTo) {
      var statusPayments = qboQuery('Payment', '', {
        startDate: statusFrom,
        endDate: statusTo,
        asOf: window.asOf,
      });
      statusInvoices = invoices.concat(_invoicesByIds(
        missingLinkedInvoiceIds(invoices, statusPayments),
        window.asOf,
      ));
    }

    var hubId = getHubSpreadsheetId();
    writeTab(hubId, CONFIG.hubTabs.invoices, INVOICE_HEADERS, invoiceHubRows(invoices), {
      mode: 'replace',
      keyColumns: ['row_key'],
    });
    writeTab(hubId, CONFIG.hubTabs.payments, PAYMENT_HEADERS, paymentHubRows(payments), {
      mode: 'replace',
      keyColumns: ['row_key'],
    });
    writeTab(hubId, CONFIG.hubTabs.cash, CASH_HEADERS, [cashHubRow({
      as_of: window.asOf,
      ending_cash: balance.ending_cash,
      payroll_out: profit.payroll_out,
      other_out: profit.other_out,
    })], { mode: 'upsert', keyColumns: ['row_key'] });
    writeTab(hubId, CONFIG.hubTabs.forecastStatus, FORECAST_STATUS_HEADERS, forecastStatusRows(statusInvoices), {
      mode: 'replace',
    });

    var forecast = readSnapshot(getForecastSpreadsheetId(), [CONFIG.forecastTabs.cashFlow]);
    var grid = _snapshotTabValues(forecast, CONFIG.forecastTabs.cashFlow);
    var parsed = CONFIG.forecastLayout === 'legacy' ? parseLegacyCashFlow(grid) : parseV2CashFlow(grid);
    writeTab(hubId, CONFIG.hubTabs.forecast, FORECAST_HEADERS, forecastHubRows(parsed.cells), {
      mode: 'replace',
      keyColumns: ['row_key'],
    });

    var exceptions = buildForecastExceptions({
      invoices: invoices,
      payments: payments,
      cells: parsed.cells,
      clientMap: _clientMapRows(hubId),
      window: window,
      tolerance: CONFIG.amountTolerance,
    });
    writeTab(hubId, CONFIG.hubTabs.forecastExceptions, EXCEPTION_HEADERS, exceptions, {
      mode: 'replace',
      keyColumns: ['row_key'],
    });
    var stampedAt = new Date().toISOString();
    var projectAlerts = CONFIG.forecastLayout === 'v2'
      ? projectNotInForecastAlerts(activeProjects, parsed.projects, {
        asOf: today,
        windowDays: CONFIG.newProjectWindowDays,
        createdAt: stampedAt,
      })
      : [];
    writeAlerts(cashFlowAlerts(exceptions, stampedAt).concat(projectAlerts));
    return {
      row_count: exceptions.length,
      note: (parsed.unparsed_project_id > 0
        ? 'unparsed_project_id=' + parsed.unparsed_project_id + ';'
        : '') + 'status_from=' + statusFrom + ';status_to=' + statusTo,
    };
  });
}

function _uniqueIds(ids) {
  var seen = {};
  return ids.filter(function (id) {
    if (seen[id]) return false;
    seen[id] = true;
    return true;
  });
}

function _invoicesByIds(ids, asOf) {
  var found = [];
  for (var index = 0; index < ids.length; index += 25) {
    var slice = ids.slice(index, index + 25);
    var where = 'Id IN (' + slice.map(function (id) {
      return "'" + String(id).replace(/'/g, "''") + "'";
    }).join(',') + ')';
    found = found.concat(qboQuery('Invoice', where, { asOf: asOf }));
  }
  return found;
}

function _snapshotTabValues(snapshot, title) {
  var sheets = (snapshot && snapshot.sheets) || [];
  for (var index = 0; index < sheets.length; index += 1) {
    if (sheets[index].title === title) return sheets[index].values || [];
  }
  throw new Error('Tab not found: ' + title);
}

function _clientMapRows(hubId) {
  var snapshot;
  try {
    snapshot = readSnapshot(hubId, [CONFIG.reads.clientMap]);
  } catch (err) {
    if (String((err && err.message) || err).indexOf('not found') === -1) throw err;
    return [];
  }
  return objectsFromGrid(_snapshotTabValues(snapshot, CONFIG.reads.clientMap)).rows;
}
