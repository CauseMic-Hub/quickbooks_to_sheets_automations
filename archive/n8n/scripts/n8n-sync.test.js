import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  injectSources,
  isQuickBooksTimeCredential,
  pushAll,
  pushOrder,
  resolveCredential,
  resolveForPush,
  restorePlaceholders,
  stripVolatile,
  toApiBody,
  validateWorkflow,
} from './n8n-sync.js';

const root = fileURLToPath(new URL('..', import.meta.url));

function node(name, extra = {}) {
  return {
    id: name,
    name,
    type: 'n8n-nodes-base.set',
    typeVersion: 3.4,
    position: [0, 0],
    parameters: {},
    ...extra,
  };
}

describe('n8n sync', () => {
  it('strips volatile fields and keeps the workflow body', () => {
    const stripped = stripVolatile({
      id: '1',
      name: 'health-qbo',
      active: true,
      pinData: { Manual: [{ json: {} }] },
      versionId: 'abc',
      activeVersionId: 'def',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-02',
      meta: { instanceId: 'inst' },
      nodes: [node('Manual', { notes: 'keep' })],
      connections: {},
      settings: { executionOrder: 'v1', callerPolicy: 'workflowsFromSameOwner' },
      tags: [{ id: 't1', name: 'repo-managed', createdAt: '2026-01-01', updatedAt: '2026-01-02' }],
    });
    assert.equal(stripped.id, undefined);
    assert.equal(stripped.active, undefined);
    assert.equal(stripped.pinData, undefined);
    assert.equal(stripped.versionId, undefined);
    assert.equal(stripped.createdAt, undefined);
    assert.deepEqual(stripped.tags, ['repo-managed']);
    assert.equal(stripped.settings.callerPolicy, 'workflowsFromSameOwner');
    assert.equal(stripped.nodes[0].notes, 'keep');
  });

  it('clears injected code on pull when notes point at a transform', () => {
    const stripped = stripVolatile({
      name: 'lib-cash',
      nodes: [
        node('Code', {
          type: 'n8n-nodes-base.code',
          notes: 'load @source src/transforms/cash-flow.js',
          parameters: { jsCode: 'module.exports = 1;' },
        }),
      ],
      connections: {},
    });
    assert.equal(stripped.nodes[0].parameters.jsCode, '');
  });

  it('pushes lib workflows before callers', () => {
    const lib = { name: 'lib-qbo-fetch', nodes: [node('Fetch')] };
    const other = { name: 'lib-sheets-write', nodes: [node('Write')] };
    const recipe = {
      name: 'recipe-cash-flow',
      nodes: [
        node('Run', {
          type: 'n8n-nodes-base.executeWorkflow',
          parameters: { workflowId: { value: '{{workflow:lib-qbo-fetch}}' } },
        }),
      ],
    };
    const health = { name: 'health-qbo', nodes: [node('Manual')] };
    const names = pushOrder([recipe, health, other, lib]).map((workflow) => workflow.name);
    assert.deepEqual(names, ['lib-qbo-fetch', 'lib-sheets-write', 'health-qbo', 'recipe-cash-flow']);
  });

  it('resolves credential, env, and workflow placeholders without activating', () => {
    const { workflow, missing } = resolveForPush(
      {
        name: 'health-sheets',
        nodes: [
          node('Append', {
            parameters: {
              authentication: 'oAuth2',
              documentId: { value: '={{env:HUB_SPREADSHEET_ID}}' },
            },
            credentials: { googleSheetsOAuth2Api: { id: '{{cred:sheets}}', name: 'placeholder' } },
          }),
          node('Call', {
            type: 'n8n-nodes-base.executeWorkflow',
            parameters: {
              source: 'database',
              workflowId: { __rl: true, mode: 'id', value: '{{workflow:lib-qbo-fetch}}' },
            },
          }),
        ],
      },
      {
        env: { HUB_SPREADSHEET_ID: 'hub-id' },
        credentials: new Map([['sheets', { id: 'cred-9', name: 'Google Sheets hub', type: 'googleSheetsOAuth2Api' }]]),
        workflowIds: new Map([['lib-qbo-fetch', 'wf-2']]),
      },
    );
    assert.deepEqual(missing, []);
    assert.equal(workflow.nodes[0].parameters.documentId.value, 'hub-id');
    assert.equal(workflow.nodes[0].credentials.googleSheetsOAuth2Api.id, 'cred-9');
    assert.equal(workflow.nodes[1].parameters.workflowId.value, 'wf-2');
    const body = toApiBody(workflow);
    assert.equal(body.active, undefined);
    assert.equal(body.pinData, undefined);
  });

  it('points QuickBooks Time auth at the live credential type', () => {
    const { workflow } = resolveForPush(
      {
        name: 'health-qbtime',
        nodes: [
          node('Current user', {
            type: 'n8n-nodes-base.httpRequest',
            parameters: {
              authentication: 'genericCredentialType',
              genericAuthType: 'httpHeaderAuth',
              url: 'https://rest.tsheets.com/api/v1/current_user',
            },
            credentials: { httpHeaderAuth: { id: '{{cred:qbtime}}', name: 'QuickBooks Time' } },
          }),
        ],
      },
      {
        env: {},
        credentials: new Map([['qbtime', { id: 'time-1', name: 'QuickBooks Time', type: 'oAuth2Api' }]]),
        workflowIds: new Map(),
      },
    );
    assert.equal(workflow.nodes[0].parameters.genericAuthType, 'oAuth2Api');
    assert.equal(workflow.nodes[0].credentials.oAuth2Api.id, 'time-1');
    assert.equal(workflow.nodes[0].credentials.httpHeaderAuth, undefined);
  });

  it('treats QuickBooks Online OAuth as a different API from QuickBooks Time', () => {
    assert.equal(isQuickBooksTimeCredential({ name: 'QBO', type: 'quickBooksOAuth2Api' }), false);
    assert.equal(isQuickBooksTimeCredential({ name: 'QuickBooks Time', type: 'httpHeaderAuth' }), true);
    assert.equal(
      resolveCredential('qbtime', {}, [{ id: '1', name: 'QBO', type: 'quickBooksOAuth2Api' }]),
      null,
    );
  });

  it('injects transform source into a code node', async () => {
    const injected = await injectSources(
      {
        name: 'lib-cash',
        nodes: [
          node('Code', {
            type: 'n8n-nodes-base.code',
            notes: '@source src/transforms/cash-flow.js',
            parameters: { jsCode: '' },
          }),
        ],
      },
      root,
    );
    const source = await readFile(new URL('../src/transforms/cash-flow.js', import.meta.url), 'utf8');
    assert.equal(injected.nodes[0].parameters.jsCode, source);
  });

  it('restores placeholders from live ids', () => {
    const restored = restorePlaceholders(
      {
        id: 'wf',
        name: 'health-sheets',
        createdAt: '2026-01-01',
        nodes: [
          node('Append', {
            parameters: { documentId: { value: 'hub-id' } },
            credentials: { googleSheetsOAuth2Api: { id: 'cred-9', name: 'Google Sheets hub' } },
          }),
        ],
        connections: {},
        tags: [{ id: 't', name: 'repo-managed' }],
      },
      {
        env: { HUB_SPREADSHEET_ID: 'hub-id' },
        idToCredKey: new Map([['cred-9', 'sheets']]),
        idToWorkflowName: new Map(),
      },
    );
    assert.equal(restored.nodes[0].parameters.documentId.value, '={{env:HUB_SPREADSHEET_ID}}');
    assert.equal(restored.nodes[0].credentials.googleSheetsOAuth2Api.id, '{{cred:sheets}}');
    assert.equal(restored.createdAt, undefined);
  });

  it('rejects an active workflow and a forecast write is not this validator', () => {
    const errors = validateWorkflow(
      {
        name: 'health-qbo',
        active: true,
        nodes: [],
        connections: {},
      },
      'workflows/health/health-qbo.json',
    );
    assert.match(errors.join('\n'), /active must not be true/);
  });

  it('push creates by name, tags repo-managed, and never activates', async () => {
    const calls = [];
    const client = {
      async request(method, resourcePath, body) {
        calls.push({ method, resourcePath, body });
        if (resourcePath.startsWith('/credentials')) {
          return { data: [{ id: 'c1', name: 'QBO', type: 'quickBooksOAuth2Api' }] };
        }
        if (resourcePath.startsWith('/workflows?')) return { data: [] };
        if (resourcePath === '/workflows' && method === 'POST') return { id: 'new-1', name: body.name, tags: [] };
        if (method === 'GET' && resourcePath.startsWith('/workflows/')) return { id: 'new-1', tags: [] };
        if (resourcePath.startsWith('/tags')) {
          if (method === 'GET') return { data: [] };
          return { id: 'tag-1', name: 'repo-managed' };
        }
        if (resourcePath.endsWith('/tags') && method === 'PUT') return [{ id: 'tag-1' }];
        throw new Error(`unexpected ${method} ${resourcePath}`);
      },
    };
    const dir = await mkdtemp(path.join(tmpdir(), 'n8n-push-'));
    await mkdir(path.join(dir, 'src/transforms'), { recursive: true });
    await writeFile(path.join(dir, 'src/transforms/cash-flow.js'), 'return [{ json: { ok: true } }];\n');
    const result = await pushAll({
      client,
      root: dir,
      env: {},
      credentialConfig: { qbo: { n8nCredentialName: 'QBO' } },
      files: [
        {
          file: 'workflows/health/health-qbo.json',
          workflow: {
            name: 'health-qbo',
            nodes: [
              node('Code', {
                type: 'n8n-nodes-base.code',
                notes: '@source src/transforms/cash-flow.js',
                parameters: { jsCode: '' },
                credentials: { quickBooksOAuth2Api: { id: '{{cred:qbo}}', name: 'QBO' } },
              }),
            ],
            connections: {},
            settings: { executionOrder: 'v1' },
          },
        },
      ],
    });
    assert.deepEqual(result.failures, []);
    assert.equal(result.pushed[0].action, 'created');
    const post = calls.find((call) => call.method === 'POST' && call.resourcePath === '/workflows');
    assert.equal(post.body.active, undefined);
    assert.match(post.body.nodes[0].parameters.jsCode, /ok: true/);
    assert.equal(post.body.nodes[0].credentials.quickBooksOAuth2Api.id, 'c1');
    assert.equal(calls.some((call) => /activate|publish/.test(call.resourcePath)), false);
    const tag = calls.find((call) => call.method === 'PUT' && call.resourcePath.endsWith('/tags'));
    assert.deepEqual(tag.body, [{ id: 'tag-1' }]);
  });

  it('leaves health-qbtime unpushed when only a QBO credential exists', async () => {
    const calls = [];
    const client = {
      async request(method, resourcePath) {
        calls.push({ method, resourcePath });
        if (resourcePath.startsWith('/credentials')) {
          return { data: [{ id: 'c1', name: 'QBO', type: 'quickBooksOAuth2Api' }] };
        }
        if (resourcePath.startsWith('/workflows')) return { data: [] };
        throw new Error(`unexpected ${method} ${resourcePath}`);
      },
    };
    const result = await pushAll({
      client,
      root,
      env: {},
      credentialConfig: { qbtime: { n8nCredentialName: 'QuickBooks Time' } },
      files: [
        {
          file: 'workflows/health/health-qbtime.json',
          workflow: {
            name: 'health-qbtime',
            nodes: [
              node('Current user', {
                credentials: { httpHeaderAuth: { id: '{{cred:qbtime}}', name: 'QuickBooks Time' } },
              }),
            ],
            connections: {},
          },
        },
      ],
    });
    assert.equal(result.skipped.length, 1);
    assert.match(result.skipped[0].reason, /QuickBooks Time/);
    assert.equal(calls.some((call) => call.method === 'POST'), false);
  });
});
