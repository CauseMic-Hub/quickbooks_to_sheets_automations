const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');

describe('qbtime', () => {
  const qbtime = require('../src/apps-script/shared/qbtime.js');
  const pages = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'qbtime-pages.json'), 'utf8'));

  it('maps billable hours from the jobcode and skips inactive timesheets', () => {
    const records = qbtime.mapTimePages(pages);
    assert.equal(records.length, 2);
    assert.deepEqual(records[0], {
      source_system: 'qbt',
      source_id: '9001',
      date: '2026-08-03',
      user: 'Avery Nguyen',
      customer: 'Harbor Food Bank',
      project: 'Website',
      hours: 2,
      billable: true,
    });
    assert.equal(records[1].customer, 'Harbor Food Bank');
    assert.equal(records[1].project, null);
    assert.equal(records[1].billable, false);
    assert.equal(records[1].hours, 1);
  });
});

describe('sheets, run log, alerts, and notify', () => {
  const sheets = require('../src/apps-script/shared/sheets.js');
  const runLog = require('../src/apps-script/shared/run-log.js');
  const alerts = require('../src/apps-script/shared/alerts-tab.js');
  const notify = require('../src/apps-script/shared/notify.js');

  it('stamps synced_at and writes arrays as JSON', () => {
    const [row] = sheets.withSyncedAt([{ source_id: '1', applied_to: ['9'] }], '2026-09-01T00:00:00.000Z');
    assert.equal(row.synced_at, '2026-09-01T00:00:00.000Z');
    assert.equal(row.applied_to, '["9"]');
  });

  it('formats a sync log row and an error-trigger row', () => {
    assert.deepEqual(runLog.syncLogRow({
      recipe: 'recipe-cash-flow',
      started_at: '2026-09-01T00:00:00.000Z',
      finished_at: '2026-09-01T00:01:00.000Z',
      row_count: 4,
      status: 'success',
      error: '',
    }), {
      recipe: 'recipe-cash-flow',
      started_at: '2026-09-01T00:00:00.000Z',
      finished_at: '2026-09-01T00:01:00.000Z',
      row_count: 4,
      status: 'success',
      error: '',
    });
    const failed = runLog.syncLogFromError({
      workflow: { name: 'recipe-cash-flow' },
      execution: { error: { message: 'QBO 401' } },
    }, '2026-09-01T00:02:00.000Z');
    assert.equal(failed.status, 'error');
    assert.equal(failed.error, 'QBO 401');
    assert.equal(failed.row_count, 0);
  });

  it('upserts on the composite key and skips rows a person moved off new', () => {
    const incoming = [{
      created_at: '2026-09-01T00:00:00.000Z',
      recipe: 'recipe-cash-flow',
      severity: 'high',
      alert_type: 'overdue_invoice',
      customer: 'Harbor Food Bank',
      project: 'Website',
      period: '2026-08',
      message: 'Invoice 1042 is overdue',
      lead: null,
      status: 'new',
    }];
    const existing = [{ ...incoming[0], status: 'acknowledged' }];
    const skipped = alerts.alertsToWrite(existing, incoming, '2026-09-02T00:00:00.000Z');
    assert.deepEqual(skipped, []);

    const written = alerts.alertsToWrite([], incoming.concat(incoming), '2026-09-02T00:00:00.000Z');
    assert.equal(written.length, 1);
    assert.equal(written[0].status, 'new');
    assert.equal(written[0].synced_at, '2026-09-02T00:00:00.000Z');
    assert.equal(written[0].alert_key, alerts.alertKey(incoming[0]));
  });

  it('builds a digest of status=new alerts and ignores the rest', () => {
    const rows = [
      { recipe: 'recipe-cash-flow', alert_type: 'overdue_invoice', customer: 'Harbor', project: 'Website', period: '2026-08', message: 'Invoice 1042 is overdue', status: 'new' },
      { recipe: 'recipe-cash-flow', alert_type: 'overdue_invoice', customer: 'Cedar', project: null, period: '2026-08', message: 'Already reviewed', status: 'acknowledged' },
    ];
    assert.equal(notify.newAlerts(rows).length, 1);
    assert.match(notify.alertDigest(rows), /CauseMic alerts \(1\)/);
    assert.match(notify.alertDigest(rows), /Invoice 1042 is overdue/);
    assert.doesNotMatch(notify.alertDigest(rows), /Already reviewed/);
    assert.equal(notify.alertDigest([]), '');
  });
});
