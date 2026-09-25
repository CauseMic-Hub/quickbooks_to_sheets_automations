import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import {
  cashSnapshotFields,
  invoiceFields,
  paymentFields,
  projectTermsFields,
  timeEntryFields,
} from './types.js';

async function readSchema(name) {
  const raw = await readFile(new URL(`./${name}.schema.json`, import.meta.url), 'utf8');
  return JSON.parse(raw);
}

describe('canonical schemas', () => {
  it('requires the documented invoice, payment, time entry, and cash snapshot fields', async () => {
    const invoice = await readSchema('invoice');
    const payment = await readSchema('payment');
    const timeEntry = await readSchema('time-entry');
    const cash = await readSchema('cash-snapshot');
    const terms = await readSchema('project-terms');

    assert.deepEqual(invoice.required, invoiceFields);
    assert.deepEqual(payment.required, paymentFields);
    assert.deepEqual(timeEntry.required, timeEntryFields);
    assert.deepEqual(cash.required, cashSnapshotFields);
    assert.deepEqual(terms.required, projectTermsFields);
  });

  it('keeps invoice status to paid, overdue, and open', async () => {
    const invoice = await readSchema('invoice');
    assert.deepEqual(invoice.properties.status.enum, ['paid', 'overdue', 'open']);
  });

  it('rejects fields an adapter has not mapped into the canonical record', async () => {
    const invoice = await readSchema('invoice');
    const timeEntry = await readSchema('time-entry');
    assert.equal(invoice.additionalProperties, false);
    assert.equal(timeEntry.additionalProperties, false);
  });
});
