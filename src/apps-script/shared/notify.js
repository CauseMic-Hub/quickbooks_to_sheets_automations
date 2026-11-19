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

function n8nRun() {
  const rows = $input.all().map((item) => item.json);
  const text = alertDigest(rows);
  return [{ json: { text, count: newAlerts(rows).length } }];
}

if (typeof $input !== 'undefined') {
  return n8nRun();
}
