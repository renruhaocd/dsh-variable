/**
 * dsh-variable — Host half.
 *
 * Owns the variables a user configures in Settings → 变量配置, persists them in
 * this plugin's own row configuration, and hands the enabled ones in scope to
 * the model through one system-prompt section re-read before every model step.
 *
 * Three rules shape the code:
 *
 * 1. A variable value never reaches a log, an error message, or a diagnostic.
 *    Issues carry a code, a group id and an entry name. The ordinary settings
 *    list masks secrets; only reveal, export and import carry real values.
 * 2. Nothing here may break a session. The prompt section is registered with
 *    `interpolate: false` and its text callback cannot throw.
 * 3. Configuration is read from the live Loader entry on every use, so a saved
 *    change applies to the next model request without restarting the application.
 */

import {
  GLOBAL_GROUP_ID,
  LIMITS,
  VARIABLE_TYPES,
  buildExportDocument,
  emptyGlobalGroup,
  filterIssuesForWorkspace,
  issue,
  maskForClient,
  parseImportDocument,
  parseStoredConfig,
  renderLoadFailure,
  renderPromptSection,
  selectInjectedEntries,
  serializeConfig,
  validateGroups,
  validateList,
} from './core.js';

export const name = 'dsh-variable';

/** Exact route the browser half reads and writes. */
export const ROUTE_PATH = '/api/dsh-variable/variables';

/** Export downloads the complete configuration, including secret values. */
export const EXPORT_ROUTE_PATH = '/api/dsh-variable/export';

/** Overwrite import validates a complete exported document and persists it. */
export const IMPORT_ROUTE_PATH = '/api/dsh-variable/import';

/** Stable prompt-section name: it identifies this contribution across reloads and forks. */
export const SECTION_NAME = 'dsh-variable:variables';

/** Placement after first-party guidance and before a deployment persona suffix. */
export const SECTION_ORDER = 9000;

/** Notice that precedes an updated variable list injected into a session. */
const CHANGED_NOTICE = 'The configured variables have changed; the list below replaces every earlier variable list.';

/** Row id this bundle's patch inserts; the config editor addresses the row by it. */
const ROW_ID = 'dsh-variable';

/** Read this plugin's current row configuration, preferring the live Loader entry. */
function readRowConfig(ctx, config) {
  const live = ctx.fiber?.entry?.options?.config;
  const source = live !== null && typeof live === 'object' ? { ...config, ...live } : config;
  return source !== null && typeof source === 'object' ? source : {};
}

/** Load stored groups; the caller decides what a failure means. */
function loadGroups(ctx, config) {
  return parseStoredConfig(readRowConfig(ctx, config).variables);
}

/** Find the Loader entry the config editor may write. */
function findEntry(ctx, editor) {
  const shortId = ctx.fiber?.entry?.options?.id ?? ROW_ID;
  try {
    const found = editor.entries().find((entry) => entry?.options?.id === shortId);
    if (found !== undefined) return found;
  } catch {
    // An editor without a readable entry list falls back to this plugin's own entry.
  }
  return ctx.fiber?.entry;
}

function json(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store' },
  });
}

function failure(code, message, extra = {}) {
  return { ok: false, code, message, ...extra };
}

/** Translate a config-editor rejection into something the settings page can show. */
function describePersistFailure(error) {
  const detail = typeof error?.message === 'string' ? error.message : 'unknown error';
  if (detail.includes('no longer available') || detail.includes('changed during reload')) {
    return '保存失败：插件配置项在保存期间发生了变化，请重试。';
  }
  if (detail.includes('overridden by a home patch')) {
    return '保存失败：该项配置被更高层配置覆盖，无法写入。';
  }
  return `保存失败：${detail.slice(0, 200)}`;
}

/** Current workspaces, in the registry's order. Never throws into a request. */
function workspaceList(ctx) {
  let registry;
  try {
    registry = ctx.get('workspaceRegistry');
  } catch {
    return [];
  }
  if (registry === undefined || typeof registry.list !== 'function') return [];
  try {
    const seen = new Set();
    return registry.list()
      .map((workspace) => ({
        id: typeof workspace?.id === 'string' ? workspace.id : String(workspace?.id ?? ''),
        title: typeof workspace?.title === 'string' ? workspace.title : '',
      }))
      .filter((workspace) => {
        if (workspace.id === '' || seen.has(workspace.id)) return false;
        seen.add(workspace.id);
        return true;
      });
  } catch {
    return [];
  }
}

