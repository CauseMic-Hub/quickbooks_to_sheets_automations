import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import {
  alertFields,
  cashSnapshotFields,
  forecastCellFields,
  invoiceFields,
  paymentFields,
  projectFields,
  projectTermsFields,
  retainerRowFields,
  timeEntryFields,
} from './types.js';

async function readSchema(name) {
  const raw = await readFile(new URL(`./${name}.schema.json`, import.meta.url), 'utf8');
  return JSON.parse(raw);
}

describe('canonical schemas', () => {
  it('requires the documented canonical fields', async () => {
    const invoice = await readSchema('invoice');
    const payment = await readSchema('payment');
    const project = await readSchema('project');
    const timeEntry = await readSchema('time-entry');
    const cash = await readSchema('cash-snapshot');
    const forecast = await readSchema('forecast-cell');
    const retainer = await readSchema('retainer-row');
    const alert = await readSchema('alert');
    const terms = await readSchema('project-terms');

    assert.deepEqual(invoice.required, invoiceFields);
    assert.deepEqual(payment.required, paymentFields);
    assert.deepEqual(project.required, projectFields);
    assert.deepEqual(timeEntry.required, timeEntryFields);
    assert.deepEqual(cash.required, cashSnapshotFields);
    assert.deepEqual(forecast.required, forecastCellFields);
    assert.deepEqual(retainer.required, retainerRowFields);
    assert.deepEqual(alert.required, alertFields);
    assert.deepEqual(terms.required, projectTermsFields);
  });

  it('keeps invoice status to paid, overdue, and open', async () => {
    const invoice = await readSchema('invoice');
    assert.deepEqual(invoice.properties.status.enum, ['paid', 'overdue', 'open']);
  });

  it('lists project id suggestion columns in hub write order', async () => {
    const suggestion = await readSchema('project-id-suggestion');
    assert.deepEqual(suggestion.required, [
      'client',
      'project',
      'source_tabs',
      'suggested_project_id',
      'suggested_customer',
      'suggested_project_name',
      'score',
      'confidence',
      'reason',
      'confirmed',
      'confirmed_project_id',
      'row_key',
    ]);
    assert.equal(suggestion.properties.confirmed.type, 'boolean');
    assert.equal(suggestion.additionalProperties, false);
  });

  it('keeps project created_at optional', async () => {
    const project = await readSchema('project');
    assert.equal(project.required.includes('created_at'), false);
    assert.equal(project.properties.created_at.pattern, '^\\d{4}-\\d{2}-\\d{2}$');
  });

  it('leaves forecast background color optional', async () => {
    const forecast = await readSchema('forecast-cell');
    assert.equal(forecast.required.includes('background_color'), false);
    assert.equal(typeof forecast.properties.background_color, 'object');
  });

  it('rejects fields an adapter has not mapped into the canonical record', async () => {
    const invoice = await readSchema('invoice');
    const payment = await readSchema('payment');
    const alert = await readSchema('alert');
    assert.equal(invoice.additionalProperties, false);
    assert.equal(payment.additionalProperties, false);
    assert.equal(alert.additionalProperties, false);
  });
});
