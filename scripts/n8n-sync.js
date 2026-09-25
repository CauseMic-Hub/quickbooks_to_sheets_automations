import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const REPO_TAG = 'repo-managed';

const VOLATILE_KEYS = new Set([
  'pinData',
  'versionId',
  'activeVersionId',
  'versionCounter',
  'createdAt',
  'updatedAt',
  'id',
  'active',
  'triggerCount',
  'shared',
  'meta',
  'staticData',
]);

const NODE_KEYS = [
  'id',
  'name',
  'type',
  'typeVersion',
  'position',
  'parameters',
  'credentials',
  'disabled',
  'notes',
  'notesInFlow',
  'onError',
  'retryOnFail',
  'maxTries',
  'waitBetweenTries',
  'alwaysOutputData',
  'executeOnce',
  'webhookId',
];

const SETTINGS_KEYS = [
  'executionOrder',
  'timezone',
  'saveDataErrorExecution',
  'saveDataSuccessExecution',
  'saveManualExecutions',
  'saveExecutionProgress',
  'executionTimeout',
  'errorWorkflow',
  'callerPolicy',
  'callerIds',
];

const GENERIC_AUTH_TYPES = new Set([
  'httpBasicAuth',
  'httpBearerAuth',
  'httpCustomAuth',
  'httpDigestAuth',
  'httpHeaderAuth',
  'httpQueryAuth',
  'oAuth1Api',
  'oAuth2Api',
]);

const PLACEHOLDER = /\{\{(cred|env|workflow):([^}]+)\}\}/g;
const SOURCE = /@source\s+(src\/transforms\/[\w./-]+\.js)/;

/**
 * @param {string} text
 */
export function loadEnvText(text) {
  const values = {};
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

/**
 * @param {string} url
 */
export function apiBase(url) {
  const trimmed = String(url ?? '').replace(/\/+$/, '');
  if (!trimmed) throw new Error('N8N_API_URL is empty');
  return trimmed.endsWith('/api/v1') ? trimmed : `${trimmed}/api/v1`;
}

/**
 * @param {object} workflow
 */
export function stripVolatile(workflow) {
  const cleaned = {};
  cleaned.name = workflow.name;
  cleaned.nodes = (workflow.nodes ?? []).map(stripNode);
  cleaned.connections = workflow.connections ?? {};
  cleaned.settings = pickSettings(workflow.settings);
  const tags = tagNames(workflow.tags);
  if (tags.length) cleaned.tags = tags;
  return cleaned;
}

function pickNode(node) {
  const cleaned = {};
  for (const key of NODE_KEYS) {
    if (node[key] !== undefined) cleaned[key] = node[key];
  }
  return cleaned;
}

function stripNode(node) {
  const cleaned = pickNode(node);
  if (typeof cleaned.notes === 'string' && SOURCE.test(cleaned.notes)) {
    cleaned.parameters = { ...(cleaned.parameters ?? {}), jsCode: '' };
  }
  return cleaned;
}

function pickSettings(settings) {
  const picked = {};
  for (const key of SETTINGS_KEYS) {
    if (settings?.[key] !== undefined) picked[key] = settings[key];
  }
  if (!picked.executionOrder) picked.executionOrder = 'v1';
  return picked;
}

function tagNames(tags) {
  if (!Array.isArray(tags)) return [];
  return tags
    .map((tag) => (typeof tag === 'string' ? tag : tag?.name))
    .filter((name) => typeof name === 'string' && name);
}

/**
 * @param {object} workflow
 */
export function workflowReferences(workflow) {
  const names = new Set();
  walk(workflow.nodes, (value) => {
    if (typeof value !== 'string') return;
    for (const match of value.matchAll(PLACEHOLDER)) {
      if (match[1] === 'workflow') names.add(match[2]);
    }
  });
  return [...names];
}

/**
 * Libs go out before workflows that call them. Independent libs are ordered by name.
 * @param {{name: string, nodes?: object[]}[]} workflows
 */
export function pushOrder(workflows) {
  const byName = new Map(workflows.map((workflow) => [workflow.name, workflow]));
  const pending = new Map();
  for (const workflow of workflows) {
    pending.set(
      workflow.name,
      workflowReferences(workflow).filter((name) => byName.has(name) && name !== workflow.name),
    );
  }
  const ready = [...pending.keys()];
  const ordered = [];
  while (ready.length) {
    ready.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    const next = ready.find((name) => pending.get(name).every((dep) => ordered.includes(dep)));
    if (!next) {
      throw new Error(`workflow reference cycle: ${[...pending.keys()].join(', ')}`);
    }
    ready.splice(ready.indexOf(next), 1);
    ordered.push(next);
    pending.delete(next);
  }
  return ordered.map((name) => byName.get(name));
}

function rank(name) {
  if (name.startsWith('lib-')) return 0;
  if (name.startsWith('health-')) return 1;
  if (name.startsWith('recipe-')) return 2;
  return 3;
}

/**
 * @param {object} credential
 */
export function isQuickBooksTimeCredential(credential) {
  if (!credential || credential.type === 'quickBooksOAuth2Api') return false;
  const name = String(credential.name ?? '');
  const type = String(credential.type ?? '');
  return /quickbooks\s*time|\bqb\s*time\b|tsheets/i.test(name) || /tsheets|quickbookstime|qbtime/i.test(type);
}

/**
 * @param {string} key
 * @param {object} config
 * @param {{id: string, name: string, type: string}[]} live
 */
export function resolveCredential(key, config, live) {
  const configuredName = config?.[key]?.n8nCredentialName;
  if (configuredName) {
    const matches = live.filter((credential) => credential.name === configuredName);
    if (matches.length > 1) {
      throw new Error(`more than one n8n credential is named ${configuredName}`);
    }
    if (matches.length === 1) return matches[0];
  }
  if (key === 'qbtime') {
    const matches = live.filter(isQuickBooksTimeCredential);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      throw new Error('more than one QuickBooks Time credential; set qbtime.n8nCredentialName');
    }
  }
  return null;
}