/** Add live titles/availability and mask every secret before a list response. */
function decorateGroups(groups, workspaces) {
  const byId = new Map(workspaces.map((workspace) => [workspace.id, workspace]));
  return (Array.isArray(groups) ? groups : []).map((group) => {
    if (group.kind === 'global') {
      return {
        ...group,
        available: true,
        variables: maskForClient(Array.isArray(group.variables) ? group.variables : []),
      };
    }
    const workspace = byId.get(group.workspaceId);
    return {
      ...group,
      // The group is named after its workspace. A snapshot keeps the name of a
      // workspace that no longer exists or was imported from another install.
      name: workspace === undefined ? (group.name ?? '') : workspace.title,
      available: workspace !== undefined,
      variables: maskForClient(Array.isArray(group.variables) ? group.variables : []),
    };
  });
}

function buildClientState(ctx, groups, { issues = [], loadError = null } = {}) {
  const workspaces = workspaceList(ctx);
  const decorated = decorateGroups(groups, workspaces);
  const global = decorated.find((group) => group.kind === 'global');
  return {
    ok: true,
    // `variables` remains the masked default group for older clients.
    variables: global === undefined ? [] : global.variables,
    groups: decorated,
    workspaces,
    issues,
    loadError,
    types: VARIABLE_TYPES,
    limits: LIMITS,
  };
}

function sessionIdentifier(session) {
  if (typeof session?.id === 'string' && session.id !== '') return session.id;
  return typeof session?.header?.id === 'string' ? session.header.id : '';
}

/**
 * The workspace a session belongs to. Subagent and side sessions inherit the
 * workspace of their parent when the workspace registry accounts only the
 * parent.
 */
function workspaceIdForSession(ctx, session) {
  if (session === undefined || session === null) return null;
  let registry;
  try {
    registry = ctx.get('workspaceRegistry');
  } catch {
    return null;
  }
  if (registry === undefined || typeof registry.resolveBySession !== 'function') return null;
  let sessions;
  try {
    sessions = ctx.get('sessions');
  } catch {
    sessions = undefined;
  }
  const seen = new Set();
  const lookup = (id) => {
    if (typeof id !== 'string' || id === '' || seen.has(id)) return null;
    seen.add(id);
    try {
      const workspace = registry.resolveBySession(id);
      return typeof workspace?.id === 'string' && workspace.id !== '' ? workspace.id : null;
    } catch {
      return null;
    }
  };

  let current = session;
  for (let depth = 0; depth < 32 && current !== undefined && current !== null; depth += 1) {
    const direct = lookup(sessionIdentifier(current));
    if (direct !== null) return direct;
    const parentId = typeof current?.header?.parentSession === 'string' ? current.header.parentSession : '';
    if (parentId === '') return null;
    const inherited = lookup(parentId);
    if (inherited !== null) return inherited;
    current = typeof sessions?.get === 'function' ? sessions.get(parentId) : undefined;
  }
  return null;
}

/** The text of the prompt section for this session's scope; never throws. */
export function promptSectionText(ctx, config, context = {}) {
  try {
    const loaded = loadGroups(ctx, config);
    const workspaceId = workspaceIdForSession(ctx, context?.session);
    const entries = selectInjectedEntries(loaded.groups, workspaceId);
    const scoped = filterIssuesForWorkspace(loaded.issues, workspaceId);
    // A document that could not be parsed at all is reported beside skipped rows.
    const issues = loaded.loadError === null ? scoped : [loaded.loadError, ...scoped];
    return renderPromptSection(entries, issues);
  } catch {
    return renderLoadFailure();
  }
}

/**
 * Answer `GET`: the list the browser may see, plus diagnostics.
 *
 * With `?reveal=<name>` it answers one stored secret's value instead: the list
 * stays masked, and a value reaches the browser only when the user opens that
 * secret for editing. The response carries no other entry and no echo of the
 * name in an error.
 */
