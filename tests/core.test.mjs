import assert from 'node:assert/strict';
import test from 'node:test';

import {
  LIMITS,
  VARIABLE_TYPES,
  buildExportDocument,
  emptyGlobalGroup,
  filterIssuesForWorkspace,
  maskForClient,
  mergeGroups,
  parseImportDocument,
  parseStoredConfig,
  parseStoredVariables,
  renderLoadFailure,
  renderPromptSection,
  selectInjectedEntries,
  serializeConfig,
  serializeVariables,
  validateEntry,
  validateGroups,
  validateList,
  workspaceGroupId,
} from '../core.js';

const SECRET = 'sk-do-not-leak-9f3a';

test('accepts a complete entry and normalizes it', () => {
  const result = validateEntry({
    name: '  project_name  ',
    type: 'string',
    value: '  My App  ',
    description: '  the product  ',
    enabled: false,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.entry, {
    name: 'project_name',
    type: 'string',
    value: 'My App',
    description: 'the product',
    enabled: false,
  });
});

test('enabled defaults to true and description to an empty string', () => {
  const result = validateEntry({ name: 'flag', type: 'boolean', value: 'TRUE' });
  assert.equal(result.ok, true);
  assert.equal(result.entry.enabled, true);
  assert.equal(result.entry.description, '');
  assert.equal(result.entry.value, 'true');
});

test('rejects invalid names', () => {
  for (const name of ['', '   ', '1abc', 'has space', 'bad$char', '中文']) {
    const result = validateEntry({ name, type: 'string', value: 'x' });
    assert.equal(result.ok, false, `name ${JSON.stringify(name)} must be rejected`);
    assert.equal(result.errors[0].code, 'invalid_name');
  }
  const long = validateEntry({ name: 'a'.repeat(LIMITS.nameMaxLength + 1), type: 'string', value: 'x' });
  assert.equal(long.ok, false);
  assert.equal(long.errors[0].code, 'name_too_long');
});

test('rejects an unsupported type and an empty value', () => {
  const type = validateEntry({ name: 'when', type: 'date', value: '2026-01-01' });
  assert.equal(type.ok, false);
  assert.equal(type.errors[0].code, 'invalid_type');

  for (const value of ['', '   ', null, undefined]) {
    const empty = validateEntry({ name: 'token', type: 'string', value });
    assert.equal(empty.ok, false);
    assert.equal(empty.errors[0].code, 'empty_value');
  }
});

test('validates number and boolean values', () => {
  assert.equal(validateEntry({ name: 'n', type: 'number', value: '-3.5e2' }).ok, true);
  assert.equal(validateEntry({ name: 'n', type: 'number', value: '12abc' }).errors[0].code, 'invalid_number');
  assert.equal(validateEntry({ name: 'n', type: 'number', value: 'Infinity' }).errors[0].code, 'invalid_number');
  assert.equal(validateEntry({ name: 'b', type: 'boolean', value: 'false' }).ok, true);
  assert.equal(validateEntry({ name: 'b', type: 'boolean', value: 'yes' }).errors[0].code, 'invalid_boolean');
});

test('enforces length and count limits', () => {
  const value = validateEntry({ name: 'v', type: 'string', value: 'x'.repeat(LIMITS.valueMaxLength + 1) });
  assert.equal(value.errors[0].code, 'value_too_long');
  const description = validateEntry({
    name: 'v', type: 'string', value: 'x', description: 'd'.repeat(LIMITS.descriptionMaxLength + 1),
  });
  assert.equal(description.errors[0].code, 'description_too_long');

  const many = Array.from({ length: LIMITS.maxVariables + 1 }, (_, index) => ({
    name: `v${index}`, type: 'string', value: 'x',
  }));
  const list = validateList(many);
  assert.equal(list.ok, false);
  assert.equal(list.errors[0].code, 'too_many_variables');
});

test('reports duplicate names with the row index', () => {
  const result = validateList([
    { name: 'token', type: 'string', value: 'a' },
    { name: 'other', type: 'string', value: 'b' },
    { name: 'token', type: 'string', value: 'c' },
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].code, 'duplicate_name');
  assert.equal(result.errors[0].index, 2);
  assert.equal(result.errors[0].name, 'token');
});

test('collects one error per invalid row', () => {
  const result = validateList([
    { name: 'ok', type: 'string', value: 'a' },
    { name: '', type: 'string', value: 'b' },
    { name: 'bad', type: 'date', value: 'c' },
    { name: 'empty', type: 'string', value: '' },
  ]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors.map((item) => item.code), ['invalid_name', 'invalid_type', 'empty_value']);
  assert.deepEqual(result.errors.map((item) => item.index), [1, 2, 3]);
});

test('a submitted secret without a value keeps the stored one', () => {
  const previous = [{ name: 'api_token', type: 'secret', value: SECRET, description: '', enabled: true }];
  const kept = validateList([{ name: 'api_token', type: 'secret', value: null, description: '', enabled: true }], { previous });
  assert.equal(kept.ok, true);
  assert.equal(kept.entries[0].value, SECRET);

  const renamed = validateList([{ name: 'other_token', type: 'secret', value: null }], { previous });
  assert.equal(renamed.ok, false);
  assert.equal(renamed.errors[0].code, 'empty_value');
});

test('stored text survives a serialize and parse round trip', () => {
  const entries = [
    { name: 'project_name', type: 'string', value: 'My App', description: 'product', enabled: true },
    { name: 'retries', type: 'number', value: '3', description: '', enabled: false },
    { name: 'api_token', type: 'secret', value: SECRET, description: '', enabled: true },
  ];
  const loaded = parseStoredVariables(serializeVariables(entries));
  assert.equal(loaded.loadError, null);
  assert.deepEqual(loaded.issues, []);
  assert.deepEqual(loaded.entries, entries);
});

test('parsing never throws and reports a malformed document', () => {
  for (const raw of ['{not json', '42', '"text"', '{"a":1}']) {
    const loaded = parseStoredVariables(raw);
    assert.deepEqual(loaded.entries, []);
    assert.equal(loaded.loadError?.code, 'stored_invalid');
  }
  const empty = parseStoredVariables(undefined);
  assert.deepEqual(empty.entries, []);
  assert.equal(empty.loadError, null);
});

test('parsing keeps valid entries and skips invalid ones', () => {
  const loaded = parseStoredVariables(JSON.stringify([
    { name: 'good', type: 'string', value: 'a' },
    { name: 'bad type', type: 'string', value: 'b' },
    { name: 'good', type: 'string', value: 'duplicate' },
    { name: 'empty', type: 'string', value: '' },
    { name: 'also_good', type: 'boolean', value: 'true' },
  ]));
  assert.equal(loaded.loadError, null);
  assert.deepEqual(loaded.entries.map((entry) => entry.name), ['good', 'also_good']);
  assert.deepEqual(loaded.issues.map((item) => item.code), ['invalid_name', 'duplicate_name', 'empty_value']);
});

test('an array stored by hand is accepted', () => {
  const loaded = parseStoredVariables([{ name: 'from_yaml', type: 'string', value: 'v' }]);
  assert.equal(loaded.loadError, null);
  assert.equal(loaded.entries.length, 1);
});

test('the prompt section lists enabled variables only', () => {
  const text = renderPromptSection([
    { name: 'project_name', type: 'string', value: 'My App', description: 'the product', enabled: true },
    { name: 'retries', type: 'number', value: '3', description: '', enabled: true },
    { name: 'verbose', type: 'boolean', value: 'false', description: '', enabled: true },
    { name: 'api_token', type: 'secret', value: SECRET, description: '', enabled: true },
    { name: 'disabled_one', type: 'string', value: 'hidden', description: '', enabled: false },
  ]);
  assert.match(text, /^## Configured variables/);
  assert.match(text, /- project_name \(string\) = "My App"/);
  assert.match(text, / {2}description: the product/);
  assert.match(text, /- retries \(number\) = 3/);
  assert.match(text, /- verbose \(boolean\) = false/);
  assert.match(text, new RegExp(`- api_token \\(secret\\) = "${SECRET}"`));
  assert.doesNotMatch(text, /disabled_one/);
  assert.doesNotMatch(text, /hidden/);
});

test('the prompt section is empty when nothing is enabled and nothing is wrong', () => {
  assert.equal(renderPromptSection([]), '');
  assert.equal(renderPromptSection([{ name: 'a', type: 'string', value: 'v', description: '', enabled: false }]), '');
});

test('the prompt section quotes strings so braces and line breaks stay literal', () => {
  const text = renderPromptSection([
    { name: 'template', type: 'string', value: '{{cwd}}\nsecond line', description: '', enabled: true },
  ]);
  assert.match(text, /- template \(string\) = "\{\{cwd\}\}\\nsecond line"/);
});

test('skipped entries are reported without their values', () => {
  const text = renderPromptSection(
    [{ name: 'good', type: 'string', value: 'a', description: '', enabled: true }],
    [
      { code: 'invalid_type', index: 1, name: 'bad_one', message: 'x', messageEn: 'x' },
      { code: 'empty_value', index: 2, name: '', message: 'y', messageEn: 'y' },
    ],
  );
  assert.match(text, /Variable configuration notice: 2 variable entries/);
  assert.match(text, /bad_one \(invalid_type\)/);
  assert.match(text, /#3 \(empty_value\)/);
});

test('no issue or diagnostic ever carries a value', () => {
  const result = validateList([
    { name: 'api_token', type: 'secret', value: SECRET },
    { name: 'api_token', type: 'secret', value: SECRET },
    { name: 'bad', type: 'number', value: SECRET },
    { name: 'empty', type: 'secret', value: '' },
  ]);
  assert.equal(result.ok, false);
  const serialized = JSON.stringify(result.errors);
  assert.doesNotMatch(serialized, new RegExp(SECRET));
  assert.doesNotMatch(renderPromptSection([], result.errors), new RegExp(SECRET));
  assert.doesNotMatch(renderLoadFailure(), new RegExp(SECRET));
});

test('secrets are masked before they reach the browser', () => {
  const masked = maskForClient([
    { name: 'api_token', type: 'secret', value: SECRET, description: '', enabled: true },
    { name: 'project_name', type: 'string', value: 'My App', description: '', enabled: true },
  ]);
  assert.equal(masked[0].value, null);
  assert.equal(masked[0].masked, true);
  assert.equal(masked[1].value, 'My App');
  assert.equal(masked[1].masked, false);
  assert.doesNotMatch(JSON.stringify(masked), new RegExp(SECRET));
});

test('the supported types are the documented four', () => {
  assert.deepEqual([...VARIABLE_TYPES], ['string', 'number', 'boolean', 'secret']);
});

const groupConfig = () => validateGroups([
  {
    id: 'global',
    kind: 'global',
    enabled: true,
    variables: [
      { name: 'region', type: 'string', value: 'global', description: '', enabled: true },
      { name: 'shared', type: 'string', value: 'from global', description: '', enabled: true },
    ],
  },
  {
    id: 'ws:alpha',
    kind: 'workspace',
    workspaceId: 'alpha',
    name: 'Alpha Project',
    enabled: true,
    variables: [
      { name: 'token', type: 'secret', value: SECRET, description: '', enabled: true },
      { name: 'shared', type: 'string', value: 'from alpha', description: '', enabled: true },
    ],
  },
  {
    id: 'ws:beta',
    kind: 'workspace',
    workspaceId: 'beta',
    name: 'Beta Project',
    enabled: false,
    variables: [{ name: 'beta_only', type: 'number', value: '7', description: '', enabled: true }],
  },
]).groups;

test('version 2 groups and their switches survive a serialize and parse round trip', () => {
  const groups = groupConfig();
  const saved = JSON.parse(serializeConfig(groups));
  assert.equal(saved.version, 2);
  assert.equal(saved.global.enabled, true);
  assert.equal(saved.workspaces.length, 2);
  assert.equal(saved.workspaces[0].workspaceId, 'alpha');
  assert.equal(saved.workspaces[0].name, 'Alpha Project');
  assert.equal(saved.workspaces[1].enabled, false);
  assert.equal(saved.workspaces[0].variables[0].value, SECRET);

  const loaded = parseStoredConfig(serializeConfig(groups));
  assert.equal(loaded.loadError, null);
  assert.deepEqual(loaded.issues, []);
  assert.deepEqual(loaded.groups, groups);
});

test('a legacy flat array loads into the default group without loss', () => {
  const legacy = JSON.stringify([
    { name: 'kept', type: 'string', value: 'v', description: '', enabled: true },
    { name: 'off', type: 'boolean', value: 'false', description: '', enabled: false },
  ]);
  const loaded = parseStoredConfig(legacy);
  assert.equal(loaded.loadError, null);
  assert.equal(loaded.groups.length, 1);
  assert.deepEqual(loaded.groups[0], {
    id: 'global',
    kind: 'global',
    enabled: true,
    variables: [
      { name: 'kept', type: 'string', value: 'v', description: '', enabled: true },
      { name: 'off', type: 'boolean', value: 'false', description: '', enabled: false },
    ],
  });
  assert.deepEqual(parseStoredConfig(undefined).groups, [emptyGlobalGroup()]);
});

test('group validation requires one default, one group per workspace and unique names inside a group', () => {
  const missingGlobal = validateGroups([{ kind: 'workspace', workspaceId: 'a', name: 'A', variables: [] }]);
  assert.equal(missingGlobal.ok, false);
  assert.ok(missingGlobal.errors.some((item) => item.code === 'missing_global'));

  const duplicateGlobal = validateGroups([
    { kind: 'global', variables: [] },
    { kind: 'global', variables: [] },
  ]);
  assert.equal(duplicateGlobal.ok, false);
  assert.ok(duplicateGlobal.errors.some((item) => item.code === 'duplicate_group' && item.groupId === 'global'));

  const duplicateWorkspace = validateGroups([
    { kind: 'global', variables: [] },
    { kind: 'workspace', workspaceId: 'a', name: 'One', variables: [] },
    { kind: 'workspace', workspaceId: 'a', name: 'Two', variables: [] },
  ]);
  assert.equal(duplicateWorkspace.ok, false);
  assert.ok(duplicateWorkspace.errors.some((item) => item.code === 'duplicate_group' && item.groupId === 'ws:a'));

  const sharedAcrossScopes = validateGroups([
    { kind: 'global', variables: [{ name: 'shared', type: 'string', value: 'global' }] },
    { kind: 'workspace', workspaceId: 'a', name: 'A', variables: [{ name: 'shared', type: 'string', value: 'a' }] },
    { kind: 'workspace', workspaceId: 'b', name: 'B', variables: [{ name: 'shared', type: 'string', value: 'b' }] },
  ]);
  assert.equal(sharedAcrossScopes.ok, true);
  assert.equal(sharedAcrossScopes.groups[1].variables[0].value, 'a');
  assert.equal(sharedAcrossScopes.groups[2].variables[0].value, 'b');

  const duplicateInGroup = validateGroups([
    { kind: 'global', variables: [] },
    {
      kind: 'workspace', workspaceId: 'a', name: 'A',
      variables: [
        { name: 'dup', type: 'string', value: 'one' },
        { name: 'dup', type: 'string', value: 'two' },
      ],
    },
  ]);
  assert.equal(duplicateInGroup.ok, false);
  assert.equal(duplicateInGroup.errors[0].code, 'duplicate_name');
  assert.equal(duplicateInGroup.errors[0].groupId, 'ws:a');
  assert.equal(duplicateInGroup.errors[0].index, 1);

  const badSwitch = validateGroups([
    { kind: 'global', enabled: 'yes', variables: [] },
    { kind: 'workspace', workspaceId: 'a', name: 'A', enabled: 1, variables: [] },
  ]);
  assert.equal(badSwitch.ok, false);
  assert.equal(badSwitch.errors.filter((item) => item.code === 'invalid_group_enabled').length, 2);
});

test('a kept secret is reused only from the same group', () => {
  const previous = [
    {
      id: 'global', kind: 'global', enabled: true,
      variables: [{ name: 'token', type: 'secret', value: 'global-secret', description: '', enabled: true }],
    },
    ...groupConfig().slice(1),
  ];
  const submitted = [
    {
      id: 'global', kind: 'global', enabled: true,
      variables: [{ name: 'token', type: 'secret', value: null, description: '', enabled: true }],
    },
    {
      id: 'ws:alpha', kind: 'workspace', workspaceId: 'alpha', name: 'Alpha Project', enabled: true,
      variables: [{ name: 'token', type: 'secret', value: null, description: '', enabled: true }],
    },
    {
      id: 'ws:gamma', kind: 'workspace', workspaceId: 'gamma', name: 'Gamma', enabled: true,
      variables: [{ name: 'token', type: 'secret', value: null, description: '', enabled: true }],
    },
  ];
  const result = validateGroups(submitted, { previous });
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].code, 'empty_value');
  assert.equal(result.errors[0].groupId, 'ws:gamma');

  const sameGroup = validateGroups(submitted.slice(0, 2), { previous });
  assert.equal(sameGroup.ok, true);
  assert.equal(sameGroup.groups[0].variables[0].value, 'global-secret');
  assert.equal(sameGroup.groups[1].variables[0].value, SECRET);
});

test('injection selects the default group plus exactly the session workspace group', () => {
  const groups = groupConfig();
  const alpha = selectInjectedEntries(groups, 'alpha');
  assert.deepEqual(alpha.map((entry) => entry.name), ['region', 'shared', 'token']);
  assert.equal(alpha.find((entry) => entry.name === 'shared').value, 'from alpha');
  assert.equal(alpha.find((entry) => entry.name === 'token').value, SECRET);
  assert.doesNotMatch(JSON.stringify(alpha), /beta_only/);

  const beta = selectInjectedEntries(groups, 'beta');
  assert.deepEqual(beta.map((entry) => entry.name), ['region', 'shared']);
  assert.equal(beta.find((entry) => entry.name === 'shared').value, 'from global');
  assert.doesNotMatch(JSON.stringify(beta), /from alpha/);

  const missing = selectInjectedEntries(groups, 'not-present');
  assert.deepEqual(missing.map((entry) => entry.name), ['region', 'shared']);
  assert.doesNotMatch(JSON.stringify(missing), /from alpha/);
  assert.deepEqual(selectInjectedEntries(groups, null).map((entry) => entry.name), ['region', 'shared']);
});

test('a disabled group blocks its variables regardless of each variable switch', () => {
  const groups = groupConfig();
  const alpha = groups.find((group) => group.workspaceId === 'alpha');
  alpha.enabled = false;
  const fromAlpha = selectInjectedEntries(groups, 'alpha');
  assert.deepEqual(fromAlpha.map((entry) => entry.name), ['region', 'shared']);
  assert.equal(fromAlpha.find((entry) => entry.name === 'shared').value, 'from global');
  assert.doesNotMatch(JSON.stringify(fromAlpha), new RegExp(SECRET));

  alpha.enabled = true;
  alpha.variables.find((entry) => entry.name === 'shared').enabled = false;
  const variableOff = selectInjectedEntries(groups, 'alpha');
  assert.deepEqual(variableOff.map((entry) => entry.name), ['region', 'shared', 'token']);
  assert.equal(variableOff.find((entry) => entry.name === 'shared').value, 'from global');

  groups.find((group) => group.kind === 'global').enabled = false;
  const workspaceOnly = selectInjectedEntries(groups, 'alpha');
  assert.deepEqual(workspaceOnly.map((entry) => entry.name), ['token']);
  assert.equal(workspaceOnly[0].name, 'token');
});

test('issue filtering keeps unrelated workspace diagnostics out of a session', () => {
  const issues = [
    { code: 'invalid_type', groupId: 'global', name: 'global_bad' },
    { code: 'invalid_type', groupId: workspaceGroupId('alpha'), name: 'alpha_bad' },
    { code: 'invalid_type', groupId: workspaceGroupId('beta'), name: 'beta_bad' },
  ];
  assert.deepEqual(filterIssuesForWorkspace(issues, 'alpha').map((item) => item.name), ['global_bad', 'alpha_bad']);
  assert.deepEqual(filterIssuesForWorkspace(issues, 'missing').map((item) => item.name), ['global_bad']);
});

test('export and import preserve every group and switch, including secret plaintext', () => {
  const groups = [
    ...groupConfig(),
    {
      id: 'ws:missing', kind: 'workspace', workspaceId: 'missing', name: 'Unavailable Project',
      enabled: true, variables: [{ name: 'kept', type: 'string', value: 'still here', description: '', enabled: false }],
    },
  ];
  const document = buildExportDocument(groups, new Date('2026-12-28T02:00:00.000Z'));
  assert.equal(document.format, 'dsh-variable');
  assert.equal(document.version, 2);
  assert.equal(document.exportedAt, '2026-12-28T02:00:00.000Z');
  assert.equal(document.workspaces[2].workspaceId, 'missing');
  assert.equal(document.workspaces[0].variables[0].value, SECRET);

  const imported = parseImportDocument(JSON.stringify(document));
  assert.equal(imported.ok, true);
  assert.deepEqual(imported.groups, groups);

  const invalidJson = parseImportDocument('{not json');
  assert.equal(invalidJson.ok, false);
  assert.equal(invalidJson.errors[0].code, 'invalid_json');

  const wrongFormat = JSON.parse(JSON.stringify(document));
  wrongFormat.format = 'other-plugin';
  assert.equal(parseImportDocument(JSON.stringify(wrongFormat)).errors[0].code, 'unsupported_format');

  const wrongVersion = JSON.parse(JSON.stringify(document));
  wrongVersion.version = 99;
  assert.equal(parseImportDocument(JSON.stringify(wrongVersion)).errors[0].code, 'unsupported_version');

  const badValue = JSON.parse(JSON.stringify(document));
  badValue.global.variables[0].type = 'number';
  badValue.global.variables[0].value = SECRET;
  const refused = parseImportDocument(JSON.stringify(badValue));
  assert.equal(refused.ok, false);
  assert.equal(refused.errors[0].code, 'invalid_number');
  assert.equal(refused.errors[0].groupId, 'global');
  assert.doesNotMatch(JSON.stringify(refused.errors), new RegExp(SECRET));
});

test('a stored workspace group with no workspace survives loading as data', () => {
  const loaded = parseStoredConfig(serializeConfig([
    { id: 'global', kind: 'global', enabled: true, variables: [] },
    {
      id: 'ws:missing', kind: 'workspace', workspaceId: 'missing', name: 'Missing Project',
      enabled: false, variables: [{ name: 'v', type: 'string', value: 'x', description: '', enabled: true }],
    },
  ]));
  assert.equal(loaded.loadError, null);
  assert.equal(loaded.groups[1].workspaceId, 'missing');
  assert.equal(loaded.groups[1].name, 'Missing Project');
  assert.equal(loaded.groups[1].enabled, false);
  assert.equal(loaded.groups[1].variables[0].value, 'x');
});

test('merge import keeps existing items, updates matches and appends new groups and variables', () => {
  const existing = groupConfig();
  const originalShared = existing[0].variables.find((entry) => entry.name === 'shared').value;
  const incoming = validateGroups([
    {
      id: 'global', kind: 'global', enabled: false,
      variables: [
        { name: 'shared', type: 'string', value: 'imported shared', description: 'updated', enabled: false },
        { name: 'global_new', type: 'string', value: 'NEW', description: '', enabled: true },
      ],
    },
    {
      id: 'ws:alpha', kind: 'workspace', workspaceId: 'alpha', name: 'Imported Alpha', enabled: false,
      variables: [
        { name: 'token', type: 'secret', value: 'imported-secret', description: '', enabled: false },
        { name: 'alpha_new', type: 'number', value: '9', description: '', enabled: true },
      ],
    },
    {
      id: 'ws:gamma', kind: 'workspace', workspaceId: 'gamma', name: 'Gamma Project', enabled: true,
      variables: [{ name: 'gamma_only', type: 'string', value: 'G', description: '', enabled: true }],
    },
  ]).groups;
  const merged = mergeGroups(existing, incoming);
  assert.deepEqual(merged.map((group) => group.id), ['global', 'ws:alpha', 'ws:beta', 'ws:gamma']);

  const global = merged.find((group) => group.kind === 'global');
  assert.equal(global.enabled, false);
  assert.deepEqual(global.variables.map((entry) => entry.name), ['region', 'shared', 'global_new']);
  assert.equal(global.variables[1].value, 'imported shared');
  assert.equal(global.variables[1].description, 'updated');
  assert.equal(global.variables[1].enabled, false);
  assert.equal(global.variables[0].value, 'global', 'an existing variable absent from the file is kept');

  const alpha = merged.find((group) => group.workspaceId === 'alpha');
  assert.equal(alpha.enabled, false);
  assert.equal(alpha.name, 'Imported Alpha');
  assert.deepEqual(alpha.variables.map((entry) => entry.name), ['token', 'shared', 'alpha_new']);
  assert.equal(alpha.variables[0].value, 'imported-secret');
  assert.equal(alpha.variables[0].enabled, false);
  assert.equal(alpha.variables[1].value, 'from alpha', 'a variable omitted by the import keeps its existing value');

  const beta = merged.find((group) => group.workspaceId === 'beta');
  assert.equal(beta.enabled, false);
  assert.equal(beta.variables[0].name, 'beta_only');
  const gamma = merged.find((group) => group.workspaceId === 'gamma');
  assert.equal(gamma.name, 'Gamma Project');
  assert.equal(gamma.variables[0].value, 'G');

  assert.equal(validateGroups(merged).ok, true);
  assert.equal(existing[0].variables[1].value, originalShared, 'the merge must not mutate existing groups');
  assert.equal(existing.length, 3);
});

test('merge import respects per-group variable limits', () => {
  const existing = validateGroups([{
    kind: 'global', variables: Array.from({ length: LIMITS.maxVariables }, (_, index) => ({
      name: `existing_${index}`, type: 'string', value: 'x', description: '', enabled: true,
    })),
  }]).groups;
  const incoming = validateGroups([{
    kind: 'global', variables: [{ name: 'new_over_limit', type: 'string', value: 'y', description: '', enabled: true }],
  }]).groups;
  const merged = mergeGroups(existing, incoming);
  assert.equal(merged[0].variables.length, LIMITS.maxVariables + 1);
  const validated = validateGroups(merged);
  assert.equal(validated.ok, false);
  assert.equal(validated.errors[0].code, 'too_many_variables');
});