/**
 * @param {object} workflow
 * @param {string} root
 */
export async function injectSources(workflow, root) {
  const copy = structuredClone(workflow);
  for (const node of copy.nodes ?? []) {
    if (node.type !== 'n8n-nodes-base.code') continue;
    const match = String(node.notes ?? '').match(SOURCE);
    if (!match) continue;
    const relative = match[1];
    if (relative.includes('..')) throw new Error(`refusing @source path ${relative}`);
    const file = path.resolve(root, relative);
    const allowed = path.resolve(root, 'src/transforms');
    if (!file.startsWith(`${allowed}${path.sep}`)) throw new Error(`refusing @source path ${relative}`);
    const jsCode = await readFile(file, 'utf8');
    node.parameters = { ...(node.parameters ?? {}), language: node.parameters?.language ?? 'javaScript', jsCode };
  }
  return copy;
}

/**
 * @param {object} workflow
 * @param {{env: Record<string, string>, credentials: Map<string, {id: string, name: string, type: string}>, workflowIds: Map<string, string>}} context
 */
export function resolveForPush(workflow, context) {
  const copy = structuredClone(workflow);
  const missing = [];
  for (const node of copy.nodes ?? []) {
    if (node.credentials) node.credentials = resolveCredentialBlock(node, context, missing);
    node.parameters = walk(node.parameters, (value) => replacePlaceholders(value, context, missing));
  }
  return { workflow: copy, missing };
}

function resolveCredentialBlock(node, context, missing) {
  const next = {};
  for (const [typeKey, credential] of Object.entries(node.credentials)) {
    const id = credential?.id;
    const match = typeof id === 'string' ? id.match(/^\{\{cred:([a-z0-9_-]+)\}\}$/) : null;
    if (!match) {
      next[typeKey] = credential;
      continue;
    }
    const live = context.credentials.get(match[1]);
    if (!live) {
      missing.push(match[1]);
      next[typeKey] = credential;
      continue;
    }
    next[live.type] = { ...credential, id: live.id, name: live.name };
    pointAuthAtType(node, live.type);
  }
  return next;
}