function handleGet(ctx, config, request) {
  let reveal = null;
  let groupId = GLOBAL_GROUP_ID;
  try {
    const params = new URL(request.url).searchParams;
    reveal = params.get('reveal');
    groupId = params.get('group') || GLOBAL_GROUP_ID;
  } catch {
    reveal = null;
  }
  let loaded;
  try {
    loaded = loadGroups(ctx, config);
  } catch {
    if (reveal !== null && reveal !== '') {
      return json(failure('stored_unreadable', '读取变量配置失败，无法查看敏感值。'), 500);
    }
    return json(buildClientState(ctx, [emptyGlobalGroup()], {
      issues: [],
      loadError: issue('stored_unreadable', { groupId: GLOBAL_GROUP_ID }),
    }));
  }
  if (reveal !== null && reveal !== '') {
    const group = loaded.groups.find((candidate) => candidate.id === groupId);
    const found = group?.variables.find((entry) => entry.name === reveal && entry.type === 'secret');
    if (found === undefined) return json(failure('NOT_FOUND', '没有找到该敏感变量。'), 404);
    return json({ ok: true, value: found.value });
  }
  return json(buildClientState(ctx, loaded.groups, {
    issues: loaded.issues,
    loadError: loaded.loadError,
  }));
}

/** Persist the complete variable text; returns a failure response or null. */
async function persistVariables(ctx, text) {
  const editor = ctx.get('configEditor');
  const entry = editor === undefined ? undefined : findEntry(ctx, editor);
  if (editor === undefined || entry === undefined) {
    return json(failure('PERSIST_UNAVAILABLE', '当前运行环境无法保存插件配置，变量未保存。'), 503);
  }
  try {
    await editor.edit(entry, (current) => ({ ...current, variables: text }));
  } catch (error) {
    return json(failure('PERSIST_FAILED', describePersistFailure(error)), 500);
  }
  return null;
}

/** Answer `POST`: validate the submitted list, persist it, and report the result. */
async function handlePost(ctx, config, request) {
  let payload;
  try {
    payload = await request.json();
  } catch {
    return json(failure('BAD_REQUEST', '请求不是有效的 JSON。'), 400);
  }
  const isObject = payload !== null && typeof payload === 'object' && !Array.isArray(payload);
  const hasGroups = isObject && Object.hasOwn(payload, 'groups');
  const submitted = isObject ? payload.variables : undefined;

  let previousGroups = [emptyGlobalGroup()];
  try {
    previousGroups = loadGroups(ctx, config).groups;
  } catch {
    previousGroups = [emptyGlobalGroup()];
  }

  let validatedGroups;
  let errors;
  if (hasGroups) {
    const validated = validateGroups(payload.groups, { previous: previousGroups });
    validatedGroups = validated.groups;
    errors = validated.errors;
  } else {
    // Older clients submit only the default list. Keep every workspace group
    // and replace the default group's variables.
    const global = previousGroups.find((group) => group.kind === 'global');
    const validated = validateList(submitted, {
      previous: global?.variables ?? [],
      groupId: GLOBAL_GROUP_ID,
    });
    errors = validated.errors;
    validatedGroups = previousGroups.map((group) => (group.kind === 'global'
      ? { ...group, variables: validated.entries }
      : group));
  }
  if (errors.length > 0) {
    return json(
      failure('VALIDATION_FAILED', errors[0]?.message ?? '变量配置无效。', { errors }),
      400,
    );
  }

  const text = serializeConfig(validatedGroups);
  if (text.length > LIMITS.storedMaxLength) {
    return json(failure('VALIDATION_FAILED', '变量配置总长度超出上限。', {
      errors: [issue('stored_too_long')],
    }), 400);
  }

  const persistFailure = await persistVariables(ctx, text);
  if (persistFailure !== null) return persistFailure;

  return json(buildClientState(ctx, validatedGroups, {
    issues: [],
    loadError: null,
  }));
}

