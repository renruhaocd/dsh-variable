import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { SECTION_NAME, SECTION_ORDER } from '../index.js';
import { createHost } from './helpers/fake-host.mjs';

const SECRET = 'sk-do-not-leak-9f3a';
const savedGlobal = (host) => {
  const saved = JSON.parse(host.saved());
  return Array.isArray(saved) ? saved : saved.global.variables;
};

test('scenario 1: add, edit, delete and save variables', async () => {
  const host = createHost();

  const empty = await host.request('GET');
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.data.variables, []);

  const added = await host.request('POST', {
    variables: [
      { name: 'project_name', type: 'string', value: 'My App', description: 'the product', enabled: true },
      { name: 'retries', type: 'number', value: '3', description: '', enabled: true },
      { name: 'verbose', type: 'boolean', value: 'false', description: '', enabled: false },
    ],
  });
  assert.equal(added.status, 200);
  assert.equal(added.data.ok, true);
  assert.deepEqual(added.data.variables.map((item) => item.name), ['project_name', 'retries', 'verbose']);

  const stored = savedGlobal(host);
  assert.equal(stored.length, 3);
  assert.equal(stored[0].value, 'My App');

  const edited = await host.request('POST', {
    variables: [
      { name: 'project_name', type: 'string', value: 'Renamed App', description: 'the product', enabled: true },
      { name: 'verbose', type: 'boolean', value: 'true', description: '', enabled: true },
    ],
  });
  assert.equal(edited.data.ok, true);
  assert.deepEqual(edited.data.variables.map((item) => item.name), ['project_name', 'verbose']);

  const read = await host.request('GET');
  assert.deepEqual(read.data.variables, [
    { name: 'project_name', type: 'string', value: 'Renamed App', description: 'the product', enabled: true, masked: false },
    { name: 'verbose', type: 'boolean', value: 'true', description: '', enabled: true, masked: false },
  ]);
  assert.deepEqual(savedGlobal(host).map((item) => item.name), ['project_name', 'verbose']);

  host.dispose();
});

test('scenario 2: the configuration survives a restart', async () => {
  const host = createHost();
  await host.request('POST', {
    variables: [
      { name: 'project_name', type: 'string', value: 'My App', description: '', enabled: true },
      { name: 'api_token', type: 'secret', value: SECRET, description: '', enabled: true },
    ],
  });

  host.restart();

  const read = await host.request('GET');
  assert.equal(read.data.ok, true);
  assert.deepEqual(read.data.variables, [
    { name: 'project_name', type: 'string', value: 'My App', description: '', enabled: true, masked: false },
    { name: 'api_token', type: 'secret', value: null, description: '', enabled: true, masked: true },
  ]);
  assert.match(host.prompt(), /- project_name \(string\) = "My App"/);

  // A second application start reads the same persisted text.
  host.restart();
  const again = await host.request('GET');
  assert.deepEqual(again.data.variables, read.data.variables);
  host.dispose();
});

