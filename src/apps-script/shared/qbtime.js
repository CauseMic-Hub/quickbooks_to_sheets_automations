const HOUR = 3600;

function isActiveTimesheet(entry) {
  const active = entry && entry.active;
  return active === true || active === 1 || active === '1';
}

function roundHours(durationSeconds) {
  const hours = Number(durationSeconds || 0) / HOUR;
  return Math.round(hours * 10000) / 10000;
}

function describeJobcode(id, jobcodes) {
  const leaf = jobcodes[id] || jobcodes[String(id)];
  if (!leaf) return { customer: 'Unknown', project: null, billable: false };
  const seen = new Set();
  let current = leaf;
  while (current && current.parent_id && Number(current.parent_id) !== 0) {
    const key = String(current.id);
    if (seen.has(key)) break;
    seen.add(key);
    const parent = jobcodes[current.parent_id] || jobcodes[String(current.parent_id)];
    if (!parent) break;
    current = parent;
  }
  const customer = (current && current.name) || 'Unknown';
  const project = !current || String(leaf.id) === String(current.id) ? null : leaf.name || null;
  return { customer, project, billable: Boolean(leaf.billable) };
}

function userName(userId, users) {
  const user = users[userId] || users[String(userId)];
  if (!user) return `User ${userId}`;
  const name = `${user.first_name || ''} ${user.last_name || ''}`.trim();
  return name || `User ${userId}`;
}

function mapTimeEntry(entry, jobcodes, users) {
  const place = describeJobcode(entry.jobcode_id, jobcodes);
  return {
    source_system: 'qbt',
    source_id: String(entry.id),
    date: String(entry.date).slice(0, 10),
    user: userName(entry.user_id, users),
    customer: place.customer,
    project: place.project,
    hours: roundHours(entry.duration),
    billable: place.billable,
  };
}

/**
 * Merge timesheet pages and jobcode pages into canonical time entries.
 * Inactive timesheets (active 0) are left out. Billable comes from the
 * timesheet's jobcode, not from a field on the timesheet itself.
 *
 * @param {object[]} pages
 */
function mapTimePages(pages) {
  const timesheets = {};
  const jobcodes = {};
  const users = {};
  for (const page of pages) {
    if (!page || typeof page !== 'object') continue;
    const results = page.results || {};
    Object.assign(timesheets, results.timesheets || {});
    Object.assign(jobcodes, results.jobcodes || {});
    Object.assign(users, results.users || {});
    const supplemental = page.supplemental_data || {};
    Object.assign(jobcodes, supplemental.jobcodes || {});
    Object.assign(users, supplemental.users || {});
  }
  return Object.values(timesheets)
    .filter((entry) => isActiveTimesheet(entry) && entry.date && entry.id != null)
    .map((entry) => mapTimeEntry(entry, jobcodes, users));
}

function n8nRun() {
  const pages = $input.all().map((item) => item.json);
  return mapTimePages(pages).map((json) => ({ json }));
}

if (typeof $input !== 'undefined') {
  return n8nRun();
}
