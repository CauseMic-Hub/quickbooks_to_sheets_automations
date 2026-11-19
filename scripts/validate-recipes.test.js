import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ALERTS,
  RECIPE_FIELDS,
  SOURCES,
  TAB_PATTERN,
  WRITE_MODES,
  validateRecipe,
  validateRecipesDir,
} from './validate-recipes.js';

const recipesDir = fileURLToPath(new URL('../recipes/', import.meta.url));

function recipe(overrides = {}) {
  return {
    id: 'recipe-example',
    description: 'Example',
    schedule: { cron: '0 6 1 * *', timezone: 'America/Los_Angeles' },
    lookback: { unit: 'months', count: 1 },
    sources: ['qbo'],
    hub: {
      spreadsheet_id_env: 'HUB_SPREADSHEET_ID',
      reads: ['client_map'],
      tabs: { invoices: 'raw_invoices' },
    },
    write: { mode: 'replace', key_column: 'source_id' },
    alerts: ['overdue_invoice', 'project_not_in_forecast'],
    ...overrides,
  };
}

describe('recipe configs', () => {
  it('accepts the committed recipes and matches recipes/schema.json', async () => {
    const schema = JSON.parse(await readFile(new URL('../recipes/schema.json', import.meta.url), 'utf8'));
    assert.deepEqual(await validateRecipesDir(recipesDir), []);
    assert.deepEqual(schema.required, RECIPE_FIELDS);
    assert.deepEqual(schema.properties.write.properties.mode.enum, WRITE_MODES);
    assert.deepEqual(schema.properties.sources.items.enum, SOURCES);
    assert.deepEqual(schema.properties.alerts.items.enum, ALERTS);
    assert.equal(
      schema.properties.hub.properties.tabs.additionalProperties.allOf[0].pattern,
      TAB_PATTERN,
    );
  });

  it('allows qb_projects, alerts, and a bonsai source', () => {
    const errors = validateRecipe(
      recipe({
        sources: ['bonsai'],
        hub: {
          tabs: {
            projects: 'qb_projects',
            project_picklist: 'qb_project_picklist',
            alerts: 'alerts',
            invoices: 'raw_invoices',
          },
        },
      }),
      'example.json',
    );
    assert.deepEqual(errors, []);
  });

  it('refuses forecast tabs, client_map writes, and a missing key column', () => {
    const forecast = validateRecipe(
      recipe({
        hub: { tabs: { forecast: 'raw_forecast' } },
      }),
      'example.json',
    );
    const clientMap = validateRecipe(
      recipe({
        hub: { tabs: { map: 'client_map' } },
      }),
      'example.json',
    );
    const missingKey = validateRecipe(
      recipe({ write: { mode: 'upsert' } }),
      'example.json',
    );

    assert.match(forecast.join('\n'), /refusing write tab raw_forecast/);
    assert.match(clientMap.join('\n'), /refusing write tab client_map/);
    assert.match(missingKey.join('\n'), /key_column is required/);
  });
});
