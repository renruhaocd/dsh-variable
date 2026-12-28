import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createHost } from './helpers/fake-host.mjs';
import { mountPage } from './helpers/client-harness.mjs';
import { byTestId, findAll, textOf } from './helpers/mini-react.mjs';

const SECRET = 'sk-do-not-leak-9f3a';
const SECRET_MASK = '••••••••••';
const savedGlobal = (host) => {
  const saved = JSON.parse(host.saved());
  return Array.isArray(saved) ? saved : saved.global.variables;
};

/** Route the page's fetch calls to the fake Host. */
function fetchFromHost(host, { dropPostResponse = false } = {}) {
  return async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    if (typeof url === 'string' && url.startsWith('/api/dsh-variable/export')) {
      if (method === 'POST') {
        const exported = await host.exportToDirectory(body?.filename);
        return new Response(JSON.stringify(exported.data), {
          status: exported.status, headers: { 'content-type': 'application/json' },
        });
      }
      const exported = await host.export();
      return new Response(exported.text, {
        status: exported.status, headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }
    if (typeof url === 'string' && url.startsWith('/api/dsh-variable/import')) {
      const imported = await host.import(body?.content ?? '');
      return new Response(JSON.stringify(imported.data), {
        status: imported.status, headers: { 'content-type': 'application/json' },
      });
    }
    const query = typeof url === 'string' && url.includes('?') ? url.slice(url.indexOf('?')) : '';
    const { status, data } = await host.request(method, body, query);
    // The Host reloads the plugin while it writes; a dropped response models a
    // connection that closes after the write landed.
    if (dropPostResponse && method === 'POST') throw new Error('network closed');
    return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  };
}

const rows = (tree) => findAll(byTestId(tree, 'list') ?? tree, (element) => typeof element.props?.['data-testid'] === 'string'
  && /^row-\d+$/.test(element.props['data-testid']));

const nameOfRow = (tree, position) => {
  const row = rows(tree)[position];
  return textOf(findAll(row, (element) => typeof element.props?.className === 'string' && element.props.className === 'dshv-name')[0]);
};

async function fill(page, tree, id, value) {
  byTestId(tree, id).props.onChange({ target: { value } });
  return page.harness.settle();
}

/** Add one variable through the form and return the settled tree. */
async function addVariable(page, tree, { name, value, type = 'string', description }) {
  if (byTestId(tree, 'form') !== undefined) byTestId(tree, 'cancel').props.onClick();
  tree = await page.harness.settle();
  byTestId(tree, 'add').props.onClick();
  tree = await page.harness.settle();
  tree = await fill(page, tree, 'field-name', name);
  if (type !== 'string') tree = await fill(page, tree, 'field-type', type);
  tree = await fill(page, tree, 'field-value', value);
  if (description !== undefined) tree = await fill(page, tree, 'field-description', description);
  byTestId(tree, 'commit').props.onClick();
  return page.harness.settle();
}

async function switchGroup(page, tree, id) {
  byTestId(tree, 'group-select').props.onChange({ target: { value: id } });
  return page.harness.settle();
}

async function chooseImportFile(page, tree, file) {
  byTestId(tree, 'import-file').props.onChange({
    target: { value: `C:\\fakepath\\${file.name}`, files: [file] },
  });
  return page.harness.settle();
}

test('the plugin registers the settings page and its navigation icon', async () => {
  const page = mountPage({ fetchImpl: fetchFromHost(createHost()) });
  assert.equal(page.section.name, 'settings.section');
  assert.equal(page.section.id, 'dsh-variable');
  assert.equal(typeof page.section.label, 'function');
  assert.equal(page.section.label(), '变量配置');
  assert.ok(page.registrations.some((entry) => entry.name === 'settings.section.icon' && entry.id === 'dsh-variable'));
  await page.restore();

  const english = mountPage({ locale: 'en', fetchImpl: fetchFromHost(createHost()) });
  assert.equal(english.section.label(), 'Variables');
  await english.restore();
});

test('the page lists the stored variables and masks a secret', async () => {
  const host = createHost({
    config: {
      variables: JSON.stringify([
        { name: 'project_name', type: 'string', value: 'My App', description: 'the product', enabled: true },
        { name: 'api_token', type: 'secret', value: SECRET, description: '', enabled: true },
        { name: 'off', type: 'string', value: 'hidden', description: '', enabled: false },
      ]),
    },
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  const tree = await page.harness.settle();

  assert.equal(rows(tree).length, 3);
  assert.equal(byTestId(tree, 'value-0'), undefined, 'values are not shown in the list');
  assert.equal(textOf(byTestId(tree, 'desc-0')), 'the product');
  assert.equal(textOf(byTestId(tree, 'desc-1')), '—', 'an empty description keeps the second row');
  assert.equal(byTestId(tree, 'toggle-2').props['aria-checked'], 'false');
  assert.equal(byTestId(tree, 'toggle-0').props['aria-checked'], 'true');
  assert.equal(textOf(byTestId(tree, 'count')), '3 / 100 条');
  assert.equal(byTestId(tree, 'toggle-1').props['aria-label'], '启用 api_token');
  assert.doesNotMatch(JSON.stringify(tree), new RegExp(SECRET));

  // One variable is two rows: name+type and actions; then the description.
  const cells = (byTestId(tree, 'row-0').props.children ?? [])
    .filter((child) => typeof child?.props?.className === 'string' && child.props.className.includes('dshv-cell'))
    .map((child) => child.props.className);
  assert.deepEqual(cells, [
    'dshv-cell dshv-cell-name',
    'dshv-cell dshv-cell-actions',
    'dshv-cell dshv-cell-desc',
  ]);
  assert.equal(byTestId(tree, 'value-0'), undefined, 'values are not shown in the list');
  assert.equal(JSON.stringify(tree).includes('My App'), false, 'no actual value appears in the list');
  assert.equal(JSON.stringify(tree).includes('"hidden"'), false, 'no disabled variable value appears in the list');
  assert.equal(tree.props.children.some((child) => typeof child?.props?.className === 'string' && child.props.className.includes('已停用')), false);
  assert.equal(textOf(byTestId(tree, 'desc-0')), 'the product');
  assert.equal(textOf(byTestId(tree, 'desc-1')), '—', 'an empty description keeps the second row');
  await page.restore();
});

test('the page top explains that Minimal and Chat modes do not inject variables', async () => {
  const page = mountPage({ fetchImpl: fetchFromHost(createHost()) });
  const tree = await page.harness.settle();
  assert.match(textOf(byTestId(tree, 'mode-note')), /极简模式和对话模式不注入变量/);
  assert.equal(byTestId(tree, 'list-scroll') !== undefined, true, 'only the list area scrolls');
  const rootChildren = byTestId(tree, 'root').props.children;
  const scrollIndex = rootChildren.findIndex((child) => child?.props?.['data-testid'] === 'list-scroll');
  const toolbarIndex = rootChildren.findIndex((child) => findAll(child, (element) => element.props?.['data-testid'] === 'add').length > 0);
  assert.ok(toolbarIndex >= 0 && toolbarIndex < scrollIndex, 'the Add button row stays above the scrolling list');
  await page.restore();
});

test('shows 10 variables per page with previous and next controls', async () => {
  const variables = Array.from({ length: 23 }, (_, index) => ({
    name: `var_${String(index + 1).padStart(2, '0')}`,
    type: 'string',
    value: `v${index + 1}`,
    description: `desc ${index + 1}`,
    enabled: true,
  }));
  const host = createHost({ config: { variables: JSON.stringify(variables) } });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  let tree = await page.harness.settle();

  assert.equal(rows(tree).length, 10);
  assert.equal(textOf(byTestId(tree, 'page-info')), '第 1 / 3 页（共 23 条）');
  assert.equal(byTestId(tree, 'prev-page').props.disabled, true);
  assert.equal(findAll(byTestId(tree, 'list-scroll'), (element) => element.props?.['data-testid'] === 'pager').length, 0, 'the pager stays outside the scrolling list');
  assert.equal(nameOfRow(tree, 0), 'var_01');

  byTestId(tree, 'next-page').props.onClick();
  tree = await page.harness.settle();
  assert.equal(rows(tree).length, 10);
  assert.equal(textOf(byTestId(tree, 'page-info')), '第 2 / 3 页（共 23 条）');
  assert.equal(byTestId(tree, 'prev-page').props.disabled, false);
  assert.equal(nameOfRow(tree, 0), 'var_11');

  byTestId(tree, 'next-page').props.onClick();
  tree = await page.harness.settle();
  assert.equal(rows(tree).length, 3);
  assert.equal(byTestId(tree, 'next-page').props.disabled, true);

  byTestId(tree, 'prev-page').props.onClick();
  tree = await page.harness.settle();
  assert.equal(textOf(byTestId(tree, 'page-info')), '第 2 / 3 页（共 23 条）');
  await page.restore();
});

test('fuzzy search matches variable name and description, case-insensitively', async () => {
  const host = createHost({
    config: {
      variables: JSON.stringify([
        { name: 'DM_URL', type: 'string', value: 'v1', description: '达梦数据库JDBC URL地址', enabled: true },
        { name: 'DB_USER', type: 'string', value: 'v2', description: 'Database account', enabled: true },
        { name: 'API_TOKEN', type: 'string', value: 'v3', description: '访问令牌', enabled: true },
      ]),
    },
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  let tree = await page.harness.settle();

  const search = (query) => {
    byTestId(tree, 'search').props.onChange({ target: { value: query } });
    return page.harness.settle();
  };

  // Case-insensitive substring in the name.
  tree = await search('dm_');
  assert.equal(rows(tree).length, 1);
  assert.equal(nameOfRow(tree, 0), 'DM_URL');

  // Substring in the description.
  tree = await search('数据库');
  assert.equal(rows(tree).length, 1);
  assert.equal(nameOfRow(tree, 0), 'DM_URL');

  // Multiple tokens may span name and description.
  tree = await search('db account');
  assert.equal(rows(tree).length, 1);
  assert.equal(nameOfRow(tree, 0), 'DB_USER');

  // Case-insensitive description search.
  tree = await search('ACCOUNT');
  assert.equal(rows(tree).length, 1);

  // No matches.
  tree = await search('nonexistent');
  assert.equal(byTestId(tree, 'search-empty') !== undefined, true);
  assert.equal(byTestId(tree, 'list'), undefined);

  // Clearing restores the full list.
  byTestId(tree, 'search-clear').props.onClick();
  tree = await page.harness.settle();
  assert.equal(rows(tree).length, 3);
  await page.restore();
});

test('search and pagination work together and editing uses the original row index', async () => {
  const variables = Array.from({ length: 14 }, (_, index) => ({
    name: index === 12 ? 'target_alpha' : `other_${String(index + 1).padStart(2, '0')}`,
    type: 'string',
    value: `v${index + 1}`,
    description: index === 12 ? 'special description' : '普通变量',
    enabled: true,
  }));
  const host = createHost({ config: { variables: JSON.stringify(variables) } });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  let tree = await page.harness.settle();

  byTestId(tree, 'next-page').props.onClick();
  tree = await page.harness.settle();
  assert.equal(textOf(byTestId(tree, 'page-info')), '第 2 / 2 页（共 14 条）');

  byTestId(tree, 'search').props.onChange({ target: { value: 'alpha' } });
  tree = await page.harness.settle();
  assert.equal(textOf(byTestId(tree, 'page-info')), '第 1 / 1 页（共 1 条）');
  assert.equal(rows(tree).length, 1);

  // Editing the only filtered row must update index 12 in the full list.
  byTestId(tree, 'edit-12').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'field-value').props.value, 'v13');
  tree = await fill(page, tree, 'field-value', 'updated');
  byTestId(tree, 'commit').props.onClick();
  tree = await page.harness.settle();
  byTestId(tree, 'save').props.onClick();
  tree = await page.harness.settle();
  assert.equal(savedGlobal(host)[12].value, 'updated');
  await page.restore();
});

test('add, edit, delete and save through the page', async () => {
  const host = createHost();
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  let tree = await page.harness.settle();
  assert.ok(byTestId(tree, 'empty'));
  assert.equal(byTestId(tree, 'reset').props.disabled, true, 'nothing to discard yet');

  // Add one variable.
  byTestId(tree, 'add').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'add').props.disabled, true, 'the open form locks the list');
  assert.equal(byTestId(tree, 'dialog-mask') !== undefined, true, 'the form opens as a dialog');
  assert.equal(findAll(tree, (element) => element.props?.role === 'dialog').length, 1);
  assert.equal(byTestId(tree, 'field-enabled'), undefined, 'no enable switch in the dialog');
  assert.equal(textOf(byTestId(tree, 'label-name')), '名称：');
  assert.equal(textOf(byTestId(tree, 'label-value')), '值：');
  assert.equal(textOf(byTestId(tree, 'label-desc')), '说明：');
  assert.match(textOf(byTestId(tree, 'form-hint')), /保存/);
  // Four dialog rows: name+type, value, description, actions.
  const grid = findAll(byTestId(tree, 'form'), (element) => element.props?.className === 'dshv-form-grid')[0];
  const rowsOfForm = (grid.props.children ?? []).filter((child) => typeof child?.props?.className === 'string' && child.props.className === 'dshv-form-row');
  assert.equal(rowsOfForm.length, 4, 'four aligned content rows');
  assert.deepEqual(rowsOfForm.map((row) => row.props['data-testid']), ['row-name', 'row-value', 'row-desc', 'row-actions']);
  assert.deepEqual(
    (grid.props.children ?? []).filter((child) => typeof child?.props?.className === 'string' && child.props.className === 'dshv-form-label').map((label) => textOf(label)),
    ['名称：', '值：', '说明：', ''],
    'each label sits directly before its own row',
  );
  assert.equal(rowsOfForm[1].props.children.length, 1, 'the value row has just the full-width control');
  assert.equal(rowsOfForm[3].props.children.length, 1, 'the actions row has only the Save button');
  assert.equal(findAll(tree, (element) => typeof element.props?.className === 'string' && element.props.className.includes('dshv-label')).length, 0, 'the form carries no label rows');
  assert.deepEqual(
    findAll(byTestId(tree, 'field-type'), (element) => element.type === 'option').map((option) => option.props.value),
    ['string', 'number', 'boolean', 'secret'],
  );
  tree = await fill(page, tree, 'field-name', 'project_name');
  tree = await fill(page, tree, 'field-value', 'My App');
  tree = await fill(page, tree, 'field-description', 'the product');
  byTestId(tree, 'commit').props.onClick();
  tree = await page.harness.settle();
  assert.equal(rows(tree).length, 1);
  assert.ok(byTestId(tree, 'unsaved'));
  assert.equal(byTestId(tree, 'toggle-0').props['aria-checked'], 'true', 'a new variable defaults to enabled');
  assert.equal(host.saved(), undefined, 'nothing is persisted before Save');

  // Edit it.
  byTestId(tree, 'edit-0').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'field-name'), undefined, 'an existing variable name is not editable');
  assert.equal(byTestId(tree, 'field-type'), undefined, 'an existing variable type is not editable');
  assert.equal(textOf(byTestId(tree, 'field-name-static')), 'project_name');
  assert.equal(textOf(byTestId(tree, 'field-type-static')), '字符串');
  assert.equal(byTestId(tree, 'field-value').props.value, 'My App', 'the edit dialog shows the actual value');
  tree = await fill(page, tree, 'field-value', 'Renamed App');
  byTestId(tree, 'commit').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'value-0'), undefined, 'the list never shows the actual value');

  // Add a second one, then delete it through a confirmation dialog.
  tree = await addVariable(page, tree, { name: 'retries', value: '3', type: 'number' });
  assert.equal(rows(tree).length, 2);
  byTestId(tree, 'remove-1').props.onClick();
  tree = await page.harness.settle();
  assert.equal(rows(tree).length, 2, 'deleting asks first');
  assert.equal(byTestId(tree, 'confirm-dialog').props.role, 'dialog');
  assert.match(textOf(byTestId(tree, 'confirm-message')), /retries/);
  // Cancel keeps the row and closes the dialog.
  byTestId(tree, 'cancel-remove').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'confirm-dialog'), undefined);
  assert.equal(rows(tree).length, 2);
  // Again, then confirm.
  byTestId(tree, 'remove-1').props.onClick();
  tree = await page.harness.settle();
  byTestId(tree, 'confirm-remove-1').props.onClick();
  tree = await page.harness.settle();
  assert.equal(rows(tree).length, 1);

  // Save.
  byTestId(tree, 'save').props.onClick();
  tree = await page.harness.settle();
  assert.equal(textOf(byTestId(tree, 'notice')), '已保存，后续请求将使用新的变量配置。');
  assert.equal(byTestId(tree, 'unsaved'), undefined);
  assert.deepEqual(savedGlobal(host), [
    { name: 'project_name', type: 'string', value: 'Renamed App', description: 'the product', enabled: true },
  ]);
  assert.match(host.prompt(), /- project_name \(string\) = "Renamed App"/);

  // After saving, reopening the edit dialog shows the saved value.
  byTestId(tree, 'edit-0').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'field-value').props.value, 'Renamed App');
  byTestId(tree, 'cancel').props.onClick();
  await page.restore();
});