function pointAuthAtType(node, type) {
  const parameters = node.parameters ?? {};
  if (parameters.authentication === 'genericCredentialType' || parameters.genericAuthType) {
    if (GENERIC_AUTH_TYPES.has(type)) {
      parameters.authentication = 'genericCredentialType';
      parameters.genericAuthType = type;
      delete parameters.nodeCredentialType;
    } else {
      parameters.authentication = 'predefinedCredentialType';
      parameters.nodeCredentialType = type;
      delete parameters.genericAuthType;
    }
  } else if (parameters.authentication === 'predefinedCredentialType' || parameters.nodeCredentialType) {
    parameters.authentication = 'predefinedCredentialType';
    parameters.nodeCredentialType = type;
  }
  node.parameters = parameters;
}

function replacePlaceholders(value, context, missing) {
  if (typeof value !== 'string' || !value.includes('{{')) return value;
  const replaced = value.replace(PLACEHOLDER, (whole, kind, token) => {
    if (kind === 'cred') {
      const live = context.credentials.get(token);
      if (!live) {
        missing.push(token);
        return whole;
      }
      return live.id;
    }
    if (kind === 'env') {
      const envValue = context.env[token];
      if (!envValue) {
        missing.push(token);
        return whole;
      }
      return envValue;
    }
    if (kind === 'workflow') {
      const id = context.workflowIds.get(token);
      if (!id) {
        missing.push(token);
        return whole;
      }
      return id;
    }
    return whole;
  });
  if (replaced.startsWith('=') && !replaced.includes('{{')) return replaced.slice(1);
  return replaced;
}

function walk(value, visit) {
  if (Array.isArray(value)) return value.map((item) => walk(item, visit));
  if (value && typeof value === 'object') {
    const next = {};
    for (const [key, item] of Object.entries(value)) next[key] = walk(item, visit);
    return next;
  }
  return visit(value);
}

/**
 * @param {object} workflow
 */
export function toApiBody(workflow) {
  return {
    name: workflow.name,
    nodes: (workflow.nodes ?? []).map(pickNode),
    connections: workflow.connections ?? {},
    settings: pickSettings(workflow.settings),
  };
}

/**
 * Put credential ids and spreadsheet ids back into placeholders.
 * @param {object} workflow
 * @param {{env: Record<string, string>, idToCredKey: Map<string, string>, idToWorkflowName: Map<string, string>}} context
 */
export function restorePlaceholders(workflow, context) {
  const copy = stripVolatile(workflow);
  for (const node of copy.nodes ?? []) {
    if (node.credentials) {
      for (const credential of Object.values(node.credentials)) {
        const key = context.idToCredKey.get(String(credential.id));
        if (key) credential.id = `{{cred:${key}}}`;
      }
    }
    node.parameters = walk(node.parameters, (value) => {
      if (typeof value !== 'string') return value;
      const workflowName = context.idToWorkflowName.get(value);
      if (workflowName) return `{{workflow:${workflowName}}}`;
      let next = value;
      for (const [key, envValue] of Object.entries(context.env)) {
        if (!envValue) continue;
        next = next.replaceAll(envValue, `{{env:${key}}}`);
      }
      if (next.includes('{{env:') && !next.startsWith('=')) next = `=${next}`;
      return next;
    });
  }
  return copy;
}

/**
 * @param {string} name
 * @param {string} root
 */
export function workflowFile(root, name) {
  const folder = name.startsWith('lib-')
    ? 'lib'
    : name.startsWith('recipe-')
      ? 'recipes'
      : name.startsWith('health-')
        ? 'health'
        : '';
  return path.join(root, 'workflows', folder, `${name}.json`);
}

/**
 * @param {string} root
 */
export async function readWorkflowFiles(root) {
  const dir = path.join(root, 'workflows');
  const files = await walkJson(dir);
  const workflows = [];
  for (const file of files) {
    const raw = await readFile(file, 'utf8');
    let workflow;
    try {
      workflow = JSON.parse(raw);
    } catch (error) {
      workflows.push({ file, error: error.message });
      continue;
    }
    workflows.push({ file, workflow });
  }
  return workflows;
}

async function walkJson(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walkJson(full)));
    else if (entry.name.endsWith('.json')) files.push(full);
  }
  return files.sort();
}

/**
 * @param {{file: string, workflow?: object, error?: string}[]} loaded
 */
