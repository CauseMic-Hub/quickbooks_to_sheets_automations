function sheetCell(value) {
  if (value == null) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return value;
}

/**
 * Copy each row and stamp synced_at. Arrays and objects become JSON text
 * because a sheet cell holds one value.
 *
 * @param {object[]} rows
 * @param {string} syncedAt
 */
function withSyncedAt(rows, syncedAt) {
  if (!Array.isArray(rows)) throw new Error('rows must be an array');
  if (!syncedAt) throw new Error('syncedAt is required');
  return rows.map((row) => {
    const copy = {};
    for (const [key, value] of Object.entries(row || {})) copy[key] = sheetCell(value);
    copy.synced_at = syncedAt;
    return copy;
  });
}

function n8nRun() {
  const trigger = $('When called').first().json;
  const rows = withSyncedAt(trigger.rows || [], $now.toISO());
  return rows.map((json) => ({ json }));
}

if (typeof $input !== 'undefined') {
  return n8nRun();
}