test('the form refuses invalid input before it joins the list', async () => {
  const host = createHost({
    config: { variables: JSON.stringify([{ name: 'project_name', type: 'string', value: 'My App', description: '', enabled: true }]) },
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  let tree = await page.harness.settle();

  const attempt = async (name, value, type = 'string') => {
    if (byTestId(tree, 'form') !== undefined) byTestId(tree, 'cancel').props.onClick();
    tree = await page.harness.settle();
    byTestId(tree, 'add').props.onClick();
    tree = await page.harness.settle();
    tree = await fill(page, tree, 'field-name', name);
    if (type !== 'string') tree = await fill(page, tree, 'field-type', type);
    tree = await fill(page, tree, 'field-value', value);
    byTestId(tree, 'commit').props.onClick();
    tree = await page.harness.settle();
    return tree;
  };

  tree = await attempt('project_name', 'other');
  assert.match(textOf(byTestId(tree, 'error-name')), /变量名称重复/);
  assert.equal(byTestId(tree, 'field-name').props['aria-invalid'], 'true');

  tree = await attempt('1bad', 'x');
  assert.match(textOf(byTestId(tree, 'error-name')), /变量名称不合法/);

  tree = await attempt('empty', '   ');
  assert.match(textOf(byTestId(tree, 'error-value')), /变量值不能为空/);

  tree = await attempt('count', 'many', 'number');
  assert.match(textOf(byTestId(tree, 'error-value')), /不是有效的数字/);

  tree = await attempt('flag', 'maybe', 'boolean');
  assert.match(textOf(byTestId(tree, 'error-value')), /true 或 false/);

  assert.equal(rows(tree).length, 1, 'no invalid row joined the list');
  assert.equal(host.state.restarts, 0, 'nothing was sent to the Host');
  await page.restore();
});

test('a secret the user types stays masked in the list and reaches the model on save', async () => {
  const host = createHost();
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  let tree = await page.harness.settle();

  tree = await addVariable(page, tree, { name: 'api_token', value: SECRET, type: 'secret' });
  assert.equal(byTestId(tree, 'value-0'), undefined, 'a newly typed secret is not shown in the list');
  assert.doesNotMatch(JSON.stringify(tree), new RegExp(SECRET));
  assert.equal(host.saved(), undefined);

  byTestId(tree, 'save').props.onClick();
  tree = await page.harness.settle();
  assert.equal(textOf(byTestId(tree, 'notice')), '已保存，后续请求将使用新的变量配置。');
  assert.equal(savedGlobal(host)[0].value, SECRET);
  assert.match(host.prompt(), new RegExp(`- api_token \\(secret\\) = "${SECRET}"`));
  assert.doesNotMatch(JSON.stringify(tree), new RegExp(SECRET));

  // The edit dialog loads the stored secret as dots, with a button to reveal it.
  byTestId(tree, 'edit-0').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'field-value').props.value, SECRET_MASK);
  assert.equal(byTestId(tree, 'field-value').props.readOnly, true, 'the masked value is not editable until shown');
  assert.equal(byTestId(tree, 'reveal').props['aria-pressed'], 'false');
  assert.ok(byTestId(tree, 'reveal').props.className.includes('dshv-form-reveal'), 'the reveal button shares the type control width');
  byTestId(tree, 'reveal').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'field-value').props.type, 'text');
  assert.equal(byTestId(tree, 'field-value').props.value, SECRET);
  assert.equal(byTestId(tree, 'field-value').props.readOnly, false);
  assert.equal(byTestId(tree, 'reveal').props['aria-pressed'], 'true');
  byTestId(tree, 'cancel').props.onClick();
  await page.restore();
});