export function validateWorkflowFiles(loaded) {
  const errors = [];
  const names = new Set();
  for (const item of loaded) {
    const where = path.relative(process.cwd(), item.file);
    if (item.error || !item.workflow) {
      errors.push(`${where}: invalid JSON (${item.error ?? 'empty'})`);
      continue;
    }
    errors.push(...validateWorkflow(item.workflow, item.file).map((message) => `${where}: ${message}`));
    if (typeof item.workflow.name === 'string') names.add(item.workflow.name);
  }
  for (const item of loaded) {
    if (!item.workflow) continue;
    const where = path.relative(process.cwd(), item.file);
    for (const name of workflowReferences(item.workflow)) {
      if (!names.has(name)) errors.push(`${where}: {{workflow:${name}}} does not match a workflow in /workflows`);
    }
  }
  return errors;
}

/**
 * @param {object} workflow
 * @param {string} file
 */
export function validateWorkflow(workflow, file) {
  const errors = [];
  if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) {
    return ['must be a JSON object'];
  }
  const base = path.basename(file, '.json');
  const folder = path.basename(path.dirname(file));
  if (typeof workflow.name !== 'string' || !workflow.name.trim()) errors.push('name is required');
  else if (workflow.name !== base) errors.push(`name must be ${base}`);
  if (workflow.name?.startsWith('lib-') && folder !== 'lib') errors.push('lib-* workflows belong in workflows/lib');
  if (workflow.name?.startsWith('recipe-') && folder !== 'recipes') {
    errors.push('recipe-* workflows belong in workflows/recipes');
  }
  if (workflow.name?.startsWith('health-') && folder !== 'health') {
    errors.push('health-* workflows belong in workflows/health');
  }
  if (workflow.active === true) errors.push('active must not be true; push never activates workflows');
  if (workflow.pinData) errors.push('pinData is volatile and must not be committed');
  if (workflow.versionId) errors.push('versionId is volatile and must not be committed');
  if (!Array.isArray(workflow.nodes) || workflow.nodes.length === 0) errors.push('nodes must be a non-empty array');
  if (!workflow.connections || typeof workflow.connections !== 'object' || Array.isArray(workflow.connections)) {
    errors.push('connections must be an object');
  }
  const nodeNames = new Set();
  let hasTrigger = false;
  for (const node of workflow.nodes ?? []) {
    if (!node || typeof node !== 'object') {
      errors.push('node must be an object');
      continue;
    }
    for (const key of ['id', 'name', 'type', 'typeVersion', 'position', 'parameters']) {
      if (node[key] === undefined) errors.push(`node ${node.name ?? '(unnamed)'} is missing ${key}`);
    }
    if (node.name) nodeNames.add(node.name);
    if (typeof node.type === 'string' && node.type.toLowerCase().includes('trigger')) hasTrigger = true;
    if (!Array.isArray(node.position) || node.position.length !== 2) {
      errors.push(`node ${node.name ?? '(unnamed)'} position must be [x, y]`);
    }
    const source = String(node.notes ?? '').match(SOURCE);
    if (source) {
      if (source[1].includes('..')) errors.push(`node ${node.name} has an unsafe @source path`);
    }
    for (const match of JSON.stringify(node.parameters ?? {}).matchAll(PLACEHOLDER)) {
      errors.push(...placeholderError(node.name, match[1], match[2]));
    }
    for (const match of JSON.stringify(node.credentials ?? {}).matchAll(PLACEHOLDER)) {
      errors.push(...placeholderError(node.name, match[1], match[2]));
    }
  }
  if (workflow.name?.startsWith('health-') && !hasTrigger) {
    errors.push('health workflows need a trigger');
  }
  for (const [from, outputs] of Object.entries(workflow.connections ?? {})) {
    if (!nodeNames.has(from)) errors.push(`connection source ${from} is not a node`);
    const mains = outputs?.main;
    if (!Array.isArray(mains)) {
      errors.push(`connection ${from} is missing main`);
      continue;
    }
    for (const port of mains) {
      if (!Array.isArray(port)) continue;
      for (const link of port) {
        if (!nodeNames.has(link?.node)) errors.push(`connection ${from} points at missing node ${link?.node}`);
      }
    }
  }
  return errors;
}

