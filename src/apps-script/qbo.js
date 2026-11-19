/**
 * QuickBooks Online adapter. OAuth tokens live in Script Properties so a
 * time-driven trigger can refresh them no matter which account created it.
 * Canonical records come from shared/qbo-transform.js.
 *
 * minorversion is pinned at 75. See docs/platform.md.
 */
var QBO_MINOR_VERSION = '75';
var QBO_OAUTH_SERVICE = 'qbo';
var QBO_MAX_ATTEMPTS = 4;

function getQboService() {
  var clientId = getQboClientId();
  var clientSecret = getQboClientSecret();
  return OAuth2.createService(QBO_OAUTH_SERVICE)
    .setAuthorizationBaseUrl('https://appcenter.intuit.com/connect/oauth2')
    .setTokenUrl('https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer')
    .setClientId(clientId)
    .setClientSecret(clientSecret)
    .setCallbackFunction('authCallback')
    .setPropertyStore(PropertiesService.getScriptProperties())
    .setCache(CacheService.getScriptCache())
    .setLock(LockService.getScriptLock())
    .setScope('com.intuit.quickbooks.accounting')
    .setParam('response_type', 'code')
    .setTokenHeaders({
      Authorization: _qboBasicAuthorization(clientId, clientSecret),
      Accept: 'application/json',
    })
    .setTokenPayloadHandler(_qboTokenPayload);
}

function _qboBasicAuthorization(clientId, clientSecret) {
  var encoded = Utilities.base64Encode(clientId + ':' + clientSecret, Utilities.Charset.UTF_8);
  return 'Basic ' + String(encoded).replace(/\s+/g, '');
}

function _qboTokenPayload(payload) {
  var next = {};
  Object.keys(payload).forEach(function (key) {
    if (key === 'client_id' || key === 'client_secret') return;
    next[key] = payload[key];
  });
  return next;
}

function showConnectSidebar() {
  var html;
  try {
    var service = getQboService();
    if (service.hasAccess()) {
      var realm = _optionalScriptProperty('QBO_REALM_ID') || '(not stored)';
      html = '<p>QuickBooks is connected.</p>'
        + '<p>Realm id: ' + _escapeHtml(realm) + '</p>'
        + '<p><button id="disconnect">Disconnect</button></p>'
        + '<script>'
        + 'document.getElementById("disconnect").addEventListener("click", function () {'
        + 'google.script.run.withSuccessHandler(function () {'
        + 'document.body.innerHTML = "<p>Disconnected. Choose Connect QuickBooks to authorize again.</p>";'
        + '}).disconnectQbo();'
        + '});'
        + '</script>';
    } else {
      var url = service.getAuthorizationUrl();
      html = '<p><a href="' + _escapeHtml(url) + '" target="_blank" rel="noopener">Authorize QuickBooks</a></p>'
        + '<p>After you approve, close this sidebar and choose Connect QuickBooks again to confirm.</p>';
    }
  } catch (err) {
    html = '<p>' + _escapeHtml(err && err.message ? err.message : err) + '</p>';
  }
  SpreadsheetApp.getUi().showSidebar(
    HtmlService.createHtmlOutput(html).setTitle('Connect QuickBooks')
  );
}

function authCallback(request) {
  var authorized = getQboService().handleCallback(request);
  if (!authorized) {
    return HtmlService.createHtmlOutput(
      'QuickBooks authorization failed. Close this tab and choose Connect QuickBooks again.'
    );
  }
  var parameter = request && request.parameter;
  var realmId = parameter && (parameter.realmId || parameter.realm_id);
  if (realmId) {
    PropertiesService.getScriptProperties().setProperty('QBO_REALM_ID', String(realmId).trim());
  }
  return HtmlService.createHtmlOutput(
    'QuickBooks connected. You can close this tab and return to the spreadsheet.'
  );
}

function disconnectQbo() {
  getQboService().reset();
  PropertiesService.getScriptProperties().deleteProperty('QBO_REALM_ID');
}