test('a secret row keeps its stored value when it is saved untouched', async () => {
  const host = createHost({
    config: {
      variables: JSON.stringify([
        { name: 'api_token', type: 'secret', value: SECRET, description: '', enabled: true },
        { name: 'project_name', type: 'string', value: 'My App', description: '', enabled: true },
      ]),
    },
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  let tree = await page.harness.settle();

  byTestId(tree, 'edit-1').props.onClick();
  tree = await page.harness.settle();
  tree = await fill(page, tree, 'field-value', 'Renamed App');
  byTestId(tree, 'commit').props.onClick();
  tree = await page.harness.settle();

  byTestId(tree, 'save').props.onClick();
  tree = await page.harness.settle();
  assert.equal(textOf(byTestId(tree, 'notice')), '已保存，后续请求将使用新的变量配置。');
  const stored = savedGlobal(host);
  assert.equal(stored[0].value, SECRET);
  assert.equal(stored[1].value, 'Renamed App');
  assert.doesNotMatch(JSON.stringify(tree), new RegExp(SECRET));
  await page.restore();
});

test('a stored secret is loaded as dots in the edit dialog and can be shown', async () => {
  const host = createHost({
    config: { variables: JSON.stringify([{ name: 'api_token', type: 'secret', value: SECRET, description: '', enabled: true }]) },
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  let tree = await page.harness.settle();

  byTestId(tree, 'edit-0').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'field-value').props.value, SECRET_MASK);
  assert.equal(byTestId(tree, 'field-value').props.readOnly, true);
  assert.equal(byTestId(tree, 'reveal').props['aria-pressed'], 'false');
  byTestId(tree, 'reveal').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'field-value').props.type, 'text');
  assert.equal(byTestId(tree, 'field-value').props.value, SECRET);
  assert.equal(byTestId(tree, 'reveal').props['aria-pressed'], 'true');

  // The name and type are fixed while editing; the value is still editable.
  assert.equal(byTestId(tree, 'field-name'), undefined);
  assert.equal(byTestId(tree, 'field-type'), undefined);
  assert.equal(textOf(byTestId(tree, 'field-name-static')), 'api_token');
  assert.equal(textOf(byTestId(tree, 'field-type-static')), '敏感');
  tree = await fill(page, tree, 'field-value', 'rotated-secret');
  byTestId(tree, 'commit').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'draft-error'), undefined);
  assert.equal(rows(tree).length, 1);
  byTestId(tree, 'save').props.onClick();
  tree = await page.harness.settle();
  const stored = savedGlobal(host);
  assert.equal(stored[0].name, 'api_token');
  assert.equal(stored[0].value, 'rotated-secret');
  await page.restore();
});