function placeholderError(nodeName, kind, token) {
  if (kind === 'cred' && !/^[a-z0-9_-]+$/.test(token)) {
    return [`node ${nodeName} has invalid credential placeholder {{cred:${token}}}`];
  }
  if (kind === 'env' && !/^[A-Z0-9_]+$/.test(token)) {
    return [`node ${nodeName} has invalid env placeholder {{env:${token}}}`];
  }
  if (kind === 'workflow' && !/^[a-z0-9-]+$/.test(token)) {
    return [`node ${nodeName} has invalid workflow placeholder {{workflow:${token}}}`];
  }
  return [];
}

/**
 * @param {object} workflow
 */
export function nodeTypes(workflow) {
  return [...new Set((workflow.nodes ?? []).map((node) => node.type).filter(Boolean))].sort();
}

export function mcpInstructions(types) {
  const lines = [
    'Validate node parameters with n8n-mcp before trusting a push:',
    '  get_node({ nodeType, detail: "standard" })',
    '  validate_node({ nodeType, config, mode: "full", profile: "runtime" })',
    '  validate_workflow({ workflow, options: { profile: "runtime" } })',
    'Node types in /workflows:',
  ];
  for (const type of types) lines.push(`  - ${type}`);
  if (!types.length) lines.push('  (none)');
  return lines.join('\n');
}

/**
 * @param {{ request: Function }} client
 */
export async function listAll(client, resourcePath) {
  const all = [];
  let cursor;
  const seen = new Set();
  for (let page = 0; page < 50; page += 1) {
    const params = new URLSearchParams({ limit: '100' });
    if (cursor) params.set('cursor', cursor);
    const body = await client.request('GET', `${resourcePath}?${params}`);
    const data = Array.isArray(body) ? body : (body?.data ?? []);
    all.push(...data);
    const next = body?.nextCursor;
    if (!next || seen.has(next)) break;
    seen.add(next);
    cursor = next;
  }
  return all;
}

export function formatList(workflows, credentials) {
  const lines = ['Workflows', 'id\tname'];
  for (const workflow of workflows) lines.push(`${workflow.id}\t${workflow.name}`);
  lines.push('', 'Credentials', 'id\tname\ttype');
  for (const credential of credentials) {
    lines.push(`${credential.id}\t${credential.name}\t${credential.type}`);
  }
  return lines.join('\n');
}

/**
 * @param {object} options
 */
export async function pushAll(options) {
  const { client, root, env, credentialConfig, files } = options;
  const liveCredentials = await listAll(client, '/credentials');
  const liveWorkflows = await listAll(client, '/workflows');
  const credentialMap = new Map();
  const skipped = [];
  const failures = [];
  const pushed = [];
  const prepared = [];

  for (const item of files) {
    if (!item.workflow) {
      failures.push(`${item.file}: invalid JSON`);
      continue;
    }
    const keys = credentialKeys(item.workflow);
    if (keys.includes('qbtime') && !resolveCredential('qbtime', credentialConfig, liveCredentials)) {
      skipped.push({
        name: item.workflow.name,
        reason: 'No QuickBooks Time credential in n8n. QBO (quickBooksOAuth2Api) and QuickBooks Time are separate APIs. Left this workflow unpushed.',
      });
      continue;
    }
    prepared.push(item);
  }

  const ordered = pushOrder(prepared.map((item) => item.workflow));
  const byName = new Map(prepared.map((item) => [item.workflow.name, item]));
  const workflowIds = new Map(liveWorkflows.map((workflow) => [workflow.name, workflow.id]));

  for (const workflow of ordered) {
    const item = byName.get(workflow.name);
    try {
      for (const key of credentialKeys(workflow)) {
        if (credentialMap.has(key)) continue;
        const live = resolveCredential(key, credentialConfig, liveCredentials);
        if (!live) throw new Error(`no n8n credential for {{cred:${key}}}`);
        if (key === 'qbtime' && !isQuickBooksTimeCredential(live)) {
          throw new Error(`{{cred:qbtime}} resolved to ${live.name} (${live.type}), which is not a QuickBooks Time credential`);
        }
        credentialMap.set(key, live);
      }
      const injected = await injectSources(workflow, root);
      const { workflow: resolved, missing } = resolveForPush(injected, {
        env,
        credentials: credentialMap,
        workflowIds,
      });
      const unresolved = [...new Set(missing)];
      if (unresolved.length) throw new Error(`unresolved placeholders: ${unresolved.join(', ')}`);
      const body = toApiBody(resolved);
      if (body.active === true) throw new Error('refusing to activate');
      const sameName = liveWorkflows.filter((live) => live.name === workflow.name);
      if (sameName.length > 1) throw new Error(`more than one n8n workflow is named ${workflow.name}`);
      let saved;
      if (sameName.length === 1) {
        saved = await writeWorkflow(client, 'PUT', `/workflows/${encodeURIComponent(sameName[0].id)}`, body);
      } else {
        saved = await writeWorkflow(client, 'POST', '/workflows', body);
      }
      const savedWorkflow = saved?.data?.id ? saved.data : saved;
      const id = savedWorkflow?.id ?? sameName[0]?.id;
      if (!id) throw new Error('n8n did not return a workflow id');
      await ensureTag(client, id, savedWorkflow);
      workflowIds.set(workflow.name, id);
      const listed = liveWorkflows.find((live) => live.name === workflow.name);
      if (listed) listed.id = id;
      else liveWorkflows.push({ id, name: workflow.name });
      pushed.push({ name: workflow.name, id, action: sameName.length ? 'updated' : 'created' });
    } catch (error) {
      failures.push(`${workflow.name}: ${error.message}`);
    }
  }

  return { pushed, skipped, failures, liveCredentials };
}