function isQboConnected() {
  return getQboService().hasAccess() && _optionalScriptProperty('QBO_REALM_ID') !== '';
}

/**
 * Page a query until a short page, then return canonical records.
 * Invoice and Payment runs also load customers (and the other transaction)
 * so project ids and paid dates can be filled.
 *
 * @param {'Invoice'|'Payment'|'Customer'|'Project'} entity
 * @param {string} where QBO WHERE clause without the word WHERE
 * @param {{ startDate?: string, endDate?: string, asOf?: string }} [options]
 */
function qboQuery(entity, where, options) {
  options = options || {};
  var rows = _qboCollect(entity, where || '', options);
  return _qboCanonical(entity, rows, options);
}

function qboReport(name, params) {
  if (!name) throw new Error('Report name is required');
  var source = params || {};
  var query = {};
  Object.keys(source).forEach(function (key) {
    if (key === 'minorversion' || key === 'as_of') return;
    if (source[key] == null || source[key] === '') return;
    query[key] = source[key];
  });
  query.minorversion = QBO_MINOR_VERSION;
  var body = _qboGet('/reports/' + encodeURIComponent(name), query);
  return mapReport(name, body, source.as_of || source.end_date || '');
}

function qboCustomerRecords() {
  return _qboCollect('Customer', '', {});
}

/**
 * One page of payments in a TxnDate window, with cash attributed per line.
 * startPosition is the QBO STARTPOSITION for the next page (1 on the first call).
 * Pass the customer records from qboCustomerRecords so a resumed run does not
 * download every customer on every page.
 *
 * @param {string} startDate
 * @param {string} endDate
 * @param {string} asOf
 * @param {object[]} customers
 * @param {number} startPosition
 */
function qboPaymentLinePage(startDate, endDate, asOf, customers, startPosition) {
  if (!startDate || !endDate) throw new Error('startDate and endDate are required');
  var people = customers && customers.length ? customers : qboCustomerRecords();
  var page = _qboCollectPage('Payment', '', {
    startDate: startDate,
    endDate: endDate,
  }, startPosition || 1);
  var ids = paymentInvoiceIds(page.rows);
  var rawInvoices = ids.length ? _qboInvoicesByIds(ids) : [];
  var invoices = mapInvoices(rawInvoices, page.rows, people, asOf || endDate);
  return {
    lines: mapPaymentLines(page.rows, people, invoices),
    nextStart: page.nextStart,
    done: page.done,
  };
}

function _qboInvoicesByIds(ids) {
  var found = [];
  for (var index = 0; index < ids.length; index += 25) {
    var where = invoiceIdWhere(ids.slice(index, index + 25));
    if (!where) continue;
    found = found.concat(_qboCollect('Invoice', where, {}));
  }
  return found;
}

/**
 * Projects are customers with IsProject true. IsProject is not a queryable
 * field, so this reads every customer and filters here.
 * includeInactive defaults to false.
 *
 * @param {{ includeInactive?: boolean }} [options]
 */
function qboProjects(options) {
  options = options || {};
  var projects = mapProjects(_qboCollect('Customer', '', {}));
  if (options.includeInactive) return projects;
  return projects.filter(function (project) { return project.active; });
}

function healthQbo() {
  if (!isQboConnected()) throw new Error(qboNotConnectedMessage());
  var realm = getQboRealmId();
  var body = _qboGet('/companyinfo/' + encodeURIComponent(realm), { minorversion: QBO_MINOR_VERSION });
  var name = body && body.CompanyInfo && body.CompanyInfo.CompanyName;
  if (!name) throw new Error('QuickBooks CompanyInfo did not include a company name.');
  return String(name);
}