test('a revealed secret committed unchanged stays masked and is not reported as a value change', async () => {
  const host = createHost({
    config: { variables: JSON.stringify([{ name: 'api_token', type: 'secret', value: SECRET, description: '', enabled: true }]) },
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  let tree = await page.harness.settle();

  byTestId(tree, 'edit-0').props.onClick();
  tree = await page.harness.settle();
  tree = await fill(page, tree, 'field-description', '令牌说明');
  byTestId(tree, 'commit').props.onClick();
  tree = await page.harness.settle();

  byTestId(tree, 'reset').props.onClick();
  tree = await page.harness.settle();
  const lines = findAll(tree, (element) => element.props?.['data-testid'] === 'discard-change').map((element) => textOf(element));
  assert.deepEqual(lines, ['修改「api_token」：说明']);
  assert.doesNotMatch(JSON.stringify(lines), new RegExp(SECRET));
  byTestId(tree, 'cancel-discard').props.onClick();
  await page.restore();
});

test('secrets of different lengths all show the same ten dots until they are revealed', async () => {
  const host = createHost({
    config: {
      variables: JSON.stringify([
        { name: 'short', type: 'secret', value: 'x', description: '', enabled: true },
        { name: 'long_one', type: 'secret', value: 'a-very-long-secret-value-1234567890', description: '', enabled: true },
      ]),
    },
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  let tree = await page.harness.settle();

  for (const index of [0, 1]) {
    byTestId(tree, `edit-${index}`).props.onClick();
    tree = await page.harness.settle();
    const masked = byTestId(tree, 'field-value');
    assert.equal(masked.props.value, SECRET_MASK);
    assert.equal(masked.props.value.length, 10);
    assert.equal(masked.props.readOnly, true);
    // Reveal, then hide again: the field returns to the same ten dots.
    byTestId(tree, 'reveal').props.onClick();
    tree = await page.harness.settle();
    assert.notEqual(byTestId(tree, 'field-value').props.value, SECRET_MASK);
    byTestId(tree, 'reveal').props.onClick();
    tree = await page.harness.settle();
    assert.equal(byTestId(tree, 'field-value').props.value, SECRET_MASK);
    byTestId(tree, 'cancel').props.onClick();
    tree = await page.harness.settle();
  }
  await page.restore();
});

test('a secret that cannot be loaded keeps the leave-empty fallback', async () => {
  const host = createHost({
    config: { variables: JSON.stringify([{ name: 'api_token', type: 'secret', value: SECRET, description: '', enabled: true }]) },
  });
  const fetchImpl = async (url, init = {}) => {
    if (typeof url === 'string' && url.includes('?reveal=')) {
      return new Response(JSON.stringify({ ok: false, code: 'stored_unreadable', message: '读取变量配置失败。' }), {
        status: 500, headers: { 'content-type': 'application/json' },
      });
    }
    return fetchFromHost(host)(url, init);
  };
  const page = mountPage({ fetchImpl });
  let tree = await page.harness.settle();

  byTestId(tree, 'edit-0').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'field-value').props.value, '');
  assert.equal(byTestId(tree, 'reveal'), undefined);
  assert.match(textOf(byTestId(tree, 'secret-error')), /读取敏感值失败/);
  assert.match(byTestId(tree, 'field-value').props.placeholder, /留空表示保留原值/);
  // Name and type stay read-only; the description can still be edited, and an
  // empty value keeps the stored secret.
  assert.equal(byTestId(tree, 'field-name'), undefined);
  assert.equal(byTestId(tree, 'field-type'), undefined);
  tree = await fill(page, tree, 'field-description', '新的说明');
  byTestId(tree, 'commit').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'draft-error'), undefined);
  assert.equal(rows(tree).length, 1);
  byTestId(tree, 'save').props.onClick();
  tree = await page.harness.settle();
  const stored = savedGlobal(host);
  assert.equal(stored[0].value, SECRET);
  assert.equal(stored[0].description, '新的说明');
  await page.restore();
});

test('discarding unsaved changes asks in a dialog that lists what changes', async () => {
  const host = createHost({
    config: { variables: JSON.stringify([{ name: 'project_name', type: 'string', value: 'My App', description: '', enabled: true }]) },
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  let tree = await page.harness.settle();

  tree = await addVariable(page, tree, { name: 'retries', value: '3', type: 'number' });
  assert.equal(rows(tree).length, 2);

  byTestId(tree, 'reset').props.onClick();
  tree = await page.harness.settle();
  assert.equal(rows(tree).length, 2);
  assert.equal(byTestId(tree, 'discard-dialog').props.role, 'dialog');
  const changes = findAll(tree, (element) => element.props?.['data-testid'] === 'discard-change');
  assert.equal(changes.length, 1);
  assert.match(textOf(changes[0]), /新增「retries」（数字）/);

  // Cancel keeps the local list.
  byTestId(tree, 'cancel-discard').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'discard-dialog'), undefined);
  assert.equal(rows(tree).length, 2);
  assert.ok(byTestId(tree, 'unsaved'));

  // Again, then confirm: the stored list is read again.
  byTestId(tree, 'reset').props.onClick();
  tree = await page.harness.settle();
  byTestId(tree, 'confirm-discard').props.onClick();
  tree = await page.harness.settle();
  assert.equal(rows(tree).length, 1, 'the stored list is read again');
  assert.equal(byTestId(tree, 'unsaved'), undefined);
  await page.restore();
});

test('the discard dialog summarizes modified fields, removals and additions, capped at five lines', async () => {
  const variables = Array.from({ length: 8 }, (_, index) => ({
    name: `v${index + 1}`, type: 'string', value: `old${index + 1}`, description: '', enabled: true,
  }));
  const host = createHost({ config: { variables: JSON.stringify(variables) } });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  let tree = await page.harness.settle();

  // Description change on v1.
  byTestId(tree, 'edit-0').props.onClick();
  tree = await page.harness.settle();
  tree = await fill(page, tree, 'field-description', 'changed desc');
  byTestId(tree, 'commit').props.onClick();
  tree = await page.harness.settle();
  // Value change on v2.
  byTestId(tree, 'edit-1').props.onClick();
  tree = await page.harness.settle();
  tree = await fill(page, tree, 'field-value', 'new value');
  byTestId(tree, 'commit').props.onClick();
  tree = await page.harness.settle();
  // Enabled-state change on v3.
  byTestId(tree, 'toggle-2').props.onClick();
  tree = await page.harness.settle();
  // Description changes on v5 and v6.
  for (const index of [4, 5]) {
    byTestId(tree, `edit-${index}`).props.onClick();
    tree = await page.harness.settle();
    tree = await fill(page, tree, 'field-description', `description ${index + 1}`);
    byTestId(tree, 'commit').props.onClick();
    tree = await page.harness.settle();
  }
  // Remove v4 through the confirmation dialog.
  byTestId(tree, 'remove-3').props.onClick();
  tree = await page.harness.settle();
  byTestId(tree, 'confirm-remove-3').props.onClick();
  tree = await page.harness.settle();
  // Add a new variable.
  tree = await addVariable(page, tree, { name: 'new_var', value: 'x' });

  byTestId(tree, 'reset').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'discard-dialog').props.role, 'dialog');
  const lines = findAll(tree, (element) => element.props?.['data-testid'] === 'discard-change').map((element) => textOf(element));
  assert.deepEqual(lines, [
    '修改「v1」：说明',
    '修改「v2」：值',
    '修改「v3」：启用状态',
    '删除「v4」',
    '修改「v5」：说明',
  ]);
  assert.equal(lines.length, 5, 'only five change lines are shown');
  assert.match(textOf(byTestId(tree, 'discard-more')), /…/);
  assert.match(textOf(byTestId(tree, 'discard-more')), /2/);

  // Confirm restores the saved eight-variable list.
  byTestId(tree, 'confirm-discard').props.onClick();
  tree = await page.harness.settle();
  assert.equal(rows(tree).length, 8);
  assert.equal(byTestId(tree, 'unsaved'), undefined);
  assert.equal(byTestId(tree, 'discard-dialog'), undefined);
  await page.restore();
});

