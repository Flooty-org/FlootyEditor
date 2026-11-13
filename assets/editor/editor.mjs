import { EditorState } from './codemirror-editor.mjs';
import { editorExtensions } from './codemirror-editor.mjs';
import { EditorView } from './codemirror-editor.mjs';

const debounce = (fn, delay = 150) => {
  let timer = 0;
  return (...args) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), delay);
  };
};

function callJulia(name, args) {
  if (typeof window.callJulia !== 'function') return Promise.resolve(null);
  try {
    return Promise.resolve(window.callJulia(name, args));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function createEditor(root, options = {}) {
  const session = options.session || 'editor';
  const initialDoc = options.doc || '';
  const treeHidden = options.treeHidden === true;
  const host = document.createElement('div');
  host.className = 'flooty-editor';
  host.dataset.session = session;
  host.innerHTML = [
    '<div id="editorToolbar" class="editor-toolbar">',
      '<button id="editorToggleTree" class="tool-button" title="Toggle file explorer" aria-label="Toggle file explorer">▣</button>',
      '<button id="editorDiffToggle" class="tool-button" title="Toggle git diff view (not wired yet)" aria-label="Toggle git diff view">',
      '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="4" cy="4" r="2.1"/><circle cx="4" cy="12" r="2.1"/><circle cx="12" cy="8" r="2.1"/><path d="M4 6.1v3.8M6.1 4h2M6.1 12h2"/></svg>',
      '</button>',
      '<button id="editorWrapToggle" class="tool-button wrap-toggle" title="Disable word wrap" aria-label="Toggle word wrap" aria-pressed="true">',
      '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4h11"/><path d="M2.5 8h8.5a2 2 0 1 1 0 4H8"/><path d="M9.6 10.4 8 12l1.6 1.6"/><path d="M2.5 12h3"/></svg>',
      '</button>',
      '<button id="editorSave" class="tool-button primary" title="Save" aria-label="Save">Save</button>',
      '<button id="editorExport" class="tool-button" title="Export PDF" aria-label="Export PDF">Export</button>',
      '<div id="editorHeading" class="editor-heading"><div id="editorFileName" class="editor-file-name">Untitled.typ</div><div id="editorFilePath" class="editor-file-path">No file</div></div>',
      '<div id="editorDirty" class="editor-dirty" title="Unsaved changes">●</div>',
    '</div>',
    '<aside id="editorTree" class="editor-tree" aria-label="Project files">',
      '<div class="editor-tree-header"><span>Files</span><button id="editorRefreshFiles" class="icon-button" title="Refresh files" aria-label="Refresh files">↻</button></div>',
      '<div id="editorTreeRoot" class="editor-tree-root" title="No folder">Drop a folder here or drag it in</div>',
      '<div id="editorFileList" class="editor-file-list" role="tree" aria-label="Files"></div>',
    '</aside>',
    '<div id="editorHost" class="editor-host"><div id="editorMount" class="editor-mount"></div></div>',
    '<div id="editorStatus" class="editor-status" role="status">Ready</div>'
  ].join('');
  if (treeHidden) host.classList.add('tree-hidden');
  if (treeHidden) host.querySelector('#editorToggleTree')?.remove();
  root.appendChild(host);

  const pasteHandler = EditorView.domEventHandlers({
    paste(event, viewInstance) {
      const text = event.clipboardData && event.clipboardData.getData('text/plain');
      if (!text) return false;
      event.preventDefault();
      const selection = viewInstance.state.selection.main;
      viewInstance.dispatch({
        changes: { from: selection.from, to: selection.to, insert: text },
        selection: { anchor: selection.from + text.length },
        scrollIntoView: true
      });
      return true;
    }
  });

  let wordWrap = true;
  try { wordWrap = localStorage.getItem('flooty.editor.wrap') !== 'false'; } catch (e) {}
  const wrapExtensions = () => wordWrap
    ? [...editorExtensions, pasteHandler, EditorView.lineWrapping]
    : [...editorExtensions, pasteHandler];

  const mount = host.querySelector('#editorMount');
  const fileNameEl = host.querySelector('#editorFileName');
  const filePathEl = host.querySelector('#editorFilePath');
  const dirtyEl = host.querySelector('#editorDirty');
  const statusEl = host.querySelector('#editorStatus');
  const treeEl = host.querySelector('#editorTree');
  const treeRootEl = host.querySelector('#editorTreeRoot');
  const listEl = host.querySelector('#editorFileList');
  const state = {
    currentPath: null,
    currentName: null,
    dirty: false,
    ready: false,
    applyingExternalChange: false,
    fileTreeVisible: !treeHidden,
    treeRoot: null
  };

  const updateDirty = (dirty) => {
    state.dirty = Boolean(dirty);
    host.classList.toggle('is-dirty', state.dirty);
    dirtyEl.hidden = !state.dirty;
    if (!state.dirty && statusEl.dataset.kind !== 'error') setStatus('Ready');
  };
  const setStatus = (text, kind = 'info') => {
    statusEl.dataset.kind = kind;
    statusEl.textContent = String(text || '');
  };
  const updateHeading = (path = state.currentPath) => {
    if (path) {
      const parts = String(path).split(/[\\/]/).filter(Boolean);
      fileNameEl.textContent = parts[parts.length - 1] || 'Untitled.typ';
      filePathEl.textContent = String(path);
    } else {
      fileNameEl.textContent = 'Untitled.typ';
      filePathEl.textContent = 'No file';
    }
  };
  const selectTreeItem = (path) => {
    listEl.querySelectorAll('.editor-file').forEach(item => item.classList.toggle('selected', item.dataset.path === path));
  };
  const sendChange = debounce((content) => {
    if (state.applyingExternalChange) return;
    callJulia('flootyEditorEvent', JSON.stringify({ kind: 'change', session, path: state.currentPath, content }))
      .catch(error => setStatus(String(error && error.message || error), 'error'));
  }, 160);
  const sendSelection = debounce((selection) => {
    callJulia('flootyEditorEvent', JSON.stringify({ kind: 'selection', session, path: state.currentPath, ...selection }))
      .catch(() => {});
  }, 120);

  const view = new EditorView({
    parent: mount,
    state: EditorState.create({ doc: initialDoc, extensions: wrapExtensions() }),
    dispatch(transaction) {
      const previous = view.state.doc.toString();
      view.update([transaction]);
      const next = view.state.doc.toString();
      if (next !== previous && !state.applyingExternalChange) {
        updateDirty(true);
        sendChange(next);
      }
      if (transaction.selectionSet) {
        const selection = view.state.selection.main;
        const before = view.state.doc.sliceString(0, selection.from);
        const beforeLine = before.split('\n');
        const startLine = beforeLine.length;
        const startCol = beforeLine[beforeLine.length - 1].length;
        sendSelection({ from: selection.from, to: selection.to, line: startLine, column: startCol + 1 });
      }
    }
  });

  const setDocument = ({ path = null, content = '', language = 'typst', saved = true } = {}) => {
    state.applyingExternalChange = true;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: String(content || '') }, selection: { anchor: 0 } });
    state.applyingExternalChange = false;
    state.currentPath = path ? String(path) : null;
    state.currentName = state.currentPath ? state.currentPath.split(/[\\/]/).filter(Boolean).pop() : null;
    updateHeading(state.currentPath);
    updateDirty(!saved);
    selectTreeItem(state.currentPath);
    refreshFiles();
    view.focus();
  };
  const getDocument = () => ({ path: state.currentPath, content: view.state.doc.toString(), dirty: state.dirty });
  const revealFile = ({ path, kind, error = '' }) => {
    listEl.querySelectorAll('.editor-file').forEach(item => item.classList.remove('compile-error', 'compile-warning'));
    if (!path) return;
    const item = listEl.querySelector(`[data-path="${CSS.escape(String(path))}"]`);
    if (item) item.classList.add(kind === 'warning' ? 'compile-warning' : 'compile-error');
    setStatus(error || `${path} has a problem`, kind || 'error');
  };

  const toggleTree = host.querySelector('#editorToggleTree');
  if (toggleTree) {
    toggleTree.addEventListener('click', () => {
      state.fileTreeVisible = !state.fileTreeVisible;
      host.classList.toggle('tree-hidden', !state.fileTreeVisible);
      view.focus();
    });
  }
  const doSave = () => {
    if (state.currentPath) {
      setStatus('Saving…');
      callJulia('flootyEditorEvent', JSON.stringify({ kind: 'save', session, path: state.currentPath, content: view.state.doc.toString() }))
        .then(result => {
          if (result && result.ok === false) throw new Error(result.error || 'save failed');
          updateDirty(false);
          setStatus('Saved');
        })
        .catch(error => setStatus(String(error && error.message || error), 'error'));
    } else {
      callJulia('flootyEditorEvent', JSON.stringify({ kind: 'saveAs', session, content: view.state.doc.toString() }))
        .then(result => { if (result && result.path) setDocument(result); })
        .catch(error => setStatus(String(error && error.message || error), 'error'));
    }
    return true;
  };
  const diffToggle = host.querySelector('#editorDiffToggle');
  if (diffToggle) {
    try {
      if (localStorage.getItem('flooty.editor.diffOn') === 'true') diffToggle.classList.add('diff-on');
    } catch (e) {}
    diffToggle.addEventListener('click', () => {
      diffToggle.classList.toggle('diff-on');
      try { localStorage.setItem('flooty.editor.diffOn', String(diffToggle.classList.contains('diff-on'))); } catch (e) {}
    });
  }
  const wrapToggle = host.querySelector('#editorWrapToggle');
  const syncWrapToggle = () => {
    wrapToggle.classList.toggle('is-on', wordWrap);
    wrapToggle.setAttribute('aria-pressed', String(wordWrap));
    const label = wordWrap ? 'Disable word wrap' : 'Enable word wrap';
    wrapToggle.title = label;
    wrapToggle.setAttribute('aria-label', label);
  };
  syncWrapToggle();
  wrapToggle.addEventListener('click', () => {
    wordWrap = !wordWrap;
    const scrollTop = view.scrollDOM.scrollTop;
    view.setState(EditorState.create({
      doc: view.state.doc,
      selection: view.state.selection,
      extensions: wrapExtensions()
    }));
    view.scrollDOM.scrollTop = scrollTop;
    syncWrapToggle();
    try { localStorage.setItem('flooty.editor.wrap', String(wordWrap)); } catch (e) {}
    view.focus();
  });
  host.querySelector('#editorSave').addEventListener('click', doSave);
  // CodeMirror's bundled keymap has no Mod-s; save at the host level so
  // Ctrl+S (Linux/Win) and Cmd+S (macOS) both work while the editor has focus.
  host.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && String(event.key).toLowerCase() === 's') {
      event.preventDefault();
      event.stopPropagation();
      doSave();
    }
  }, true);
  host.querySelector('#editorExport').addEventListener('click', () => {
    setStatus('Exporting PDF…');
    callJulia('flootyTypstExport', JSON.stringify({ session, path: state.currentPath }))
      .then(result => { if (result && result.ok === false) throw new Error(result.error || 'export failed'); setStatus('Exported PDF'); })
      .catch(error => setStatus(String(error && error.message || error), 'error'));
  });
  host.querySelector('#editorRefreshFiles').addEventListener('click', () => refreshFiles());
  function fileRoot(path) {
    const raw = String(path || '');
    if (!raw || raw === '/') return '/';
    const parts = raw.split(/[\/]/).filter(Boolean);
    return raw.startsWith('/')
      ? (parts.length > 1 ? '/' + parts.slice(0, -1).join('/') : '/')
      : (parts.length > 1 ? parts.slice(0, -1).join('/') : '.');
  }
  function updateTreeRoot() {
    if (!treeRootEl) return;
    const root = state.treeRoot;
    if (!root) {
      treeRootEl.textContent = 'Drop a folder here or drag it in';
      treeRootEl.title = 'Drop a folder here or drag it in';
      treeEl.dataset.root = '';
      return;
    }
    const normalized = String(root).replace(/\\/g, '/');
    const separator = normalized.lastIndexOf('/');
    const name = separator >= 0 ? normalized.slice(separator + 1) || normalized : normalized;
    treeRootEl.textContent = name;
    treeRootEl.title = normalized;
    treeEl.dataset.root = normalized;
  }

  function refreshFiles() {
    if (!state.currentPath) return;
    state.treeRoot = state.treeRoot || fileRoot(state.currentPath);
    updateTreeRoot();

    callJulia('flootyEditorListFiles', JSON.stringify({ session, path: state.currentPath, root: state.treeRoot }))
      .then(result => {
        if (result && Array.isArray(result.files)) api.refreshTree(result.files);
      })
      .catch(error => setStatus(String(error && error.message || error), 'error'));
  }
  function toggleDirectory(path) {
    if (!state.treeRoot) return;
    callJulia('flootyEditorToggleDirectory', JSON.stringify({ session, root: state.treeRoot, path }))
      .then(result => {
        if (result && Array.isArray(result.files)) api.refreshTree(result.files);
      })
      .catch(error => setStatus(String(error && error.message || error), 'error'));
  }
  listEl.addEventListener('click', event => {
    const button = event.target.closest('.editor-file');
    if (!button) return;
    event.preventDefault();
    if (button.classList.contains('is-dir')) {
      toggleDirectory(button.dataset.path);
      return;
    }
    selectTreeItem(button.dataset.path);
    callJulia('flootyEditorEvent', JSON.stringify({ kind: 'open', session, path: button.dataset.path }))
      .catch(error => setStatus(String(error && error.message || error), 'error'));
  });
  const api = {
    session,
    host,
    view,
    setDocument,
    getDocument,
    revealFile,
    refreshTree(files = []) {
      listEl.replaceChildren();
      const entries = Array.isArray(files) ? files : [];
      if (entries.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'editor-tree-empty';
        empty.textContent = 'Nothing here yet';
        listEl.appendChild(empty);
        return;
      }
      for (const entry of entries) {
        const button = document.createElement('button');
        const isDirectory = Boolean(entry.isDir);
        const expanded = Boolean(entry.expanded);
        button.className = 'editor-file' + (isDirectory ? ' is-dir' : '');
        button.type = 'button';
        button.dataset.path = entry.path;
        button.setAttribute('aria-expanded', isDirectory ? String(expanded) : 'false');
        const icon = isDirectory ? (expanded ? '▾' : '▸') : '◆';
        button.innerHTML = `<span class="editor-file-icon">${icon}</span><span class="editor-file-name">${String(entry.name || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[c]))}</span>`;
        button.style.paddingLeft = `${10 + Math.max(0, Number(entry.depth) || 0) * 15}px`;
        if (entry.path === state.currentPath) button.classList.add('selected');
        listEl.appendChild(button);
      }
    },
    setStatus,
    focus: () => view.focus(),
    destroy: () => { view.destroy(); host.remove(); }
  };
  state.ready = true;
  setStatus('Ready');
  return api;
}
