import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RECIPE_FIELDS = [
  'id',
  'description',
  'schedule',
  'lookback',
  'sources',
  'hub',
  'write',
  'alerts',
];

export const TAB_PATTERN =
  '^(raw_[a-z0-9_]+|qb_projects|qb_project_picklist|[a-z0-9_]+_exceptions|[a-z0-9_]+_status|alerts|_sync_log)$';

export const WRITE_MODES = ['replace', 'append', 'upsert'];
export const SOURCES = ['qbo', 'qbt', 'operating', 'bonsai'];
export const ALERTS = ['overdue_invoice', 'below_threshold', 'negative_balance', 'project_not_in_forecast'];

const TAB_RE = new RegExp(TAB_PATTERN);
const ID_RE = /^recipe-[a-z0-9-]+$/;

/**
 * @param {object} recipe
 * @param {string} [filename]
 * @returns {string[]}
 */
export function validateRecipe(recipe, filename) {
  const errors = [];
  const where = filename ?? 'recipe';
  const fail = (message) => errors.push(`${where}: ${message}`);

  if (!recipe || typeof recipe !== 'object' || Array.isArray(recipe)) {
    fail('must be a JSON object');
    return errors;
  }

  for (const key of Object.keys(recipe)) {
    if (!RECIPE_FIELDS.includes(key)) fail(`unknown field ${key}`);
  }
  for (const key of RECIPE_FIELDS) {
    if (recipe[key] === undefined) fail(`missing ${key}`);
  }
  if (errors.length) return errors;

  if (typeof recipe.id !== 'string' || !ID_RE.test(recipe.id)) {
    fail('id must match recipe-[a-z0-9-]+');
  } else if (filename) {
    const base = path.basename(filename, '.json');
    if (base !== recipe.id.slice('recipe-'.length)) {
      fail(`filename must be ${recipe.id.slice('recipe-'.length)}.json`);
    }
  }

  if (typeof recipe.description !== 'string' || !recipe.description.trim()) {
    fail('description must be a non-empty string');
  }

  checkSchedule(recipe.schedule, fail);
  checkLookback(recipe.lookback, fail);
  checkSources(recipe.sources, fail);
  checkHub(recipe.hub, fail);
  checkWrite(recipe.write, fail);
  checkAlerts(recipe.alerts, fail);

  return errors;
}

/**
 * @param {string} dir
 */
export async function validateRecipesDir(dir) {
  const names = (await readdir(dir)).filter((name) => name.endsWith('.json') && name !== 'schema.json');
  const errors = [];
  for (const name of names.sort()) {
    let recipe;
    try {
      recipe = JSON.parse(await readFile(path.join(dir, name), 'utf8'));
    } catch (error) {
      errors.push(`${name}: invalid JSON (${error.message})`);
      continue;
    }
    errors.push(...validateRecipe(recipe, name));
  }
  return errors;
}

function checkSchedule(schedule, fail) {
  if (!schedule || typeof schedule !== 'object' || Array.isArray(schedule)) {
    fail('schedule must be an object');
    return;
  }
  for (const key of Object.keys(schedule)) {
    if (key !== 'cron' && key !== 'timezone') fail(`unknown schedule.${key}`);
  }
  if (typeof schedule.cron !== 'string' || !schedule.cron.trim()) fail('schedule.cron is required');
  if (typeof schedule.timezone !== 'string' || !schedule.timezone.trim()) {
    fail('schedule.timezone is required');
  }
}

function checkLookback(lookback, fail) {
  if (!lookback || typeof lookback !== 'object' || Array.isArray(lookback)) {
    fail('lookback must be an object');
    return;
  }
  for (const key of Object.keys(lookback)) {
    if (key !== 'unit' && key !== 'count') fail(`unknown lookback.${key}`);
  }
  if (!['days', 'months'].includes(lookback.unit)) fail('lookback.unit must be days or months');
  if (!Number.isInteger(lookback.count) || lookback.count < 1) {
    fail('lookback.count must be an integer >= 1');
  }
}

function checkSources(sources, fail) {
  if (!Array.isArray(sources) || sources.length === 0) {
    fail('sources must be a non-empty array');
    return;
  }
  for (const source of sources) {
    if (!SOURCES.includes(source)) fail(`unknown source ${source}`);
  }
}

function checkHub(hub, fail) {
  if (!hub || typeof hub !== 'object' || Array.isArray(hub)) {
    fail('hub must be an object');
    return;
  }
  for (const key of Object.keys(hub)) {
    if (!['spreadsheet_id_env', 'reads', 'tabs'].includes(key)) fail(`unknown hub.${key}`);
  }
  if (hub.spreadsheet_id_env !== undefined && hub.spreadsheet_id_env !== 'HUB_SPREADSHEET_ID') {
    fail('hub.spreadsheet_id_env must be HUB_SPREADSHEET_ID');
  }
  if (hub.reads !== undefined) {
    if (!Array.isArray(hub.reads)) fail('hub.reads must be an array');
    else {
      for (const tab of hub.reads) {
        if (tab !== 'client_map') fail(`hub.reads may only include client_map, got ${tab}`);
      }
    }
  }
  if (!hub.tabs || typeof hub.tabs !== 'object' || Array.isArray(hub.tabs)) {
    fail('hub.tabs must be an object');
    return;
  }
  if (Object.keys(hub.tabs).length === 0) fail('hub.tabs must name at least one tab');
  for (const [slot, tab] of Object.entries(hub.tabs)) {
    if (!/^[a-z0-9_]+$/.test(slot)) fail(`hub tab slot ${slot} must be snake_case`);
    if (tab === 'client_map' || /forecast/i.test(String(tab))) {
      fail(`refusing write tab ${tab}`);
    } else if (typeof tab !== 'string' || !TAB_RE.test(tab)) {
      fail(`tab ${tab} must be raw_*, qb_projects, qb_project_picklist, *_exceptions, *_status, alerts, or _sync_log`);
    }
  }
}

function checkWrite(write, fail) {
  if (!write || typeof write !== 'object' || Array.isArray(write)) {
    fail('write must be an object');
    return;
  }
  for (const key of Object.keys(write)) {
    if (key !== 'mode' && key !== 'key_column') fail(`unknown write.${key}`);
  }
  if (!WRITE_MODES.includes(write.mode)) fail(`write.mode must be ${WRITE_MODES.join('|')}`);
  if (typeof write.key_column !== 'string' || !write.key_column.trim()) {
    fail('write.key_column is required');
  }
}

function checkAlerts(alerts, fail) {
  if (!Array.isArray(alerts)) {
    fail('alerts must be an array');
    return;
  }
  for (const alert of alerts) {
    if (!ALERTS.includes(alert)) fail(`unknown alert ${alert}`);
  }
}

const invokedDirectly =
  process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (invokedDirectly) {
  const recipesDir = fileURLToPath(new URL('../recipes/', import.meta.url));
  const errors = await validateRecipesDir(recipesDir);
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exit(1);
  }
  console.log(`recipes ok (${recipesDir})`);
}
