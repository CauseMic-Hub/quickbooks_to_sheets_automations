/**
 * Dev-only helpers. Not on the main QBO Sync menu.
 * Sample spreadsheets stay private. This writes snapshots into Drive
 * with the script owner's credentials.
 */

function devInspectInvoiceProject() {
  var ui = SpreadsheetApp.getUi();
  var invoicePrompt = ui.prompt(
    'Inspect invoice project',
    'Invoice id',
    ui.ButtonSet.OK_CANCEL,
  );
  if (invoicePrompt.getSelectedButton() !== ui.Button.OK) return;
  var invoiceId = String(invoicePrompt.getResponseText() || '').trim();
  if (!invoiceId) throw new Error('Invoice id is required');
  var paymentPrompt = ui.prompt(
    'Inspect invoice project',
    'Payment id. Leave blank to inspect the invoice only.',
    ui.ButtonSet.OK_CANCEL,
  );
  if (paymentPrompt.getSelectedButton() !== ui.Button.OK) return;
  var paymentId = String(paymentPrompt.getResponseText() || '').trim();
  var invoiceBody = _qboGet('/invoice/' + encodeURIComponent(invoiceId), { minorversion: QBO_MINOR_VERSION });
  var invoice = invoiceBody && invoiceBody.Invoice;
  if (!invoice) throw new Error('QuickBooks did not return invoice ' + invoiceId);
  var payment = null;
  if (paymentId) {
    var paymentBody = _qboGet('/payment/' + encodeURIComponent(paymentId), { minorversion: QBO_MINOR_VERSION });
    payment = paymentBody && paymentBody.Payment;
    if (!payment) throw new Error('QuickBooks did not return payment ' + paymentId);
  }
  var customers = _customersForInvoiceProject(invoice, payment);
  ui.alert(
    'Invoice project',
    describeInvoiceProjectLink(invoice, payment, customers),
    ui.ButtonSet.OK,
  );
}

function _customersForInvoiceProject(invoice, payment) {
  var ids = [];
  function addRef(ref) {
    if (ref && ref.value != null && String(ref.value) !== '') ids.push(String(ref.value));
  }
  addRef(invoice && invoice.CustomerRef);
  addRef(invoice && invoice.ProjectRef);
  addRef(payment && payment.CustomerRef);
  var seen = {};
  var customers = [];
  ids.forEach(function (id) {
    if (seen[id]) return;
    seen[id] = true;
    var customer = _qboCustomerOrNull(id);
    if (!customer) return;
    customers.push(customer);
    var parent = customer.ParentRef && customer.ParentRef.value != null
      ? String(customer.ParentRef.value)
      : '';
    if (!parent || seen[parent]) return;
    seen[parent] = true;
    var parentCustomer = _qboCustomerOrNull(parent);
    if (parentCustomer) customers.push(parentCustomer);
  });
  return customers;
}

function _qboCustomerOrNull(id) {
  try {
    var body = _qboGet('/customer/' + encodeURIComponent(id), { minorversion: QBO_MINOR_VERSION });
    return body && body.Customer ? body.Customer : null;
  } catch (err) {
    var message = err && err.message ? err.message : String(err);
    if (/QuickBooks request failed \(400\)/.test(message)) return null;
    throw err;
  }
}

function devExportSnapshots() {
  var folder = _qboAutomationFolder();
  var exports = [
    { property: 'SAMPLE_LEGACY_FORECAST_ID', fileName: 'legacy.json' },
    { property: 'SAMPLE_V2_FORECAST_ID', fileName: 'v2.json' },
  ];
  var lines = [];
  exports.forEach(function (item) {
    var spreadsheetId = _spreadsheetProperty(item.property);
    var tabs = [CONFIG.forecastTabs.cashFlow, CONFIG.forecastTabs.retainers];
    var snapshot;
    try {
      snapshot = readSnapshot(spreadsheetId, tabs);
    } catch (err) {
      var message = err && err.message ? err.message : String(err);
      throw new Error(item.property + ' (' + spreadsheetId + ') could not be exported. ' + message);
    }
    var payload = {
      pulled_at: new Date().toISOString(),
      spreadsheetId: snapshot.spreadsheetId,
      sheets: snapshot.sheets,
    };
    _replaceDriveFile(folder, item.fileName, JSON.stringify(payload));
    lines.push(item.fileName + ' (' + tabs.length + ' tabs, ' + payload.pulled_at + ')');
  });
  SpreadsheetApp.getUi().alert(
    'Sample snapshots',
    'Wrote these files to the QBO Automation Drive folder:\n\n' + lines.join('\n'),
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

function _qboAutomationFolder() {
  var folders = DriveApp.getFoldersByName('QBO Automation');
  if (!folders.hasNext()) {
    throw new Error('Drive folder "QBO Automation" was not found');
  }
  var folder = folders.next();
  if (folders.hasNext()) {
    throw new Error('More than one Drive folder is named "QBO Automation"');
  }
  return folder;
}

function _replaceDriveFile(folder, name, contents) {
  var existing = folder.getFilesByName(name);
  while (existing.hasNext()) existing.next().setTrashed(true);
  folder.createFile(name, contents, MimeType.PLAIN_TEXT);
}
