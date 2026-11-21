const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');
const { findHeaderRow, monthColumns } = require('../src/apps-script/shared/sheet-parse.js');
const { normalizeSpreadsheetSnapshot } = require('../src/apps-script/shared/sheet-snapshot.js');
const sheetWrite = require('../src/apps-script/shared/sheet-write.js');
const http = require('../src/apps-script/shared/http-retry.js');
const alerts = require('../src/apps-script/shared/alerts-tab.js');
const qbo = require('../src/apps-script/shared/qbo-transform.js');

function asCell(value) {
  if (value == null || value === '') return {};
  if (typeof value === 'number') {
    return { effectiveValue: { numberValue: value }, formattedValue: String(value) };
  }
  return { userEnteredValue: { stringValue: String(value) }, formattedValue: String(value) };
}

describe('sheet snapshot', () => {
  it('matches the parser result for the cash-flow fixture grid', () => {
    const grid = JSON.parse(readFileSync(
      path.join(__dirname, 'fixtures', 'cash-flow-forecast-grid.json'),
      'utf8',
    ));
    const snapshot = normalizeSpreadsheetSnapshot({
      spreadsheetId: 'fixture',
      sheets: [{
        properties: {
          title: 'Cash Flow Forecast',
          sheetId: 4,
          gridProperties: { frozenRowCount: 1, frozenColumnCount: 0 },
        },
        merges: [{ startRowIndex: 0, endRowIndex: 1, startColumnIndex: 7, endColumnIndex: 10 }],
        conditionalFormats: [{
          ranges: [{ sheetId: 4, startColumnIndex: 7 }],
          booleanRule: { condition: { type: 'NOT_BLANK' } },
        }],
        data: [{
          rowData: grid.map((row) => ({ values: (row || []).map(asCell) })),
        }],
      }],
    }, 'fixture');

    const sheet = snapshot.sheets[0];
    assert.equal(snapshot.spreadsheetId, 'fixture');
    assert.equal(sheet.frozenRows, 1);
    assert.equal(sheet.merges[0].endColumnIndex, 10);
    assert.equal(sheet.conditionalFormats[0].booleanRule.condition.type, 'NOT_BLANK');
    assert.equal(findHeaderRow(sheet.values, 'Client'), findHeaderRow(grid, 'Client'));
    const header = findHeaderRow(sheet.values, 'Client');
    assert.deepEqual(
      monthColumns(sheet.values[header - 1], sheet.values[header]),
      monthColumns(grid[header - 1], grid[header]),
    );
  });

  it('keeps unformatted numbers, formatted text, and validation on the same cell', () => {
    const snapshot = normalizeSpreadsheetSnapshot({
      sheets: [{
        properties: { title: 'Retainers', sheetId: 2, gridProperties: { frozenColumnCount: 1 } },
        data: [{
          startRow: 1,
          startColumn: 1,
          rowData: [{
            values: [{
              effectiveValue: { numberValue: 1234.5 },
              formattedValue: '$1,234.50',
              dataValidation: {
                condition: { type: 'ONE_OF_LIST', values: [{ userEnteredValue: 'On Track' }] },
              },
            }, {
              effectiveValue: { boolValue: false },
              formattedValue: 'FALSE',
            }],
          }],
        }],
      }],
    });
    const sheet = snapshot.sheets[0];
    assert.equal(sheet.frozenColumns, 1);
    assert.deepEqual(sheet.values[0], [null, null, null]);
    assert.equal(sheet.values[1][0], null);
    assert.equal(sheet.values[1][1], 1234.5);
    assert.equal(sheet.formatted[1][1], '$1,234.50');
    assert.deepEqual(sheet.validation[1][1], { type: 'ONE_OF_LIST', values: ['On Track'] });
    assert.equal(sheet.values[1][2], false);
    assert.equal(sheet.validation[1][2], null);
  });
});