function _qboCollectPage(entity, where, options, startPosition) {
  var allowed = { Invoice: true, Payment: true, Customer: true, Project: true };
  if (!allowed[entity]) throw new Error('Unsupported QuickBooks entity ' + entity);
  var qboEntity = entity === 'Project' ? 'Customer' : entity;
  var input = {
    entity: entity,
    where: where || '',
    startDate: options.startDate || '',
    endDate: options.endDate || '',
  };
  var start = startPosition || 1;
  var query = buildEntityQuery(entity, input, start);
  var body = _qboGet('/query', { query: query, minorversion: QBO_MINOR_VERSION });
  var response = (body && body.QueryResponse) || {};
  var batch = asArray(response[qboEntity]);
  var done = pageExhausted(body, qboEntity);
  var next = (Number(response.startPosition) || start) + batch.length;
  return { rows: batch, nextStart: next, done: done };
}

function _qboCollect(entity, where, options) {
  var allowed = { Invoice: true, Payment: true, Customer: true, Project: true };
  if (!allowed[entity]) throw new Error('Unsupported QuickBooks entity ' + entity);
  var qboEntity = entity === 'Project' ? 'Customer' : entity;
  var input = {
    entity: entity,
    where: where || '',
    startDate: options.startDate || '',
    endDate: options.endDate || '',
  };
  var rows = [];
  var start = 1;
  for (var page = 0; page < 200; page += 1) {
    var query = buildEntityQuery(entity, input, start);
    var body = _qboGet('/query', { query: query, minorversion: QBO_MINOR_VERSION });
    var response = (body && body.QueryResponse) || {};
    var batch = asArray(response[qboEntity]);
    rows = rows.concat(batch);
    if (pageExhausted(body, qboEntity)) return rows;
    var next = (Number(response.startPosition) || start) + batch.length;
    if (next <= start) throw new Error('QuickBooks query did not advance for ' + entity);
    start = next;
  }
  throw new Error('QuickBooks query for ' + entity + ' exceeded 200 pages');
}

function _qboCanonical(entity, rows, options) {
  var asOf = options.asOf || options.endDate || Utilities.formatDate(new Date(), CONFIG.timezone, 'yyyy-MM-dd');
  if (entity === 'Customer' || entity === 'Project') return mapProjects(rows);
  if (entity === 'Invoice') {
    var payments = _qboCollect('Payment', '', {});
    var customers = _qboCollect('Customer', '', {});
    return mapInvoices(rows, payments, customers, asOf);
  }
  if (entity === 'Payment') {
    var payCustomers = _qboCollect('Customer', '', {});
    var invoices = mapInvoices(_qboCollect('Invoice', '', {}), rows, payCustomers, asOf);
    return mapPayments(rows, payCustomers, invoices);
  }
  throw new Error('Unsupported QuickBooks entity ' + entity);
}

function _qboGet(path, params) {
  var service = getQboService();
  if (!service.hasAccess()) throw new Error(qboNotConnectedMessage());
  var realm = _optionalScriptProperty('QBO_REALM_ID');
  if (!realm) throw new Error(qboMissingRealmMessage());
  var url = 'https://' + qboApiHost(getQboEnv()) + '/v3/company/' + encodeURIComponent(realm) + path + _qboQueryString(params);
  var attempt = 0;
  while (true) {
    var response = UrlFetchApp.fetch(url, {
      method: 'get',
      muteHttpExceptions: true,
      headers: {
        Authorization: 'Bearer ' + service.getAccessToken(),
        Accept: 'application/json',
      },
    });
    var status = response.getResponseCode();
    var text = response.getContentText() || '';
    if (status >= 200 && status < 300) return text ? JSON.parse(text) : {};
    if (shouldRetryHttpStatus(status) && attempt < QBO_MAX_ATTEMPTS - 1) {
      Utilities.sleep(retryDelayMs(attempt, _retryAfterSeconds(response)));
      attempt += 1;
      continue;
    }
    throw new Error(qboErrorMessage(status, text));
  }
}

function _retryAfterSeconds(response) {
  var headers = response.getHeaders() || {};
  var value = headers['Retry-After'] || headers['retry-after'];
  if (value == null || value === '') return null;
  var parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function _qboQueryString(params) {
  var parts = [];
  Object.keys(params || {}).forEach(function (key) {
    var value = params[key];
    if (value == null || value === '') return;
    parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(value)));
  });
  return parts.length ? '?' + parts.join('&') : '';
}

function _escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
