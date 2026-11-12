import { createEditor } from './editor.mjs';

const template = `<div class="flooty-editor-shell"></div>`;

export function mountEditorLayer(host, options = {}) {
  const instances = new Map();
  const state = { current: null, mounted: null };

  if (!host.firstElementChild) {
    host.classList.add('flooty-editor-layer');
    host.innerHTML = '<link rel="stylesheet" href="/editor/editor.css" /><div id="editorLayerRoot"></div>';
  }
  const root = host.querySelector('#editorLayerRoot');

  function activate(sessionId) {
    if (state.current === sessionId && state.mounted) return state.mounted;
    for (const [id, instance] of instances) {
      instance.section.hidden = id !== sessionId;
    }
    let instance = instances.get(sessionId);
    if (instance) {
      state.current = sessionId;
      state.mounted = instance;
      return instance;
    }
    const section = document.createElement('section');
    section.dataset.session = sessionId;
    section.innerHTML = template;
    root.appendChild(section);
    const editorHost = section.querySelector('.flooty-editor-shell');
    const api = createEditor(editorHost, { session: sessionId, doc: '', treeHidden: !!(options && options.treeHidden) });
    instance = { section, api };
    instances.set(sessionId, instance);
    state.current = sessionId;
    state.mounted = instance;
    return instance;
  }

  function unmount(sessionId = null) {
    if (sessionId === null) {
      for (const instance of instances.values()) instance.section.hidden = true;
      state.current = null;
      state.mounted = null;
      return;
    }
    const instance = instances.get(String(sessionId));
    if (instance) {
      instance.section.hidden = true;
      if (state.current === String(sessionId)) {
        state.current = null;
        state.mounted = null;
      }
    }
  }

  function clear(sessionId) {
    const instance = instances.get(String(sessionId));
    if (!instance) return false;
    instance.api.destroy();
    instances.delete(String(sessionId));
    if (state.current === String(sessionId)) {
      state.current = null;
      state.mounted = null;
    }
    return true;
  }

  return {
    host,
    mount: activate,
    unmount,
    clear,
    api: () => state.mounted ? state.mounted.api : null,
    session: () => state.current,
    open(sessionId, file) {
      const instance = activate(String(sessionId));
      if (file) instance.api.setDocument(file);
      return instance.api;
    }
  };
}
