function shouldRetryHttpStatus(status) {
  return status === 429 || (status >= 500 && status <= 599);
}

/**
 * Exponential backoff in milliseconds: 1s, 2s, 4s, … capped at 32s.
 * A Retry-After value, in seconds, wins and is capped at 60s.
 *
 * @param {number} attempt Zero-based retry index.
 * @param {number | string | null} [retryAfterSeconds]
 */
function retryDelayMs(attempt, retryAfterSeconds) {
  if (retryAfterSeconds != null && retryAfterSeconds !== '') {
    const parsed = Number(retryAfterSeconds);
    if (Number.isFinite(parsed) && parsed >= 0) return Math.min(Math.round(parsed * 1000), 60000);
  }
  if (!Number.isInteger(attempt) || attempt < 0) {
    throw new Error(`attempt must be a non-negative integer, got ${attempt}`);
  }
  return Math.min(1000 * (2 ** attempt), 32000);
}

/**
 * @param {string} [env] Script Property QBO_ENV. Blank means production.
 */
function qboApiHost(env) {
  const name = String(env == null || env === '' ? 'production' : env).trim().toLowerCase();
  if (name === 'production' || name === 'prod') return 'quickbooks.api.intuit.com';
  if (name === 'sandbox') return 'sandbox-quickbooks.api.intuit.com';
  throw new Error(`QBO_ENV must be production or sandbox, got ${env}`);
}

function qboNotConnectedMessage() {
  return 'QuickBooks is not connected. Open the hub spreadsheet and choose QBO Sync → Connect QuickBooks.';
}

function qboMissingRealmMessage() {
  return 'QuickBooks realm id is missing. Use QBO Sync → Connect QuickBooks so the callback can store realmId.';
}

/**
 * @param {number} status
 * @param {string} bodyText
 */
function qboErrorMessage(status, bodyText) {
  let detail = bodyText == null ? '' : String(bodyText).trim();
  try {
    const parsed = JSON.parse(detail);
    const fault = parsed && parsed.Fault && parsed.Fault.Error && parsed.Fault.Error[0];
    if (fault) detail = [fault.Message, fault.Detail].filter(Boolean).join(': ');
  } catch (err) {
    // Response body is not JSON.
  }
  if (status === 401 || status === 403) {
    const suffix = detail ? ` ${detail}` : '';
    return `QuickBooks rejected the connection (${status}). ${qboNotConnectedMessage()}${suffix}`;
  }
  return `QuickBooks request failed (${status}).${detail ? ` ${detail}` : ''}`;
}

if (typeof module !== 'undefined') {
  module.exports = {
    shouldRetryHttpStatus,
    retryDelayMs,
    qboApiHost,
    qboNotConnectedMessage,
    qboMissingRealmMessage,
    qboErrorMessage,
  };
}