/** GET: the complete pretty-printed export document (contains secret values). */
async function handleExport(ctx, config, request) {
  if (request.method !== 'GET') {
    return json(failure('METHOD_NOT_ALLOWED', '不支持的请求方法。'), 405);
  }
  let loaded;
  try {
    loaded = loadGroups(ctx, config);
  } catch {
    return json(failure('STORED_UNREADABLE', '读取变量配置失败，无法导出。'), 500);
  }
  if (loaded.loadError !== null) {
    return json(failure('STORED_UNREADABLE', '已保存的变量配置无法读取，无法导出。'), 500);
  }
  // Exported group names follow the live workspace titles, just like the page.
  const liveNames = new Map(workspaceList(ctx).map((workspace) => [workspace.id, workspace.title]));
  const groups = loaded.groups.map((group) => (
    group.kind === 'workspace' && liveNames.has(group.workspaceId)
      ? { ...group, name: liveNames.get(group.workspaceId) }
      : group
  ));
  const text = `${JSON.stringify(buildExportDocument(groups), null, 2)}\n`;
  return new Response(text, {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

/** POST: validate a complete exported document and overwrite every group. */
async function handleImport(ctx, config, request) {
  if (request.method !== 'POST') {
    return json(failure('METHOD_NOT_ALLOWED', '不支持的请求方法。'), 405);
  }
  let payload;
  try {
    payload = await request.json();
  } catch {
    return json(failure('BAD_REQUEST', '请求不是有效的 JSON。'), 400);
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)
    || typeof payload.content !== 'string') {
    return json(failure('BAD_REQUEST', '缺少导入文件内容。'), 400);
  }
  const parsed = parseImportDocument(payload.content);
  if (!parsed.ok) {
    return json(
      failure('IMPORT_INVALID', parsed.errors[0]?.message ?? '导入文件无效。', { errors: parsed.errors }),
      400,
    );
  }
  const persistFailure = await persistVariables(ctx, serializeConfig(parsed.groups));
  if (persistFailure !== null) return persistFailure;
  return json(buildClientState(ctx, parsed.groups, { issues: [], loadError: null }));
}

async function handle(ctx, config, request) {
  try {
    if (request.method === 'GET') return handleGet(ctx, config, request);
    if (request.method === 'POST') return await handlePost(ctx, config, request);
    return json(failure('METHOD_NOT_ALLOWED', '不支持的请求方法。'), 405);
  } catch {
    // A route failure must stay a route failure: it reports a code, never a value.
    return json(failure('INTERNAL_ERROR', '变量配置请求处理失败。'), 500);
  }
}

async function handleExportRequest(ctx, config, request) {
  try {
    return await handleExport(ctx, config, request);
  } catch {
    return json(failure('INTERNAL_ERROR', '导出变量配置失败。'), 500);
  }
}

async function handleImportRequest(ctx, config, request) {
  try {
    return await handleImport(ctx, config, request);
  } catch {
    return json(failure('INTERNAL_ERROR', '导入变量配置失败。'), 500);
  }
}

/**
 * Mount the plugin.
 *
 * Both services are optional: a profile without a browser connection still gets
 * the prompt section, and a profile without the system-prompt registry still
 * gets the settings route.
 *
 * @param {object} ctx - the plugin context.
 * @param {object} [config] - the row's configuration at activation.
 */
export function apply(ctx, config = {}) {
  ctx.inject(['connection'], (scope) => {
    scope.effect(
      () => scope.connection.fetch.register({
        path: ROUTE_PATH,
        methods: ['GET', 'POST'],
        requestBody: 'buffered',
        fetch: (request) => handle(ctx, config, request),
      }),
      'dsh-variable: variables route',
    );
    scope.effect(
      () => scope.connection.fetch.register({
        path: EXPORT_ROUTE_PATH,
        methods: ['GET'],
        fetch: (request) => handleExportRequest(ctx, config, request),
      }),
      'dsh-variable: export route',
    );
    scope.effect(
      () => scope.connection.fetch.register({
        path: IMPORT_ROUTE_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: (request) => handleImportRequest(ctx, config, request),
      }),
      'dsh-variable: import route',
    );
  });

  ctx.inject(['systemPrompt'], (scope) => {
    scope.effect(
      () => scope.systemPrompt.section({
        name: SECTION_NAME,
        order: SECTION_ORDER,
        // Literal text: a value that contains `{{…}}` must not reach interpolation.
        interpolate: false,
        text: (context) => promptSectionText(ctx, config, context),
        replacement: CHANGED_NOTICE,
        retirement: 'The configured variables are no longer available.',
      }),
      'dsh-variable: prompt section',
    );
  });
}
