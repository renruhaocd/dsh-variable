/**
 * A minimal stand-in for the Cordis context the Host half runs in.
 *
 * It keeps one "profile" object as the persisted row configuration, restarts
 * the plugin whenever the config editor writes (as the Loader does for an
 * ordinary configuration field), and exposes the registered route and prompt
 * section so a test can act as the browser and as a model request.
 */
import {
  apply,
  EXPORT_ROUTE_PATH,
  IMPORT_ROUTE_PATH,
  ROUTE_PATH,
  SECTION_NAME,
} from '../../index.js';

export function createHost(options = {}) {
  const state = {
    profile: { ...(options.config ?? {}) },
    restarts: 0,
    routes: new Map(),
    sections: new Map(),
    persistError: options.persistError ?? null,
    entryThrows: options.entryThrows === true,
    services: {
      connection: true,
      systemPrompt: true,
      configEditor: true,
      workspaceRegistry: true,
      directoryPicker: options.directoryPicker !== false,
      sessions: options.sessions !== undefined,
      ...(options.services ?? {}),
    },
  };
  let instance = null;
  const workspaces = (options.workspaces ?? []).map((workspace) => ({
    id: workspace.id,
    title: workspace.title,
    sessionIds: [...(workspace.sessions ?? workspace.sessionIds ?? [])],
  }));
  const liveSessions = new Map((options.sessions ?? []).map((session) => [
    session.id,
    { id: session.id, header: { id: session.id, parentSession: session.parentSession } },
  ]));

  function build() {
    const entry = { options: { id: 'dsh-variable', name: 'dsh-variable', config: { ...state.profile } } };
    const fiber = { entry };
    if (state.entryThrows) {
      Object.defineProperty(fiber, 'entry', {
        get() { throw new Error('entry unreadable'); },
      });
    }
    const disposers = [];
    const services = {
      connection: {
        fetch: {
          register(route) {
            state.routes.set(route.path, route);
            return () => {
              if (state.routes.get(route.path) === route) state.routes.delete(route.path);
            };
          },
        },
      },
      systemPrompt: {
        section(definition) {
          state.sections.set(definition.name, definition);
          return () => {
            if (state.sections.get(definition.name) === definition) state.sections.delete(definition.name);
          };
        },
      },
      workspaceRegistry: {
        list: () => workspaces.map((workspace) => ({
          id: workspace.id,
          title: workspace.title,
          sessionIds: workspace.sessionIds,
        })),
        resolveBySession: (sessionId) => {
          const workspace = workspaces.find((candidate) => candidate.sessionIds.includes(sessionId));
          return workspace === undefined ? undefined : {
            id: workspace.id,
            title: workspace.title,
            sessionIds: workspace.sessionIds,
          };
        },
      },
      directoryPicker: {
        capability: () => options.directoryPickerCapability ?? {
          kind: 'native',
          pick: async () => (typeof options.exportDirectory === 'function'
            ? options.exportDirectory()
            : options.exportDirectory ?? null),
        },
      },
      sessions: {
        get: (sessionId) => liveSessions.get(sessionId),
      },
      configEditor: {
        entries: () => [entry],
        async edit(target, change) {
          if (state.persistError !== null) throw state.persistError;
          const next = change({ ...target.options.config }, {});
          target.options.config = next;
          state.profile = { ...next };
          state.restarts += 1;
          restart();
        },
      },
    };
    const get = (serviceName) => (state.services[serviceName] === true ? services[serviceName] : undefined);
    const effect = (register) => {
      const dispose = register();
      disposers.push(dispose);
      return () => {};
    };
    const ctx = {
      fiber,
      get,
      effect,
      inject(dependencies, callback) {
        if (!dependencies.every((dependency) => state.services[dependency] === true)) return;
        const scope = { effect, get };
        for (const dependency of dependencies) scope[dependency] = services[dependency];
        callback(scope);
      },
    };
    apply(ctx, { ...state.profile });
    return {
      dispose() {
        for (const dispose of disposers) {
          if (typeof dispose === 'function') dispose();
        }
      },
    };
  }

  function restart() {
    instance.dispose();
    instance = build();
  }

  instance = build();

  return {
    state,
    restart,
    dispose: () => instance.dispose(),
    /** The persisted row configuration text. */
    saved: () => state.profile.variables,
    /** Call the route the browser half uses. */
    async request(method, body, query = '') {
      const route = state.routes.get(ROUTE_PATH);
      if (route === undefined) throw new Error('route is not registered');
      const init = { method };
      if (body !== undefined) {
        init.body = typeof body === 'string' ? body : JSON.stringify(body);
        init.headers = { 'content-type': 'application/json' };
      }
      const response = await route.fetch(new Request(`http://host${ROUTE_PATH}${query}`, init));
      return { status: response.status, data: await response.json() };
    },
    /** Download the complete export document through the real route. */
    async export() {
      const route = state.routes.get(EXPORT_ROUTE_PATH);
      if (route === undefined) throw new Error('export route is not registered');
      const response = await route.fetch(new Request(`http://host${EXPORT_ROUTE_PATH}`, { method: 'GET' }));
      const text = await response.text();
      let data = null;
      try { data = JSON.parse(text); } catch { data = null; }
      return { status: response.status, text, data };
    },
    /** Choose the fake directory and write the export through the real route. */
    async exportToDirectory(filename = 'dsh-variable-test.json') {
      const route = state.routes.get(EXPORT_ROUTE_PATH);
      if (route === undefined) throw new Error('export route is not registered');
      const response = await route.fetch(new Request(`http://host${EXPORT_ROUTE_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ filename }),
      }));
      return { status: response.status, data: await response.json() };
    },
    /** Overwrite the configuration with the content of an exported file. */
    async import(text) {
      const route = state.routes.get(IMPORT_ROUTE_PATH);
      if (route === undefined) throw new Error('import route is not registered');
      const response = await route.fetch(new Request(`http://host${IMPORT_ROUTE_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: text }),
      }));
      return { status: response.status, data: await response.json() };
    },
    /** The registered prompt-section definition, or undefined. */
    section: () => state.sections.get(SECTION_NAME),
    /** What one model request would receive from this plugin's section. */
    prompt: (context = {}) => {
      const definition = state.sections.get(SECTION_NAME);
      return definition === undefined ? null : definition.text(context);
    },
  };
}