describe('sheet write plan', () => {
  it('turns a calendar date into the Sheets serial and leaves timestamps as text', () => {
    assert.equal(sheetWrite.sheetsDateSerial('2026-09-15'), 46280);
    assert.equal(sheetWrite.sheetsDateSerial('1899-12-30'), 0);
    const planned = sheetWrite.planSheetGrid(['txn_date', 'synced_at'], [{
      txn_date: '2026-09-15',
      synced_at: '2026-09-15T12:00:00.000Z',
    }]);
    assert.deepEqual(planned.values, [
      ['txn_date', 'synced_at'],
      [46280, '2026-09-15T12:00:00.000Z'],
    ]);
    assert.deepEqual(planned.dateColumnIndexes, [0]);
  });

  it('upserts on key columns and keeps rows that were not sent', () => {
    const keyColumns = ['recipe', 'alert_type', 'customer', 'project', 'period'];
    const kept = {
      recipe: 'recipe-cash-flow',
      alert_type: 'overdue_invoice',
      customer: 'Harbor',
      project: 'Website',
      period: '2026-08',
      message: 'kept',
      status: 'acknowledged',
    };
    const incoming = [{ ...kept, message: 'replaced', status: 'new' }];
    const filtered = alerts.alertsToWrite([kept], incoming, '2026-09-02T00:00:00.000Z');
    assert.deepEqual(filtered, []);
    const merged = sheetWrite.mergeUpsertRows([kept], filtered, keyColumns);
    assert.equal(merged[0].status, 'acknowledged');
    assert.equal(merged[0].message, 'kept');

    const open = { ...kept, status: 'new', message: 'old' };
    const written = alerts.alertsToWrite([open], incoming, '2026-09-02T00:00:00.000Z');
    const updated = sheetWrite.mergeUpsertRows([open], written, keyColumns);
    assert.equal(updated.length, 1);
    assert.equal(updated[0].status, 'new');
    assert.equal(updated[0].message, 'replaced');
  });

  it('quotes sheet names and adds synced_at once', () => {
    assert.equal(sheetWrite.quoteSheetName("O'Brien"), "'O''Brien'");
    assert.equal(sheetWrite.columnToA1(0), 'A');
    assert.equal(sheetWrite.columnToA1(26), 'AA');
    assert.equal(sheetWrite.sheetA1Range('Log', 2, 2), "'Log'!A1:B2");
    assert.deepEqual(sheetWrite.headersWithSyncedAt(['recipe', 'synced_at']), ['recipe', 'synced_at']);
    assert.deepEqual(
      sheetWrite.resolveSheetHeaders('append', ['recipe'], ['recipe', 'status']),
      ['recipe', 'status', 'synced_at'],
    );
    assert.deepEqual(sheetWrite.resolveSheetHeaders('replace', ['recipe'], ['old']), ['recipe', 'synced_at']);
  });

  it('allows the explicit validation tabs and refuses client_map', () => {
    for (const tab of [
      'raw_invoices',
      'qb_projects',
      'qb_project_picklist',
      'forecast_exceptions',
      'forecast_status',
      'alerts',
      '_sync_log',
      'project_id_suggestions',
      'qb_project_picklist',
      'retainer_entries',
      'project_id_validation',
      'project_id_validation_detail',
      'forecast_migration_check',
    ]) {
      assert.equal(sheetWrite.assertHubWriteTab(tab), tab);
    }
    assert.ok(sheetWrite.HUB_WRITE_TAB_EXTRAS.includes('project_id_validation'));
    assert.ok(sheetWrite.HUB_WRITE_TAB_EXTRAS.includes('project_id_validation_detail'));
    assert.ok(sheetWrite.HUB_WRITE_TAB_EXTRAS.includes('forecast_migration_check'));
    assert.throws(() => sheetWrite.assertHubWriteTab('client_map'), /Refusing to write hub tab/);
    assert.throws(() => sheetWrite.assertHubWriteTab('Cash Flow Forecast'), /Refusing to write hub tab/);
  });
});

describe('qbo http helpers', () => {
  it('selects the host from QBO_ENV and retries 429 and 5xx', () => {
    assert.equal(http.qboApiHost(''), 'quickbooks.api.intuit.com');
    assert.equal(http.qboApiHost('sandbox'), 'sandbox-quickbooks.api.intuit.com');
    assert.equal(http.shouldRetryHttpStatus(429), true);
    assert.equal(http.shouldRetryHttpStatus(503), true);
    assert.equal(http.shouldRetryHttpStatus(401), false);
    assert.equal(http.retryDelayMs(0), 1000);
    assert.equal(http.retryDelayMs(3), 8000);
    assert.equal(http.retryDelayMs(0, 2), 2000);
    assert.match(http.qboErrorMessage(400, JSON.stringify({
      Fault: { Error: [{ Message: 'Invalid query', Detail: 'Property IsProject not found' }] },
    })), /IsProject not found/);
    assert.match(http.qboNotConnectedMessage(), /QBO Sync → Connect QuickBooks/);
    assert.equal(
      qbo.planQboRequests({ mode: 'report', reportName: 'BalanceSheet' }).reportParams.minorversion,
      '75',
    );
  });
});
