const KEY_SEP = '\u001f';

function alertHeaders() {
  return [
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
    'alert_key',
    'synced_at',
  ];
}

function alertKey(row) {
  return [
    row.recipe ?? '',
    row.alert_type ?? '',
    row.customer ?? '',
    row.project ?? '',
    row.period ?? '',
  ].join(KEY_SEP);
}

function isSheetRow(row) {
  return Boolean(row && row.recipe && row.alert_type);
}

/**
 * Rows to upsert. A row whose stored status is anything other than `new`
 * is left untouched. Matching is recipe + alert_type + customer + project + period,
 * stored in alert_key because the sheet node matches one column.
 *
 * @param {object[]} existing
 * @param {object[]} incoming
 * @param {string} syncedAt
 */
function alertsToWrite(existing, incoming, syncedAt) {
  if (!syncedAt) throw new Error('syncedAt is required');
  const blocked = new Set();
  for (const row of existing) {
    if (!isSheetRow(row)) continue;
    const status = String(row.status ?? '').trim();
    if (status && status !== 'new') blocked.add(alertKey(row));
  }
  const seen = new Set();
  const rows = [];
  for (const row of incoming) {
    if (!isSheetRow(row)) continue;
    const key = alertKey(row);
    if (blocked.has(key) || seen.has(key)) continue;
    seen.add(key);
    rows.push({
      created_at: row.created_at,
      recipe: row.recipe,
      severity: row.severity,
      alert_type: row.alert_type,
      customer: row.customer ?? '',
      project: row.project ?? '',
      period: row.period ?? '',
      message: row.message,
      lead: row.lead ?? '',
      status: 'new',
      alert_key: key,
      synced_at: syncedAt,
    });
  }
  return rows;
}

if (typeof module !== 'undefined') {
  module.exports = { alertHeaders, alertsToWrite, alertKey };
}