test('a refused save shows the reason and marks the offending rows', async () => {
  const host = createHost();
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'GET') return fetchFromHost(host)(url, init);
    return new Response(JSON.stringify({
      ok: false,
      code: 'VALIDATION_FAILED',
      message: '变量数量超过上限 100 条。',
      errors: [
        { code: 'too_many_variables', index: -1, name: '', message: '变量数量超过上限 100 条。', messageEn: 'too many' },
        { code: 'duplicate_name', index: 1, name: 'project_name', message: '变量名称重复。', messageEn: 'duplicate' },
      ],
    }), { status: 400, headers: { 'content-type': 'application/json' } });
  };
  const page = mountPage({ fetchImpl });
  let tree = await page.harness.settle();

  tree = await addVariable(page, tree, { name: 'project_name', value: 'v' });
  tree = await addVariable(page, tree, { name: 'retries', value: 'v' });

  byTestId(tree, 'save').props.onClick();
  tree = await page.harness.settle();
  assert.match(textOf(byTestId(tree, 'notice')), /变量数量超过上限/);
  assert.match(textOf(byTestId(tree, 'row-error-1')), /变量名称重复/);
  assert.equal(byTestId(tree, 'row-error-0'), undefined);
  assert.ok(byTestId(tree, 'unsaved'), 'the change stays unsaved');
  assert.equal(host.saved(), undefined);
  await page.restore();
});

test('a dropped save response is confirmed by re-reading the configuration', async () => {
  const host = createHost();
  const page = mountPage({ fetchImpl: fetchFromHost(host, { dropPostResponse: true }) });
  let tree = await page.harness.settle();

  tree = await addVariable(page, tree, { name: 'project_name', value: 'My App' });
  byTestId(tree, 'save').props.onClick();
  tree = await page.harness.settle();
  assert.equal(textOf(byTestId(tree, 'notice')), '已保存，后续请求将使用新的变量配置。');
  assert.equal(byTestId(tree, 'unsaved'), undefined);
  assert.equal(savedGlobal(host).length, 1);
  await page.restore();
});

