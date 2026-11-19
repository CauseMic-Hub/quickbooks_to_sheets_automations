function isAlertRow(row) {
  return Boolean(row && row.recipe && row.alert_type);
}

function newAlerts(rows) {
  return rows.filter((row) => isAlertRow(row) && String(row.status || '').trim() === 'new');
}

function alertDigest(rows) {
  const fresh = newAlerts(rows);
  if (!fresh.length) return '';
  const lines = fresh.map((row) => {
    const who = [row.customer, row.project, row.period].filter(Boolean).join(' / ');
    return `• ${row.recipe} ${row.alert_type}${who ? ` (${who})` : ''}: ${row.message}`;
  });
  return [`CauseMic alerts (${fresh.length})`, ...lines].join('\n');
}

if (typeof module !== 'undefined') {
  module.exports = { alertDigest, newAlerts };
}