test('scenario 3: a model request receives the enabled variables', async () => {
  const host = createHost({
    config: {
      variables: JSON.stringify([
        { name: 'project_name', type: 'string', value: 'My App', description: 'the product', enabled: true },
        { name: 'retries', type: 'number', value: '3', description: '', enabled: true },
        { name: 'off', type: 'string', value: 'not sent', description: '', enabled: false },
      ]),
    },
  });

  const definition = host.section();
  assert.equal(definition.name, SECTION_NAME);
  assert.equal(definition.order, SECTION_ORDER);
  assert.equal(typeof definition.text, 'function');
  // A value that contains `{{…}}` must never reach prompt interpolation.
  assert.equal(definition.interpolate, false);

  const prompt = host.prompt();
  assert.match(prompt, /## Configured variables/);
  assert.match(prompt, /- project_name \(string\) = "My App"/);
  assert.match(prompt, / {2}description: the product/);
  assert.match(prompt, /- retries \(number\) = 3/);
  assert.doesNotMatch(prompt, /not sent/);
  host.dispose();
});

test('scenario 4: a saved change applies to the next request', async () => {
  const host = createHost({
    config: { variables: JSON.stringify([{ name: 'project_name', type: 'string', value: 'Old', description: '', enabled: true }]) },
  });
  assert.match(host.prompt(), /"Old"/);

  const saved = await host.request('POST', {
    variables: [{ name: 'project_name', type: 'string', value: 'New', description: '', enabled: true }],
  });
  assert.equal(saved.data.ok, true);

  const next = host.prompt();
  assert.match(next, /"New"/);
  assert.doesNotMatch(next, /"Old"/);

  // Disabling the only variable withdraws the section instead of sending stale text.
  await host.request('POST', {
    variables: [{ name: 'project_name', type: 'string', value: 'New', description: '', enabled: false }],
  });
  assert.equal(host.prompt(), '');
  host.dispose();
});

test('scenario 5a: a malformed stored configuration does not break the session', async () => {
  const host = createHost({ config: { variables: '{not json' } });

  const prompt = host.prompt();
  assert.match(prompt, /Variable configuration notice/);
  assert.match(prompt, /stored_invalid/);

  const read = await host.request('GET');
  assert.equal(read.data.ok, true);
  assert.deepEqual(read.data.variables, []);
  assert.equal(read.data.loadError.code, 'stored_invalid');

  // The page can still replace the broken configuration.
  const fixed = await host.request('POST', {
    variables: [{ name: 'project_name', type: 'string', value: 'My App', description: '', enabled: true }],
  });
  assert.equal(fixed.data.ok, true);
  assert.match(host.prompt(), /"My App"/);
  host.dispose();
});

test('scenario 5b: invalid entries are skipped and reported, valid ones still reach the model', async () => {
  const host = createHost({
    config: {
      variables: JSON.stringify([
        { name: 'good', type: 'string', value: 'kept', description: '', enabled: true },
        { name: 'bad', type: 'date', value: 'x', description: '', enabled: true },
        { name: 'empty', type: 'string', value: '', description: '', enabled: true },
      ]),
    },
  });

  const prompt = host.prompt();
  assert.match(prompt, /- good \(string\) = "kept"/);
  assert.match(prompt, /Variable configuration notice: 2 variable entries/);
  assert.match(prompt, /bad \(invalid_type\)/);
  assert.match(prompt, /empty \(empty_value\)/);

  const read = await host.request('GET');
  assert.deepEqual(read.data.variables.map((item) => item.name), ['good']);
  assert.deepEqual(read.data.issues.map((item) => item.code), ['invalid_type', 'empty_value']);
  host.dispose();
});

test('scenario 5c: an unreadable configuration yields a diagnostic, never a throw', async () => {
  const host = createHost({ entryThrows: true, config: { variables: '[]' } });

  const prompt = host.prompt();
  assert.match(prompt, /stored_unreadable/);

  const read = await host.request('GET');
  assert.equal(read.data.ok, true);
  assert.equal(read.data.loadError.code, 'stored_unreadable');
  host.dispose();
});

test('scenario 5d: an invalid submission is refused and nothing is persisted', async () => {
  const host = createHost({
    config: { variables: JSON.stringify([{ name: 'kept', type: 'string', value: 'v', description: '', enabled: true }]) },
  });

  const refused = await host.request('POST', {
    variables: [
      { name: 'kept', type: 'string', value: 'v', description: '', enabled: true },
      { name: 'kept', type: 'string', value: 'duplicate', description: '', enabled: true },
      { name: '1bad', type: 'string', value: 'v', description: '', enabled: true },
      { name: 'empty', type: 'string', value: '   ', description: '', enabled: true },
      { name: 'when', type: 'date', value: 'v', description: '', enabled: true },
      { name: 'count', type: 'number', value: 'many', description: '', enabled: true },
    ],
  });
  assert.equal(refused.status, 400);
  assert.equal(refused.data.ok, false);
  assert.equal(refused.data.code, 'VALIDATION_FAILED');
  assert.deepEqual(refused.data.errors.map((item) => item.code), [
    'duplicate_name', 'invalid_name', 'empty_value', 'invalid_type', 'invalid_number',
  ]);
  assert.deepEqual(refused.data.errors.map((item) => item.index), [1, 2, 3, 4, 5]);
  assert.equal(savedGlobal(host).length, 1);

  const malformed = await host.request('POST', '{not json');
  assert.equal(malformed.status, 400);
  assert.equal(malformed.data.code, 'BAD_REQUEST');

  const wrongShape = await host.request('POST', { variables: 'nope' });
  assert.equal(wrongShape.status, 400);
  host.dispose();
});

test('scenario 5e: a failing persistence keeps the session and the stored configuration', async () => {
  const host = createHost({
    persistError: new Error('Configuration entry is no longer available'),
    config: { variables: JSON.stringify([{ name: 'kept', type: 'string', value: 'v', description: '', enabled: true }]) },
  });

  const failed = await host.request('POST', {
    variables: [{ name: 'kept', type: 'string', value: 'changed', description: '', enabled: true }],
  });
  assert.equal(failed.status, 500);
  assert.equal(failed.data.code, 'PERSIST_FAILED');
  assert.match(failed.data.message, /保存失败/);
  assert.match(host.prompt(), /"v"/);
  assert.equal(savedGlobal(host)[0].value, 'v');
  host.dispose();
});

test('a secret reaches the model but never the browser or an error', async () => {
  const host = createHost();

  const saved = await host.request('POST', {
    variables: [{ name: 'api_token', type: 'secret', value: SECRET, description: '', enabled: true }],
  });
  assert.equal(saved.data.ok, true);
  assert.equal(saved.data.variables[0].value, null);
  assert.equal(saved.data.variables[0].masked, true);
  assert.doesNotMatch(JSON.stringify(saved.data), new RegExp(SECRET));

  const read = await host.request('GET');
  assert.doesNotMatch(JSON.stringify(read.data), new RegExp(SECRET));
  assert.match(host.prompt(), new RegExp(`- api_token \\(secret\\) = "${SECRET}"`));

  // An untouched secret saves with `value: null` and keeps its stored value.
  const kept = await host.request('POST', {
    variables: [
      { name: 'api_token', type: 'secret', value: null, description: '', enabled: true },
      { name: 'project_name', type: 'string', value: 'My App', description: '', enabled: true },
    ],
  });
  assert.equal(kept.data.ok, true);
  assert.equal(savedGlobal(host)[0].value, SECRET);

  // A refused write names rows and codes, never a value.
  const refused = await host.request('POST', {
    variables: [{ name: 'api_token', type: 'secret', value: SECRET }, { name: 'api_token', type: 'secret', value: SECRET }],
  });
  assert.equal(refused.status, 400);
  assert.doesNotMatch(JSON.stringify(refused.data), new RegExp(SECRET));
  host.dispose();
});

test('a stored secret is revealed by name on request only, while the list stays masked', async () => {
  const host = createHost({
    config: {
      variables: JSON.stringify([
        { name: 'api_token', type: 'secret', value: SECRET, description: '', enabled: true },
        { name: 'project_name', type: 'string', value: 'My App', description: '', enabled: true },
      ]),
    },
  });
  // The list never carries the value.
  const list = await host.request('GET');
  assert.doesNotMatch(JSON.stringify(list.data), new RegExp(SECRET));
  assert.equal(list.data.variables[0].masked, true);
  assert.equal(list.data.variables[0].value, null);

  // Opening a secret for editing asks for that one value.
  const revealed = await host.request('GET', undefined, `?reveal=${encodeURIComponent('api_token')}`);
  assert.equal(revealed.status, 200);
  assert.equal(revealed.data.ok, true);
  assert.equal(revealed.data.value, SECRET);

  // Only secrets can be revealed, and a miss does not echo a value.
  const plain = await host.request('GET', undefined, `?reveal=${encodeURIComponent('project_name')}`);
  assert.equal(plain.status, 404);
  assert.equal(plain.data.code, 'NOT_FOUND');
  const missing = await host.request('GET', undefined, `?reveal=${encodeURIComponent('nope')}`);
  assert.equal(missing.status, 404);
  assert.doesNotMatch(JSON.stringify(missing.data), new RegExp(SECRET));
  host.dispose();
});

test('the plugin stays useful when an optional service is missing', async () => {
  const noPrompt = createHost({ services: { systemPrompt: false } });
  assert.equal(noPrompt.prompt(), null);
  const saved = await noPrompt.request('POST', {
    variables: [{ name: 'a', type: 'string', value: 'v', description: '', enabled: true }],
  });
  assert.equal(saved.data.ok, true);
  noPrompt.dispose();

  const noConnection = createHost({
    services: { connection: false },
    config: { variables: JSON.stringify([{ name: 'a', type: 'string', value: 'v', description: '', enabled: true }]) },
  });
  assert.match(noConnection.prompt(), /- a \(string\) = "v"/);
  await assert.rejects(() => noConnection.request('GET'), /route is not registered/);
  noConnection.dispose();

  const noEditor = createHost({ services: { configEditor: false } });
  const refused = await noEditor.request('POST', {
    variables: [{ name: 'a', type: 'string', value: 'v', description: '', enabled: true }],
  });
  assert.equal(refused.status, 503);
  assert.equal(refused.data.code, 'PERSIST_UNAVAILABLE');
  noEditor.dispose();
});

test('saving restarts the plugin once and keeps the route available', async () => {
  const host = createHost();
  const saved = await host.request('POST', {
    variables: [{ name: 'a', type: 'string', value: 'v', description: '', enabled: true }],
  });
  assert.equal(saved.data.ok, true);
  assert.equal(host.state.restarts, 1);
  const read = await host.request('GET');
  assert.equal(read.data.variables.length, 1);
  host.dispose();
});

const v = (name, value, extra = {}) => ({
  name, type: 'string', value, description: '', enabled: true, ...extra,
});

function grouped({ globalEnabled = true, global = [], workspaces = [] }) {
  return JSON.stringify({
    version: 2,
    global: { enabled: globalEnabled, variables: global },
    workspaces,
  });
}

const WORKSPACES = [
  { id: 'alpha', title: 'Alpha Project', sessions: ['session-alpha'] },
  { id: 'beta', title: 'Beta Project', sessions: ['session-beta'] },
  { id: 'unused', title: 'Unused Project', sessions: [] },
];

const session = (id, extra = {}) => ({ id, header: { id, ...extra } });

const GROUPED_PROMPT_CONFIG = grouped({
  global: [
    v('global_only', 'GLOBAL'),
    v('shared', 'from-global'),
    v('global_off', 'HIDDEN', { enabled: false }),
  ],
  workspaces: [
    {
      workspaceId: 'alpha', name: 'Alpha Snapshot', enabled: true,
      variables: [
        v('alpha_only', 'ALPHA'),
        v('shared', 'from-alpha'),
        { name: 'alpha_token', type: 'secret', value: SECRET, description: '', enabled: true },
      ],
    },
    {
      workspaceId: 'beta', name: 'Beta Snapshot', enabled: true,
      variables: [v('beta_only', 'BETA')],
    },
  ],
});

test('a workspace session receives the default group and only its own group', async () => {
  const host = createHost({ config: { variables: GROUPED_PROMPT_CONFIG }, workspaces: WORKSPACES });
  const alpha = host.prompt({ session: session('session-alpha') });
  assert.match(alpha, /- global_only \(string\) = "GLOBAL"/);
  assert.match(alpha, /- alpha_only \(string\) = "ALPHA"/);
  assert.match(alpha, /- shared \(string\) = "from-alpha"/);
  assert.match(alpha, new RegExp(`- alpha_token \\(secret\\) = "${SECRET}"`));
  assert.doesNotMatch(alpha, /from-global/);
  assert.doesNotMatch(alpha, /beta_only|"BETA"|global_off|"HIDDEN"/);

  const beta = host.prompt({ session: session('session-beta') });
  assert.match(beta, /- global_only \(string\) = "GLOBAL"/);
  assert.match(beta, /- shared \(string\) = "from-global"/);
  assert.match(beta, /- beta_only \(string\) = "BETA"/);
  assert.doesNotMatch(beta, /alpha_only|"ALPHA"/);

  const ungrouped = host.prompt({ session: session('not-in-a-workspace') });
  assert.match(ungrouped, /- shared \(string\) = "from-global"/);
  assert.doesNotMatch(ungrouped, /alpha_only|beta_only|alpha_token/);
  assert.doesNotMatch(host.prompt(), /alpha_only|beta_only/);
  host.dispose();
});

test('a child session inherits its parent workspace group', async () => {
  const host = createHost({
    config: { variables: GROUPED_PROMPT_CONFIG },
    workspaces: [{ id: 'alpha', title: 'Alpha Project', sessions: ['root'] }],
    sessions: [{ id: 'root' }, { id: 'child', parentSession: 'root' }],
  });
  const child = host.prompt({ session: session('child', { parentSession: 'root' }) });
  assert.match(child, /- alpha_only \(string\) = "ALPHA"/);
  assert.match(child, /- shared \(string\) = "from-alpha"/);
  assert.doesNotMatch(child, /beta_only/);
  host.dispose();
});

test('group and variable switches are independent, and group switch wins', async () => {
  const host = createHost({ config: { variables: GROUPED_PROMPT_CONFIG }, workspaces: WORKSPACES });
  const initial = await host.request('GET');
  const groups = initial.data.groups;
  const alpha = groups.find((group) => group.workspaceId === 'alpha');
  assert.equal(alpha.name, 'Alpha Project', 'the live workspace title names the group');
  assert.equal(alpha.available, true);
  alpha.enabled = false;
  const saved = await host.request('POST', { groups });
  assert.equal(saved.data.ok, true);

  const alphaPrompt = host.prompt({ session: session('session-alpha') });
  assert.match(alphaPrompt, /- global_only \(string\) = "GLOBAL"/);
  assert.match(alphaPrompt, /- shared \(string\) = "from-global"/);
  assert.doesNotMatch(alphaPrompt, /alpha_only|alpha_token|from-alpha/);
  const stored = JSON.parse(host.saved());
  const storedAlpha = stored.workspaces.find((group) => group.workspaceId === 'alpha');
  assert.equal(storedAlpha.enabled, false);
  assert.deepEqual(storedAlpha.variables.map((item) => item.enabled), [true, true, true],
    'disabling the group leaves every variable switch unchanged');

  // Re-enabling the group restores its previously enabled variables.
  const current = (await host.request('GET')).data.groups;
  current.find((group) => group.workspaceId === 'alpha').enabled = true;
  current.find((group) => group.kind === 'global').enabled = false;
  await host.request('POST', { groups: current });
  const workspaceOnly = host.prompt({ session: session('session-alpha') });
  assert.doesNotMatch(workspaceOnly, /global_only|shared \(string\) = "from-global"/);
  assert.match(workspaceOnly, /- alpha_only \(string\) = "ALPHA"/);
  assert.match(workspaceOnly, /- shared \(string\) = "from-alpha"/);
  assert.match(workspaceOnly, /alpha_token/);
  host.dispose();
});

test('a disabled workspace variable does not hide the default variable of the same name', async () => {
  const host = createHost({
    config: {
      variables: grouped({
        global: [v('shared', 'from-global')],
        workspaces: [{
          workspaceId: 'alpha', name: 'Alpha', enabled: true,
          variables: [v('shared', 'from-alpha', { enabled: false }), v('alpha_only', 'A')],
        }],
      }),
    },
    workspaces: WORKSPACES,
  });
  const prompt = host.prompt({ session: session('session-alpha') });
  assert.match(prompt, /- shared \(string\) = "from-global"/);
  assert.match(prompt, /- alpha_only \(string\) = "A"/);
  assert.doesNotMatch(prompt, /from-alpha/);
  host.dispose();
});

test('a missing workspace group is retained, marked unavailable and never injected', async () => {
  const config = grouped({
    global: [v('g', 'G')],
    workspaces: [
      { workspaceId: 'alpha', name: 'Old Name', enabled: true, variables: [v('a', 'A')] },
      { workspaceId: 'gone', name: 'Gone Project', enabled: true, variables: [v('gone_var', 'GONE')] },
    ],
  });
  const host = createHost({ config: { variables: config }, workspaces: WORKSPACES });
  const read = await host.request('GET');
  const missing = read.data.groups.find((group) => group.workspaceId === 'gone');
  assert.equal(missing.available, false);
  assert.equal(missing.name, 'Gone Project');
  assert.equal(missing.enabled, true);
  assert.equal(missing.variables[0].name, 'gone_var');

  const saved = await host.request('POST', { groups: read.data.groups });
  assert.equal(saved.data.ok, true);
  const stored = JSON.parse(host.saved());
  assert.ok(stored.workspaces.some((group) => group.workspaceId === 'gone' && group.name === 'Gone Project'));
  assert.doesNotMatch(host.prompt({ session: session('any') }), /gone_var|"GONE"/);
  host.dispose();
});

test('workspace and group diagnostics from another workspace never reach a session', () => {
  const host = createHost({
    config: {
      variables: grouped({
        global: [v('good', 'G')],
        workspaces: [
          { workspaceId: 'alpha', name: 'Alpha', enabled: true, variables: [v('a_good', 'A')] },
          {
            workspaceId: 'beta', name: 'Beta', enabled: true,
            variables: [{ name: 'beta_bad', type: 'date', value: 'x', description: '', enabled: true }],
          },
        ],
      }),
    },
    workspaces: WORKSPACES,
  });
  const alpha = host.prompt({ session: session('session-alpha') });
  assert.match(alpha, /a_good/);
  assert.doesNotMatch(alpha, /beta_bad|invalid_type/);
  const beta = host.prompt({ session: session('session-beta') });
  assert.match(beta, /Variable configuration notice/);
  assert.match(beta, /beta_bad \(invalid_type\)/);
  host.dispose();
});

test('the legacy variables POST updates only the default group and preserves workspace groups', async () => {
  const host = createHost({ config: { variables: GROUPED_PROMPT_CONFIG }, workspaces: WORKSPACES });
  const saved = await host.request('POST', {
    variables: [v('global_only', 'UPDATED'), v('shared', 'new-global')],
  });
  assert.equal(saved.data.ok, true);
  const stored = JSON.parse(host.saved());
  assert.deepEqual(stored.global.variables.map((item) => item.value), ['UPDATED', 'new-global']);
  assert.equal(stored.workspaces.length, 2);
  assert.equal(stored.workspaces[0].variables[0].value, 'ALPHA');
  host.dispose();
});

test('reveals are scoped to a group when the same secret name exists in several groups', async () => {
  const host = createHost({
    config: {
      variables: grouped({
        global: [{ name: 'token', type: 'secret', value: 'global-secret', description: '', enabled: true }],
        workspaces: [
          {
            workspaceId: 'alpha', name: 'Alpha', enabled: true,
            variables: [{ name: 'token', type: 'secret', value: 'alpha-secret', description: '', enabled: true }],
          },
          {
            workspaceId: 'beta', name: 'Beta', enabled: true,
            variables: [{ name: 'token', type: 'secret', value: 'beta-secret', description: '', enabled: true }],
          },
        ],
      }),
    },
    workspaces: WORKSPACES,
  });
  assert.equal((await host.request('GET', undefined, '?reveal=token')).data.value, 'global-secret');
  assert.equal((await host.request('GET', undefined, '?reveal=token&group=ws%3Aalpha')).data.value, 'alpha-secret');
  assert.equal((await host.request('GET', undefined, '?reveal=token&group=ws%3Abeta')).data.value, 'beta-secret');
  assert.equal((await host.request('GET', undefined, '?reveal=token&group=ws%3Anope')).status, 404);
  const list = await host.request('GET');
  assert.doesNotMatch(JSON.stringify(list.data), /global-secret|alpha-secret|beta-secret/);
  host.dispose();
});

test('export includes every group, switch and secret plaintext while the normal list stays masked', async () => {
  const host = createHost({ config: { variables: GROUPED_PROMPT_CONFIG }, workspaces: WORKSPACES });
  const list = await host.request('GET');
  assert.doesNotMatch(JSON.stringify(list.data), new RegExp(SECRET));
  const exported = await host.export();
  assert.equal(exported.status, 200);
  assert.equal(exported.data.format, 'dsh-variable');
  assert.equal(exported.data.version, 2);
  assert.match(exported.data.exportedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(exported.data.global.variables[0].value, 'GLOBAL');
  assert.equal(exported.data.workspaces.length, 2);
  assert.equal(exported.data.workspaces[0].name, 'Alpha Project');
  assert.equal(exported.data.workspaces[0].variables[2].value, SECRET);
  assert.equal(exported.data.workspaces[1].enabled, true);
  host.dispose();
});

test('export writes the chosen filename into the directory returned by the native picker', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-variable-host-export-'));
  const host = createHost({
    config: { variables: GROUPED_PROMPT_CONFIG },
    workspaces: WORKSPACES,
    exportDirectory: directory,
  });
  try {
    const written = await host.exportToDirectory('my-variables');
    assert.equal(written.status, 200);
    assert.equal(written.data.ok, true);
    assert.equal(written.data.cancelled, false);
    assert.equal(written.data.filename, 'my-variables.json');
    const target = path.join(directory, 'my-variables.json');
    assert.equal(written.data.path, target);
    assert.equal(fs.existsSync(target), true);
    const document = JSON.parse(fs.readFileSync(target, 'utf8'));
    assert.equal(document.format, 'dsh-variable');
    assert.equal(document.global.variables[0].value, 'GLOBAL');
    assert.equal(document.workspaces[0].variables[2].value, SECRET);
    assert.doesNotMatch(JSON.stringify(written.data), new RegExp(SECRET));

    const again = await host.exportToDirectory('my-variables.json');
    assert.equal(again.status, 409);
    assert.equal(again.data.code, 'FILE_EXISTS');
    assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).global.variables[0].value, 'GLOBAL');

    const invalid = await host.exportToDirectory('../escape.json');
    assert.equal(invalid.status, 400);
    assert.equal(invalid.data.code, 'INVALID_FILENAME');
    assert.deepEqual(fs.readdirSync(directory), ['my-variables.json']);
    assert.equal(host.state.restarts, 0);
  } finally {
    host.dispose();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('export reports a cancelled directory choice and flags an unavailable native picker', async () => {
  const cancelled = createHost({
    config: { variables: GROUPED_PROMPT_CONFIG },
    workspaces: WORKSPACES,
    exportDirectory: null,
  });
  const result = await cancelled.exportToDirectory('variables.json');
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, { ok: true, cancelled: true });
  cancelled.dispose();

  const unavailable = createHost({
    config: { variables: GROUPED_PROMPT_CONFIG },
    workspaces: WORKSPACES,
    services: { directoryPicker: false },
  });
  const refused = await unavailable.exportToDirectory('variables.json');
  assert.equal(refused.status, 503);
  assert.equal(refused.data.code, 'PICKER_UNAVAILABLE');
  const download = await unavailable.export();
  assert.equal(download.status, 200);
  assert.equal(download.data.format, 'dsh-variable');
  assert.equal(download.data.workspaces[0].variables[2].value, SECRET);
  unavailable.dispose();
});

test('merge import keeps existing groups, updates matching variables and appends new ones', async () => {
  const source = createHost({ config: { variables: GROUPED_PROMPT_CONFIG }, workspaces: WORKSPACES });
  const exported = await source.export();
  source.dispose();

  const target = createHost({
    config: {
      variables: grouped({
        global: [v('kept', 'KEEP'), v('shared', 'old-global'), v('global_only', 'OLD')],
        workspaces: [
          {
            workspaceId: 'alpha', name: 'Alpha Snapshot', enabled: false,
            variables: [v('local_only', 'LOCAL'), v('shared', 'old-alpha')],
          },
          {
            workspaceId: 'local', name: 'Local Project', enabled: false,
            variables: [v('local_var', 'LV')],
          },
        ],
      }),
    },
    workspaces: [
      { id: 'alpha', title: 'Renamed Alpha', sessions: ['session-alpha'] },
      { id: 'beta', title: 'Beta Local', sessions: ['session-beta'] },
    ],
  });
  const imported = await target.import(exported.text);
  assert.equal(imported.status, 200);
  assert.equal(imported.data.ok, true);
  const alpha = imported.data.groups.find((group) => group.workspaceId === 'alpha');
  assert.equal(alpha.name, 'Renamed Alpha');
  assert.equal(alpha.enabled, true);
  const stored = JSON.parse(target.saved());
  assert.deepEqual(stored.global.variables.map((item) => item.name), ['kept', 'shared', 'global_only', 'global_off']);
  assert.equal(stored.global.variables[0].value, 'KEEP');
  assert.equal(stored.global.variables[1].value, 'from-global');
  assert.equal(stored.global.variables[2].value, 'GLOBAL');
  assert.equal(stored.global.variables[3].enabled, false);
  assert.deepEqual(stored.workspaces.map((group) => group.workspaceId), ['alpha', 'local', 'beta']);
  const storedAlpha = stored.workspaces.find((group) => group.workspaceId === 'alpha');
  assert.equal(storedAlpha.enabled, true, 'the imported switch updates the matching group');
  assert.deepEqual(storedAlpha.variables.map((item) => item.name), ['local_only', 'shared', 'alpha_only', 'alpha_token']);
  assert.equal(storedAlpha.variables[0].value, 'LOCAL');
  assert.equal(storedAlpha.variables[1].value, 'from-alpha');
  assert.equal(storedAlpha.variables[3].value, SECRET);
  const local = stored.workspaces.find((group) => group.workspaceId === 'local');
  assert.equal(local.enabled, false);
  assert.equal(local.variables[0].value, 'LV', 'groups absent from the import file are preserved');
  const beta = stored.workspaces.find((group) => group.workspaceId === 'beta');
  assert.equal(beta.name, 'Beta Local');
  assert.equal(beta.variables[0].value, 'BETA');

  const prompt = target.prompt({ session: session('session-alpha') });
  assert.match(prompt, /- kept \(string\) = "KEEP"/);
  assert.match(prompt, /- global_only \(string\) = "GLOBAL"/);
  assert.match(prompt, /- alpha_only \(string\) = "ALPHA"/);
  assert.match(prompt, /- local_only \(string\) = "LOCAL"/);
  assert.match(prompt, /- shared \(string\) = "from-alpha"/);
  assert.doesNotMatch(prompt, /"OLD"|"old-alpha"|"old-global"|beta_only|local_var/);
  target.dispose();
});

test('merge import refuses to exceed a group limit and keeps the stored configuration', async () => {
  const many = Array.from({ length: 100 }, (_, index) => v(`existing_${index}`, 'x'));
  const host = createHost({
    config: {
      variables: grouped({ global: many }),
    },
    workspaces: WORKSPACES,
  });
  const extra = (await createHost({
    config: { variables: grouped({ global: [v('one_more', 'y')] }) },
    workspaces: WORKSPACES,
  }).export()).text;
  const refused = await host.import(extra);
  assert.equal(refused.status, 400);
  assert.equal(refused.data.code, 'IMPORT_INVALID');
  assert.equal(refused.data.errors[0].code, 'too_many_variables');
  assert.equal(JSON.parse(host.saved()).global.variables.length, 100);
  assert.equal(JSON.parse(host.saved()).global.variables[0].name, 'existing_0');
  host.dispose();
});

test('an invalid import is refused without changing the stored configuration or echoing values', async () => {
  const host = createHost({
    config: { variables: JSON.stringify([v('kept', 'KEEP')]) },
    workspaces: WORKSPACES,
  });
  const malformed = await host.import('{not json');
  assert.equal(malformed.status, 400);
  assert.equal(malformed.data.code, 'IMPORT_INVALID');
  assert.equal(malformed.data.errors[0].code, 'invalid_json');
  assert.equal(JSON.parse(host.saved())[0].value, 'KEEP');

  const wrongFormat = await host.import(JSON.stringify({
    format: 'other', exportedAt: '', version: 2,
    global: { enabled: true, variables: [{ name: 'x', type: 'string', value: SECRET }] },
    workspaces: [],
  }));
  assert.equal(wrongFormat.status, 400);
  assert.equal(wrongFormat.data.errors[0].code, 'unsupported_format');
  assert.doesNotMatch(JSON.stringify(wrongFormat.data), new RegExp(SECRET));
  assert.equal(JSON.parse(host.saved())[0].value, 'KEEP');
  host.dispose();
});

test('grouped configuration still loads when workspace grouping services are absent', async () => {
  const host = createHost({
    config: { variables: GROUPED_PROMPT_CONFIG },
    services: { workspaceRegistry: false },
  });
  const read = await host.request('GET');
  assert.equal(read.data.ok, true);
  assert.deepEqual(read.data.workspaces, []);
  const alphaGroup = read.data.groups.find((group) => group.workspaceId === 'alpha');
  assert.equal(alphaGroup.available, false);
  assert.equal(alphaGroup.name, 'Alpha Snapshot');
  const prompt = host.prompt({ session: session('session-alpha') });
  assert.match(prompt, /- global_only \(string\) = "GLOBAL"/);
  assert.doesNotMatch(prompt, /alpha_only|alpha_token/);
  host.dispose();
});
