/**
 * Finance-lead alerts are a subset of exception rows.
 * Unmapped time stays on the exceptions tab and is omitted here.
 *
 * @param {{ flag: string | null }[]} rows
 * @param {string[]} alerts
 */
function rowsMatchingAlerts(rows, alerts) {
  const wanted = new Set(alerts);
  return rows.filter((row) => row.flag != null && wanted.has(row.flag));
}

if (typeof module !== 'undefined') {
  module.exports = { rowsMatchingAlerts };
}