function credentialKeys(workflow) {
  const keys = new Set();
  const text = JSON.stringify({ nodes: workflow.nodes });
  for (const match of text.matchAll(/\{\{cred:([a-z0-9_-]+)\}\}/g)) keys.add(match[1]);
  return [...keys];
}

async function writeWorkflow(client, method, resourcePath, body) {
  const attempt = structuredClone(body);
  let lastError;
  for (let tryNumber = 0; tryNumber < 8; tryNumber += 1) {
    try {
      if (method === 'PUT') {
        try {
          return await client.request('PUT', resourcePath, attempt);
        } catch (error) {
          if (error.status !== 405) throw error;
          return await client.request('PATCH', resourcePath, attempt);
        }
      }
      return await client.request('POST', resourcePath, attempt);
    } catch (error) {
      lastError = error;
      const message = JSON.stringify(error.body ?? error.message);
      const rejected = Object.keys(attempt.settings ?? {}).find((key) => key !== 'executionOrder' && message.includes(key));
      if (error.status === 400 && rejected) {
        delete attempt.settings[rejected];
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

async function ensureTag(client, workflowId, saved) {
  let current = saved;
  if (!Array.isArray(current?.tags)) {
    const full = await client.request('GET', `/workflows/${encodeURIComponent(workflowId)}`);
    current = full?.data?.id ? full.data : full;
  }
  const tags = await listAll(client, '/tags');
  let tag = tags.find((item) => item.name === REPO_TAG);
  if (!tag) tag = await client.request('POST', '/tags', { name: REPO_TAG });
  const tagId = tag?.id ?? tag?.data?.id;
  if (!tagId) throw new Error('n8n did not return the repo-managed tag id');
  const existing = (current?.tags ?? []).map((item) => item.id).filter(Boolean);
  const ids = [...new Set([...existing, tagId])];
  await client.request(
    'PUT',
    `/workflows/${encodeURIComponent(workflowId)}/tags`,
    ids.map((id) => ({ id })),
  );
}

/**
 * @param {{ request: Function }} client
 */
export function createClient(baseUrl, apiKey, fetchImpl = globalThis.fetch) {
  return {
    async request(method, resourcePath, body) {
      const response = await fetchImpl(`${baseUrl}${resourcePath}`, {
        method,
        headers: {
          'X-N8N-API-KEY': apiKey,
          accept: 'application/json',
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await response.text();
      let parsed = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
      }
      if (!response.ok) {
        const detail = typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
        const error = new Error(`${method} ${resourcePath} failed (${response.status}): ${detail}`);
        error.status = response.status;
        error.body = parsed;
        throw error;
      }
      return parsed;
    },
  };
}