test('a dropped save that did not land keeps the local list', async () => {
  const page = mountPage({
    fetchImpl: async (_url, init = {}) => {
      if ((init.method ?? 'GET') === 'POST') throw new Error('network closed');
      return new Response(JSON.stringify({
        ok: true, variables: [], issues: [], loadError: null, types: ['string'], limits: {},
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  let tree = await page.harness.settle();
  tree = await addVariable(page, tree, { name: 'project_name', value: 'My App' });

  byTestId(tree, 'save').props.onClick();
  tree = await page.harness.settle();
  assert.match(textOf(byTestId(tree, 'notice')), /保存结果未确认/);
  assert.equal(rows(tree).length, 1, 'the unsaved row is still there');
  assert.ok(byTestId(tree, 'unsaved'));
  await page.restore();
});

test('a failed load shows a diagnostic and keeps the page usable', async () => {
  const fetchImpl = async () => { throw new Error('HTTP 503'); };
  const page = mountPage({ fetchImpl });
  let tree = await page.harness.settle();
  assert.match(textOf(byTestId(tree, 'load-failure')), /加载变量失败/);
  assert.equal(byTestId(tree, 'add').props.disabled, true);
  assert.equal(textOf(byTestId(tree, 'reset')), '重试');

  // Retrying reads the configuration again.
  const host = createHost({
    config: { variables: JSON.stringify([{ name: 'project_name', type: 'string', value: 'My App', description: '', enabled: true }]) },
  });
  globalThis.fetch = fetchFromHost(host);
  byTestId(tree, 'reset').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'load-failure'), undefined);
  assert.equal(rows(tree).length, 1);
  await page.restore();
});

test('entries the Host could not load are shown without their values', async () => {
  const host = createHost({
    config: {
      variables: JSON.stringify([
        { name: 'good', type: 'string', value: 'kept', description: '', enabled: true },
        { name: 'bad', type: 'date', value: SECRET, description: '', enabled: true },
      ]),
    },
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  const tree = await page.harness.settle();
  const issues = byTestId(tree, 'issues');
  assert.match(textOf(issues), /bad/);
  assert.match(textOf(issues), /不支持的变量类型/);
  assert.match(textOf(issues), /保存后这些条目会被移除/);
  assert.doesNotMatch(JSON.stringify(tree), new RegExp(SECRET));
  await page.restore();
});

test('the title row puts import and export at the far right and starts with one enabled default group', async () => {
  const host = createHost({
    config: { variables: JSON.stringify([{ name: 'project_name', type: 'string', value: 'My App', enabled: true }]) },
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  const tree = await page.harness.settle();
  const heading = findAll(tree, (element) => element.props?.className === 'dshv-heading')[0];
  assert.ok(heading, 'the title has its own heading row');
  const headingChildren = heading.props.children;
  assert.equal(textOf(headingChildren[0]), '变量配置');
  assert.equal(headingChildren[1].props.className, 'dshv-heading-actions');
  const headingButtons = findAll(heading, (element) => element.type === 'button');
  assert.deepEqual(headingButtons.map((button) => button.props['data-testid']), ['import', 'export']);
  assert.deepEqual(headingButtons.map((button) => textOf(button)), ['导入', '导出']);
  assert.equal(headingButtons.every((button) => button.props.disabled === false), true);

  assert.equal(byTestId(tree, 'group-select').props.value, 'global');
  assert.deepEqual(
    findAll(byTestId(tree, 'group-select'), (element) => element.type === 'option').map((option) => textOf(option)),
    ['全局（默认）'],
  );
  const panel = byTestId(tree, 'group-panel');
  assert.equal(panel.props['data-group-id'], 'global');
  assert.equal(panel.props['data-enabled'], 'true');
  assert.equal(textOf(byTestId(tree, 'group-name')), '全局（默认）');
  assert.equal(byTestId(tree, 'group-toggle').props['aria-checked'], 'true');
  assert.equal(byTestId(tree, 'group-toggle').props['aria-label'], '启用分组 全局（默认）');
  assert.equal(byTestId(tree, 'group-disabled-note'), undefined);
  assert.equal(byTestId(tree, 'group-missing-note'), undefined);
  await page.restore();
});

test('existing workspaces can become same-named groups, each with its own variable list', async () => {
  const host = createHost({
    config: {
      variables: JSON.stringify([{ name: 'global_var', type: 'string', value: 'GLOBAL', description: '', enabled: true }]),
    },
    workspaces: [
      { id: 'alpha', title: 'Alpha Project', sessions: ['s-alpha'] },
      { id: 'beta', title: 'Beta Project', sessions: ['s-beta'] },
    ],
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  let tree = await page.harness.settle();

  byTestId(tree, 'new-group').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'group-dialog').props.role, 'dialog');
  assert.equal(byTestId(tree, 'group-workspace-select').props.value, 'alpha');
  assert.deepEqual(
    findAll(byTestId(tree, 'group-workspace-select'), (element) => element.type === 'option')
      .map((option) => textOf(option)),
    ['Alpha Project', 'Beta Project'],
  );
  byTestId(tree, 'confirm-group').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'group-dialog'), undefined);
  assert.equal(byTestId(tree, 'group-select').props.value, 'ws:alpha');
  assert.equal(textOf(byTestId(tree, 'group-name')), 'Alpha Project');
  assert.ok(byTestId(tree, 'empty'), 'the new group starts empty');
  assert.equal(textOf(byTestId(tree, 'count')), '0 / 100 条');

  tree = await addVariable(page, tree, { name: 'alpha_var', value: 'A' });
  assert.equal(rows(tree).length, 1);
  byTestId(tree, 'save').props.onClick();
  tree = await page.harness.settle();
  let saved = JSON.parse(host.saved());
  assert.equal(saved.global.variables[0].name, 'global_var');
  assert.equal(saved.workspaces[0].workspaceId, 'alpha');
  assert.equal(saved.workspaces[0].name, 'Alpha Project');
  assert.equal(saved.workspaces[0].enabled, true);
  assert.equal(saved.workspaces[0].variables[0].value, 'A');

  // The second group can only choose the workspace that has no group yet.
  byTestId(tree, 'new-group').props.onClick();
  tree = await page.harness.settle();
  assert.deepEqual(
    findAll(byTestId(tree, 'group-workspace-select'), (element) => element.type === 'option')
      .map((option) => textOf(option)),
    ['Beta Project'],
  );
  byTestId(tree, 'confirm-group').props.onClick();
  tree = await page.harness.settle();
  tree = await addVariable(page, tree, { name: 'beta_var', value: 'B' });
  byTestId(tree, 'save').props.onClick();
  tree = await page.harness.settle();
  saved = JSON.parse(host.saved());
  assert.deepEqual(saved.workspaces.map((group) => group.workspaceId), ['alpha', 'beta']);
  assert.equal(saved.workspaces[1].variables[0].name, 'beta_var');

  // Switching groups changes the visible list, while the default group is intact.
  tree = await switchGroup(page, tree, 'global');
  assert.deepEqual(rows(tree).map((_, index) => nameOfRow(tree, index)), ['global_var']);
  assert.equal(textOf(byTestId(tree, 'count')), '1 / 100 条');
  tree = await switchGroup(page, tree, 'ws:alpha');
  assert.deepEqual(rows(tree).map((_, index) => nameOfRow(tree, index)), ['alpha_var']);
  assert.doesNotMatch(JSON.stringify(tree), /beta_var/);

  // Every workspace now has a group.
  byTestId(tree, 'new-group').props.onClick();
  tree = await page.harness.settle();
  assert.ok(byTestId(tree, 'group-empty'));
  assert.equal(byTestId(tree, 'confirm-group').props.disabled, true);
  byTestId(tree, 'cancel-group').props.onClick();
  tree = await page.harness.settle();

  const alphaPrompt = host.prompt({ session: { id: 's-alpha', header: { id: 's-alpha' } } });
  assert.match(alphaPrompt, /- global_var \(string\) = "GLOBAL"/);
  assert.match(alphaPrompt, /- alpha_var \(string\) = "A"/);
  assert.doesNotMatch(alphaPrompt, /beta_var/);
  const betaPrompt = host.prompt({ session: { id: 's-beta', header: { id: 's-beta' } } });
  assert.match(betaPrompt, /- beta_var \(string\) = "B"/);
  assert.doesNotMatch(betaPrompt, /alpha_var/);
  await page.restore();
});

test('group and variable switches stay independent, and a disabled group blocks every variable in it', async () => {
  const host = createHost({
    config: {
      variables: JSON.stringify({
        version: 2,
        global: {
          enabled: true,
          variables: [{ name: 'global_var', type: 'string', value: 'G', description: '', enabled: true }],
        },
        workspaces: [{
          workspaceId: 'alpha', name: 'Alpha Project', enabled: true,
          variables: [{ name: 'alpha_var', type: 'string', value: 'A', description: '', enabled: true }],
        }],
      }),
    },
    workspaces: [{ id: 'alpha', title: 'Alpha Project', sessions: ['s-alpha'] }],
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  let tree = await page.harness.settle();
  tree = await switchGroup(page, tree, 'ws:alpha');

  byTestId(tree, 'group-toggle').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'group-toggle').props['aria-checked'], 'false');
  assert.equal(byTestId(tree, 'toggle-0').props['aria-checked'], 'true',
    'turning the group off does not rewrite the variable switch');
  assert.match(textOf(byTestId(tree, 'group-disabled-note')), /单个变量的开关保持不变/);
  byTestId(tree, 'save').props.onClick();
  tree = await page.harness.settle();
  let saved = JSON.parse(host.saved());
  assert.equal(saved.workspaces[0].enabled, false);
  assert.equal(saved.workspaces[0].variables[0].enabled, true);
  assert.doesNotMatch(host.prompt({ session: { id: 's-alpha', header: { id: 's-alpha' } } }), /alpha_var/);

  // With the group still off, turn the variable off too; then turn the group
  // back on. The variable stays off: group enable never overrides a variable.
  byTestId(tree, 'toggle-0').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'toggle-0').props['aria-checked'], 'false');
  byTestId(tree, 'group-toggle').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'group-toggle').props['aria-checked'], 'true');
  assert.equal(byTestId(tree, 'toggle-0').props['aria-checked'], 'false',
    'turning the group back on does not turn its variables on');
  byTestId(tree, 'save').props.onClick();
  tree = await page.harness.settle();
  saved = JSON.parse(host.saved());
  assert.equal(saved.workspaces[0].enabled, true);
  assert.equal(saved.workspaces[0].variables[0].enabled, false);
  assert.doesNotMatch(host.prompt({ session: { id: 's-alpha', header: { id: 's-alpha' } } }), /alpha_var/);

  byTestId(tree, 'toggle-0').props.onClick();
  tree = await page.harness.settle();
  byTestId(tree, 'save').props.onClick();
  tree = await page.harness.settle();
  assert.match(host.prompt({ session: { id: 's-alpha', header: { id: 's-alpha' } } }), /alpha_var/);
  await page.restore();
});

test('a group for a missing workspace is visible, switchable and preserved by Save', async () => {
  const host = createHost({
    config: {
      variables: JSON.stringify({
        version: 2,
        global: { enabled: true, variables: [] },
        workspaces: [{
          workspaceId: 'gone', name: 'Gone Project', enabled: true,
          variables: [{ name: 'kept', type: 'string', value: 'K', description: '', enabled: true }],
        }],
      }),
    },
    workspaces: [],
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  let tree = await page.harness.settle();
  tree = await switchGroup(page, tree, 'ws:gone');
  assert.equal(textOf(byTestId(tree, 'group-name')), 'Gone Project');
  assert.ok(byTestId(tree, 'group-missing-note'));
  assert.match(textOf(byTestId(tree, 'group-select')), /Gone Project（工作区不存在）/);
  assert.equal(rows(tree).length, 1);
  byTestId(tree, 'group-toggle').props.onClick();
  tree = await page.harness.settle();
  byTestId(tree, 'save').props.onClick();
  tree = await page.harness.settle();
  const saved = JSON.parse(host.saved());
  assert.equal(saved.workspaces.length, 1);
  assert.equal(saved.workspaces[0].workspaceId, 'gone');
  assert.equal(saved.workspaces[0].name, 'Gone Project');
  assert.equal(saved.workspaces[0].enabled, false);
  assert.equal(saved.workspaces[0].variables[0].value, 'K');
  await page.restore();
});

test('discard summary includes group-level changes without exposing values', async () => {
  const host = createHost({
    config: {
      variables: JSON.stringify({
        version: 2,
        global: { enabled: true, variables: [] },
        workspaces: [{ workspaceId: 'alpha', name: 'Old', enabled: true, variables: [] }],
      }),
    },
    workspaces: [{ id: 'alpha', title: 'Alpha Project', sessions: [] }],
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  let tree = await page.harness.settle();
  tree = await switchGroup(page, tree, 'ws:alpha');
  byTestId(tree, 'group-toggle').props.onClick();
  tree = await page.harness.settle();
  byTestId(tree, 'reset').props.onClick();
  tree = await page.harness.settle();
  assert.deepEqual(
    findAll(tree, (element) => element.props?.['data-testid'] === 'discard-change').map((element) => textOf(element)),
    ['切换分组「Alpha Project」的启用状态'],
  );
  byTestId(tree, 'cancel-discard').props.onClick();
  await page.harness.settle();
  await page.restore();
});

test('import asks for merge confirmation, cancels safely and appends everything on confirm', async () => {
  const exportedText = (await createHost({
    config: {
      variables: JSON.stringify({
        version: 2,
        global: {
          enabled: true,
          variables: [
            { name: 'global_new', type: 'string', value: 'GLOBAL-NEW', description: '', enabled: true },
            { name: 'api_token', type: 'secret', value: SECRET, description: '', enabled: true },
          ],
        },
        workspaces: [
          {
            workspaceId: 'alpha', name: 'Old Alpha Name', enabled: false,
            variables: [{ name: 'alpha_var', type: 'string', value: 'A', description: '', enabled: true }],
          },
          {
            workspaceId: 'gone', name: 'Gone Project', enabled: true,
            variables: [{ name: 'kept', type: 'string', value: 'K', description: '', enabled: false }],
          },
        ],
      }),
    },
    workspaces: [{ id: 'alpha', title: 'Alpha Live', sessions: ['s-alpha'] }],
  }).export()).text;

  const host = createHost({
    config: {
      variables: JSON.stringify([{ name: 'old_var', type: 'string', value: 'OLD', description: '', enabled: true }]),
    },
    workspaces: [{ id: 'alpha', title: 'Alpha Live', sessions: ['s-alpha'] }],
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  try {
    let tree = await page.harness.settle();
    tree = await chooseImportFile(page, tree, {
      name: 'backup.json', size: exportedText.length, text: async () => exportedText,
    });
    assert.ok(byTestId(tree, 'import-confirm'));
    assert.equal(byTestId(tree, 'import-confirm').props.role, 'dialog');
    assert.equal(byTestId(tree, 'import-confirm').props['aria-label'], '合并导入');
    assert.match(textOf(byTestId(tree, 'import-confirm-text')), /backup\.json/);
    assert.match(textOf(byTestId(tree, 'import-confirm-text')), /追加合并到当前变量配置/);
    assert.match(textOf(byTestId(tree, 'import-confirm-text')), /保留现有分组和变量/);
    assert.match(textOf(byTestId(tree, 'import-confirm')), /同名变量以导入文件为准/);
    assert.match(textOf(byTestId(tree, 'import-confirm')), /尚未保存的修改会先被放弃/);
    assert.equal(textOf(byTestId(tree, 'confirm-import')), '确认合并导入');
    assert.equal(savedGlobal(host)[0].name, 'old_var', 'nothing is imported before confirmation');

    byTestId(tree, 'cancel-import').props.onClick();
    tree = await page.harness.settle();
    assert.equal(byTestId(tree, 'import-confirm'), undefined);
    assert.equal(savedGlobal(host)[0].name, 'old_var');

    // An unsaved local edit is warned about and removed by the confirmed import.
    tree = await addVariable(page, tree, { name: 'unsaved_local', value: 'LOCAL' });
    assert.ok(byTestId(tree, 'unsaved'));
    tree = await chooseImportFile(page, tree, {
      name: 'backup.json', size: exportedText.length, text: async () => exportedText,
    });
    byTestId(tree, 'confirm-import').props.onClick();
    tree = await page.harness.settle();
    assert.equal(byTestId(tree, 'import-confirm'), undefined);
    assert.equal(byTestId(tree, 'unsaved'), undefined);
    assert.match(textOf(byTestId(tree, 'notice')), /已完成合并导入/);

    const saved = JSON.parse(host.saved());
    assert.equal(saved.global.enabled, true);
    assert.deepEqual(saved.global.variables.map((item) => item.name), ['old_var', 'global_new', 'api_token']);
    assert.equal(saved.global.variables[0].value, 'OLD', 'the existing variable absent from the import is kept');
    assert.equal(saved.global.variables[2].value, SECRET);
    assert.equal(saved.workspaces[0].enabled, false);
    assert.equal(saved.workspaces[0].variables[0].name, 'alpha_var');
    assert.equal(saved.workspaces[1].workspaceId, 'gone');
    assert.equal(saved.workspaces[1].variables[0].enabled, false);
    assert.doesNotMatch(JSON.stringify(tree), new RegExp(SECRET));

    tree = await switchGroup(page, tree, 'ws:alpha');
    assert.equal(textOf(byTestId(tree, 'group-name')), 'Alpha Live');
    assert.equal(byTestId(tree, 'group-toggle').props['aria-checked'], 'false');
    tree = await switchGroup(page, tree, 'ws:gone');
    assert.match(textOf(byTestId(tree, 'group-select')), /Gone Project（工作区不存在）/);
    assert.ok(byTestId(tree, 'group-missing-note'));
    assert.match(host.prompt({ session: { id: 's-alpha', header: { id: 's-alpha' } } }),
      /- global_new \(string\) = "GLOBAL-NEW"/);
  } finally {
    await page.restore();
  }
});

test('an invalid import keeps the dialog open with an error and leaves the stored groups untouched', async () => {
  const host = createHost({
    config: { variables: JSON.stringify([{ name: 'old_var', type: 'string', value: 'OLD', enabled: true }]) },
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  try {
    let tree = await page.harness.settle();
    tree = await chooseImportFile(page, tree, {
      name: 'broken.json', size: 8, text: async () => '{not json',
    });
    byTestId(tree, 'confirm-import').props.onClick();
    tree = await page.harness.settle();
    assert.ok(byTestId(tree, 'import-confirm'));
    assert.match(textOf(byTestId(tree, 'import-error')), /不是有效的 JSON/);
    assert.equal(textOf(byTestId(tree, 'confirm-import')), '确认合并导入');
    assert.equal(savedGlobal(host)[0].name, 'old_var');
    assert.equal(JSON.parse(host.saved()).length, 1, 'the previously stored legacy configuration is unchanged');
    byTestId(tree, 'cancel-import').props.onClick();
    tree = await page.harness.settle();
    assert.equal(byTestId(tree, 'import-confirm'), undefined);
  } finally {
    await page.restore();
  }
});

test('the page offers a local JSON file input for import', async () => {
  const host = createHost({
    config: { variables: JSON.stringify([{ name: 'old_var', type: 'string', value: 'OLD', enabled: true }]) },
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  try {
    let tree = await page.harness.settle();
    const input = byTestId(tree, 'import-file');
    assert.equal(input.props.type, 'file');
    assert.match(input.props.accept, /\.json/);
    tree = await chooseImportFile(page, tree, {
      name: 'selected.json', size: 20, text: async () => (await host.export()).text,
    });
    assert.match(textOf(byTestId(tree, 'import-confirm-text')), /selected\.json/);
    byTestId(tree, 'cancel-import').props.onClick();
    await page.harness.settle();
  } finally {
    await page.restore();
  }
});

test('export writes the complete configuration, including secrets, to the file and location chosen by the user', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-variable-export-'));
  const host = createHost({
    config: {
      variables: JSON.stringify({
        version: 2,
        global: {
          enabled: false,
          variables: [
            { name: 'project_name', type: 'string', value: 'My App', description: '', enabled: true },
            { name: 'api_token', type: 'secret', value: SECRET, description: '', enabled: true },
          ],
        },
        workspaces: [{
          workspaceId: 'alpha', name: 'Alpha Project', enabled: true,
          variables: [{ name: 'region', type: 'string', value: 'cn', description: '', enabled: true }],
        }],
      }),
    },
    workspaces: [{ id: 'alpha', title: 'Alpha Project', sessions: [] }],
    exportDirectory: directory,
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  try {
    let tree = await page.harness.settle();
    assert.equal(byTestId(tree, 'export').props.disabled, false);
    byTestId(tree, 'export').props.onClick();
    tree = await page.harness.settle();
    assert.ok(byTestId(tree, 'export-dialog'));
    assert.match(byTestId(tree, 'export-filename').props.value, /^dsh-variable-\d{8}-\d{6}\.json$/);
    assert.equal(fs.readdirSync(directory).length, 0, 'nothing is written before the user confirms');
    byTestId(tree, 'export-filename').props.onChange({ target: { value: 'my-variables' } });
    tree = await page.harness.settle();
    byTestId(tree, 'confirm-export').props.onClick();
    tree = await page.harness.settle();
    assert.equal(byTestId(tree, 'export-dialog'), undefined);
    const target = path.join(directory, 'my-variables.json');
    assert.equal(fs.existsSync(target), true, 'the Host wrote to the chosen directory');
    const document = JSON.parse(fs.readFileSync(target, 'utf8'));
    assert.equal(document.format, 'dsh-variable');
    assert.equal(document.version, 2);
    assert.equal(document.global.enabled, false);
    assert.equal(document.global.variables[1].value, SECRET);
    assert.equal(document.workspaces.length, 1);
    assert.equal(document.workspaces[0].workspaceId, 'alpha');
    assert.equal(document.workspaces[0].variables[0].value, 'cn');
    assert.match(textOf(byTestId(tree, 'notice')), /my-variables\.json/);
    assert.match(textOf(byTestId(tree, 'notice')), /敏感变量明文/);
    assert.doesNotMatch(JSON.stringify(tree), new RegExp(SECRET));
    assert.equal(host.state.restarts, 0, 'export does not rewrite the configuration');

    // A second export to the same filename refuses to overwrite silently.
    byTestId(tree, 'export').props.onClick();
    tree = await page.harness.settle();
    byTestId(tree, 'export-filename').props.onChange({ target: { value: 'my-variables' } });
    tree = await page.harness.settle();
    byTestId(tree, 'confirm-export').props.onClick();
    tree = await page.harness.settle();
    assert.ok(byTestId(tree, 'export-dialog'));
    assert.match(textOf(byTestId(tree, 'export-error')), /已存在同名文件/);
    assert.equal(textOf(byTestId(tree, 'confirm-export')), '选择目录并导出');
    byTestId(tree, 'cancel-export').props.onClick();
    tree = await page.harness.settle();
    assert.equal(byTestId(tree, 'export-dialog'), undefined);
  } finally {
    await page.restore();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('cancelling the system directory picker keeps the export dialog open for retry', async () => {
  const host = createHost({
    config: { variables: JSON.stringify([{ name: 'saved', type: 'string', value: 'S', enabled: true }]) },
    exportDirectory: null,
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  try {
    let tree = await page.harness.settle();
    byTestId(tree, 'export').props.onClick();
    tree = await page.harness.settle();
    byTestId(tree, 'confirm-export').props.onClick();
    tree = await page.harness.settle();
    assert.ok(byTestId(tree, 'export-dialog'), 'the modal remains after cancelling the folder chooser');
    assert.equal(byTestId(tree, 'export-error'), undefined);
    assert.equal(byTestId(tree, 'confirm-export').props.disabled, false);
    assert.equal(byTestId(tree, 'notice'), undefined);
    byTestId(tree, 'cancel-export').props.onClick();
    tree = await page.harness.settle();
    assert.equal(byTestId(tree, 'export-dialog'), undefined);
  } finally {
    await page.restore();
  }
});

test('export is disabled while edits are unsaved and becomes available after discarding them', async () => {
  const host = createHost({
    config: { variables: JSON.stringify([{ name: 'saved', type: 'string', value: 'S', enabled: true }]) },
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  let tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'export').props.disabled, false);
  tree = await addVariable(page, tree, { name: 'unsaved', value: 'U' });
  assert.equal(byTestId(tree, 'export').props.disabled, true);
  assert.match(byTestId(tree, 'export').props.title, /请先保存或放弃未保存的修改/);
  byTestId(tree, 'reset').props.onClick();
  tree = await page.harness.settle();
  byTestId(tree, 'confirm-discard').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'export').props.disabled, false);
  await page.restore();
});

test('deleting a workspace group asks first, removes it from the draft and persists only after Save', async () => {
  const entry = (name, value) => ({ name, type: 'string', value, description: '', enabled: true });
  const host = createHost({
    config: {
      variables: JSON.stringify({
        version: 2,
        global: { enabled: true, variables: [entry('global_var', 'G')] },
        workspaces: [
          {
            workspaceId: 'alpha', name: 'Alpha Snapshot', enabled: true,
            variables: [entry('alpha_one', 'A1'), entry('alpha_two', 'A2')],
          },
          {
            workspaceId: 'beta', name: 'Beta Snapshot', enabled: true,
            variables: [entry('beta_one', 'B1')],
          },
        ],
      }),
    },
    workspaces: [
      { id: 'alpha', title: 'Alpha Project', sessions: ['s-alpha'] },
      { id: 'beta', title: 'Beta Project', sessions: ['s-beta'] },
    ],
  });
  const page = mountPage({ fetchImpl: fetchFromHost(host) });
  let tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'delete-group'), undefined, 'the default group cannot be deleted');

  tree = await switchGroup(page, tree, 'ws:alpha');
  assert.equal(rows(tree).length, 2);
  assert.equal(textOf(byTestId(tree, 'delete-group')), '删除分组');
  byTestId(tree, 'delete-group').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'delete-group-dialog').props.role, 'dialog');
  assert.match(textOf(byTestId(tree, 'delete-group-question')), /Alpha Project/);
  assert.match(textOf(byTestId(tree, 'delete-group-question')), /2 条变量/);
  assert.match(textOf(byTestId(tree, 'delete-group-dialog')), /仍需点击「保存」才会持久化/);
  assert.equal(rows(tree).length, 2, 'nothing is removed before confirmation');
  assert.equal(JSON.parse(host.saved()).workspaces.length, 2);

  byTestId(tree, 'cancel-delete-group').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'delete-group-dialog'), undefined);
  assert.equal(byTestId(tree, 'group-select').props.value, 'ws:alpha');
  assert.equal(rows(tree).length, 2);
  assert.equal(JSON.parse(host.saved()).workspaces.length, 2);

  byTestId(tree, 'delete-group').props.onClick();
  tree = await page.harness.settle();
  byTestId(tree, 'confirm-delete-group').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'delete-group-dialog'), undefined);
  assert.equal(byTestId(tree, 'group-select').props.value, 'global');
  assert.deepEqual(
    findAll(byTestId(tree, 'group-select'), (element) => element.type === 'option').map((option) => textOf(option)),
    ['全局（默认）', 'Beta Project'],
  );
  assert.deepEqual(rows(tree).map((_, index) => nameOfRow(tree, index)), ['global_var']);
  assert.ok(byTestId(tree, 'unsaved'));
  assert.deepEqual(JSON.parse(host.saved()).workspaces.map((group) => group.workspaceId), ['alpha', 'beta'],
    'the stored configuration waits for Save');

  byTestId(tree, 'save').props.onClick();
  tree = await page.harness.settle();
  assert.equal(byTestId(tree, 'unsaved'), undefined);
  assert.deepEqual(JSON.parse(host.saved()).workspaces.map((group) => group.workspaceId), ['beta']);
  const alphaPrompt = host.prompt({ session: { id: 's-alpha', header: { id: 's-alpha' } } });
  assert.match(alphaPrompt, /global_var/);
  assert.doesNotMatch(alphaPrompt, /alpha_one|alpha_two/);
  await page.restore();
});
