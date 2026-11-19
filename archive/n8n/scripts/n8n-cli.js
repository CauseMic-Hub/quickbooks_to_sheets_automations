import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REPO_TAG,
  apiBase,
  createClient,
  formatList,
  listAll,
  loadEnvText,
  mcpInstructions,
  nodeTypes,
  readWorkflowFiles,
  restorePlaceholders,
  pushAll,
  stripVolatile,
  validateWorkflowFiles,
  workflowFile,
} from './n8n-sync.js';

const root = fileURLToPath(new URL('..', import.meta.url));

async function envFromFile() {
  let text;
  try {
    text = await readFile(path.join(root, '.env'), 'utf8');
  } catch {
    throw new Error('Missing .env. Copy .env.example and set N8N_API_URL and N8N_API_KEY.');
  }
  return { ...loadEnvText(text), ...process.env };
}

function clientFrom(env) {
  if (!env.N8N_API_URL || !env.N8N_API_KEY) {
    throw new Error('N8N_API_URL and N8N_API_KEY are required in .env');
  }
  return createClient(apiBase(env.N8N_API_URL), env.N8N_API_KEY);
}

async function credentialConfig() {
  try {
    return JSON.parse(await readFile(path.join(root, 'config/credentials.json'), 'utf8'));
  } catch {
    throw new Error('Missing config/credentials.json. Copy config/credentials.example.json and set n8n credential names.');
  }
}

async function list() {
  const client = clientFrom(await envFromFile());
  const [workflows, credentials] = await Promise.all([
    listAll(client, '/workflows'),
    listAll(client, '/credentials'),
  ]);
  console.log(formatList(workflows, credentials));
}

async function validate() {
  const loaded = await readWorkflowFiles(root);
  const errors = validateWorkflowFiles(loaded);
  const types = [...new Set(loaded.flatMap((item) => nodeTypes(item.workflow ?? {})))].sort();
  if (errors.length) {
    console.error(errors.join('\n'));
    console.error(`\n${mcpInstructions(types)}`);
    process.exit(1);
  }
  console.log(`workflows ok (${loaded.length})`);
  console.log(mcpInstructions(types));
}

async function pull() {
  const env = await envFromFile();
  const client = clientFrom(env);
  const [summaries, credentials, config] = await Promise.all([
    listAll(client, '/workflows'),
    listAll(client, '/credentials'),
    credentialConfig().catch(() => ({})),
  ]);
  const listedTags = summaries.some((workflow) => Array.isArray(workflow.tags));
  const candidates = listedTags ? summaries.filter((workflow) => tagged(workflow)) : summaries;
  const idToCredKey = new Map();
  for (const [key, entry] of Object.entries(config)) {
    const live = credentials.find((credential) => credential.name === entry?.n8nCredentialName);
    if (live) idToCredKey.set(String(live.id), key);
  }
  const idToWorkflowName = new Map(summaries.map((workflow) => [String(workflow.id), workflow.name]));
  const envPlaceholders = {};
  for (const key of ['HUB_SPREADSHEET_ID', 'FORECAST_SPREADSHEET_ID', 'QBO_REALM_ID']) {
    if (env[key]) envPlaceholders[key] = env[key];
  }
  let count = 0;
  for (const summary of candidates) {
    const full = await client.request('GET', `/workflows/${encodeURIComponent(summary.id)}`);
    const workflow = full?.data?.id ? full.data : full;
    if (!tagged(workflow)) continue;
    const restored = restorePlaceholders(workflow, {
      env: envPlaceholders,
      idToCredKey,
      idToWorkflowName,
    });
    const existing = (await readWorkflowFiles(root)).find((item) => item.workflow?.name === restored.name);
    const file = existing?.file ?? workflowFile(root, restored.name);
    await writeFile(file, `${JSON.stringify(restored, null, 2)}\n`);
    console.log(`pulled ${restored.name} -> ${path.relative(root, file)}`);
    count += 1;
  }
  if (!count) console.log(`no workflows tagged ${REPO_TAG}`);
}

async function push() {
  const env = await envFromFile();
  const client = clientFrom(env);
  const config = await credentialConfig();
  const loaded = await readWorkflowFiles(root);
  const errors = validateWorkflowFiles(loaded);
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exit(1);
  }
  const { pushed, skipped, failures, liveCredentials } = await pushAll({
    client,
    root,
    env,
    credentialConfig: config,
    files: loaded,
  });
  for (const item of pushed) console.log(`${item.action} ${item.name} (${item.id})`);
  for (const item of skipped) {
    console.log(`skipped ${item.name}: ${item.reason}`);
    console.log(formatList([], liveCredentials));
  }
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exit(1);
  }
}

function tagged(workflow) {
  return (workflow.tags ?? []).some((tag) => (typeof tag === 'string' ? tag : tag.name) === REPO_TAG);
}

const command = process.argv[2];
const commands = { list, pull, push, validate };
if (!commands[command]) {
  console.error('Usage: node scripts/n8n-cli.js list|pull|push|validate');
  process.exit(1);
}
try {
  await commands[command]();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
