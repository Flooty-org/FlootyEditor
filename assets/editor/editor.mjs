import { EditorState, EditorView, baseExtensions, languageExtensionFor } from './codemirror-editor.mjs';
import { createCommentComposer } from './review.js';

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
      '<div id="editorTabs" class="editor-tabs" role="tablist" aria-label="Open files"></div>',
      '<div id="editorDirty" class="editor-dirty" title="Unsaved changes">●</div>',
    '</div>',
    '<aside id="editorTree" class="editor-tree" aria-label="Project files">',
      '<div class="editor-tree-header"><span>Files</span><button id="editorRefreshFiles" class="icon-button" title="Refresh files" aria-label="Refresh files">↻</button></div>',
      '<div id="editorTreeRoot" class="editor-tree-root" title="No folder">Drop a folder here or drag it in</div>',
      '<div id="editorFileList" class="editor-file-list" role="tree" aria-label="Files"></div>',
    '</aside>',
    '<div id="editorHost" class="editor-host"><div id="editorMount" class="editor-mount"></div></div>',
    '<div id="editorFab" class="editor-fab">',
      '<div id="editorFabMenu" class="editor-fab-menu">',
        '<button id="editorFabSave" class="editor-fab-action" type="button" title="Save (⌘S)" aria-label="Save">',
          '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4"/><rect x="8" y="13" width="8" height="7" rx="1"/></svg>',
        '</button>',
        '<button id="editorFabWrap" class="editor-fab-action" type="button" title="Toggle word wrap" aria-label="Toggle word wrap" aria-pressed="false">',
          '<svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4h11"/><path d="M2.5 8h8.5a2 2 0 1 1 0 4H8"/><path d="M9.6 10.4 8 12l1.6 1.6"/><path d="M2.5 12h3"/></svg>',
        '</button>',
        '<button id="editorFabFont" class="editor-fab-action editor-fab-glyph" type="button" title="Font: SF Mono" aria-label="Cycle font">A</button>',
        '<button id="editorFabSizeDec" class="editor-fab-action editor-fab-glyph" type="button" title="Smaller font" aria-label="Smaller font">A−</button>',
        '<button id="editorFabSizeInc" class="editor-fab-action editor-fab-glyph" type="button" title="Larger font" aria-label="Larger font">A+</button>',
      '</div>',
      '<button id="editorFabToggle" class="editor-fab-toggle" type="button" title="Save / options" aria-label="Save and options" aria-expanded="false">',
        '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>',
        '<span class="editor-fab-dot" aria-hidden="true"></span>',
      '</button>',
    '</div>',
    '<div id="editorPalette" class="editor-palette" hidden>',
      '<div class="editor-palette-box">',
        '<input id="editorPaletteInput" class="editor-palette-input" type="text" placeholder="Go to file, switch tab, grep…" spellcheck="false" aria-label="Command palette">',
        '<div id="editorPaletteResults" class="editor-palette-results"></div>',
      '</div>',
    '</div>',
    '<button id="editorCommentBubble" class="editor-comment-bubble" type="button" title="Comment on this line" aria-label="Comment on this line" hidden>+</button>',
    '<div id="editorSelActions" class="editor-sel-actions" hidden>',
      '<button id="editorSelCopy" class="editor-sel-btn" type="button" title="Copy selection" aria-label="Copy selection">',
        '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2"/></svg>',
      '</button>',
      '<button id="editorSelLink" class="editor-sel-btn" type="button" title="Copy link (file:lines)" aria-label="Copy link to selection">',
        '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 9.5l3-3"/><path d="M7 5l1.2-1.2a2.3 2.3 0 0 1 3.3 3.3L10.3 8.3"/><path d="M9 11l-1.2 1.2a2.3 2.3 0 0 1-3.3-3.3L5.7 7.7"/></svg>',
      '</button>',
    '</div>',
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

  // Word wrap is OFF by default; opt in only if explicitly saved as "true".
  let wordWrap = false;
  try { if (localStorage.getItem('flooty.editor.wrap') === 'true') wordWrap = true; } catch (e) {}
  let currentPath = null;
  let fileEntries = [];
  // Syntax grammar chosen by file extension (Julia, Typst, TOML, JS/TS, JSON,
  // Python, Markdown, HTML/CSS, SQL, Rust, C/C++, Java, shell, YAML, …).
  const extensionsFor = (path) => {
    const lang = languageExtensionFor(path);
    const langArr = Array.isArray(lang) ? lang : [lang];
    const ext = [...baseExtensions, ...langArr.filter(Boolean), pasteHandler];
    if (wordWrap) ext.push(EditorView.lineWrapping);
    return ext;
  };

  const mount = host.querySelector('#editorMount');
  const fileNameEl = host.querySelector('#editorFileName');
  const filePathEl = host.querySelector('#editorFilePath');
  const tabsEl = host.querySelector('#editorTabs');
  const dirtyEl = host.querySelector('#editorDirty');
  const statusEl = host.querySelector('#editorStatus');
  const treeEl = host.querySelector('#editorTree');
  const treeRootEl = host.querySelector('#editorTreeRoot');
  const listEl = host.querySelector('#editorFileList');
  const bubble = host.querySelector('#editorCommentBubble');
  const selActions = host.querySelector('#editorSelActions');
  const selCopyBtn = host.querySelector('#editorSelCopy');
  const selLinkBtn = host.querySelector('#editorSelLink');
  const state = {
    currentPath: null,
    currentName: null,
    dirty: false,
    ready: false,
    applyingExternalChange: false,
    fileTreeVisible: !treeHidden,
    treeRoot: null,
    projectRoot: null
  };

  let diffOn = false;
  try { diffOn = localStorage.getItem('flooty.editor.diffOn') === 'true'; } catch (e) {}
  let diffAdded = new Set();
  let diffRemoved = new Set();
  let recentLines = new Set();
  let agentLines = new Set();
  const agentEdits = new Map();
  let recentTimer = 0;
  let bubbleLine = 0;
  let bubbleTop = 0;
  let bubbleLeft = 42;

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
  const copyText = async (text) => {
    const value = String(text || '');
    if (!value) return false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(value);
        setStatus('Copied');
        return true;
      }
    } catch (e) {}
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      setStatus(ok ? 'Copied' : 'Copy failed', ok ? 'info' : 'error');
      return ok;
    } catch (e) {
      setStatus('Copy failed', 'error');
      return false;
    }
  };
  const updateHeading = (path = state.currentPath) => {
    if (!fileNameEl || !filePathEl) return;
    if (path) {
      const parts = String(path).split(/[\\/]/).filter(Boolean);
      fileNameEl.textContent = parts[parts.length - 1] || 'Untitled.typ';
      filePathEl.textContent = String(path);
    } else {
      fileNameEl.textContent = 'Untitled';
      filePathEl.textContent = state.projectRoot || 'No file';
    }
  };
  const selectTreeItem = (path) => {
    listEl.querySelectorAll('.editor-file').forEach(item => item.classList.toggle('selected', item.dataset.path === path));
  };
  // ---- open-file tabs -------------------------------------------------------
  let openTabs = [];
  const tabName = (path) => {
    const parts = String(path || '').split(/[\\/]/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : String(path || '');
  };
  const ensureTab = (path, content) => {
    const p = String(path || '');
    if (!p) return;
    let tab = openTabs.find(t => t.path === p);
    if (!tab) { tab = { path: p, name: tabName(p), content: '' }; openTabs.push(tab); }
    if (typeof content === 'string') tab.content = content;
  };
  const openPath = (path) => {
    const p = String(path || '');
    if (!p) return;
    callJulia('flootyEditorEvent', JSON.stringify({ kind: 'open', session, path: p }))
      .catch(error => setStatus(String(error && error.message || error), 'error'));
  };
  const switchTab = (path) => {
    let p = String(path || '');
    let tab = openTabs.find(t => t.path === p);
    if (!tab) {
      // Agents (and users) often name tabs by bare filename or relative path;
      // fall back to basename / suffix matches against the open tabs.
      const base = tabName(p);
      tab = openTabs.find(t => tabName(t.path) === base ||
                               t.path.endsWith('/' + p) || t.path.endsWith('\\' + p));
      if (tab) p = tab.path;
    }
    if (!tab || p === state.currentPath) return;
    // Preserve edits in the tab we are leaving.
    const leaving = openTabs.find(t => t.path === state.currentPath);
    if (leaving) leaving.content = view.state.doc.toString();
    const content = String(tab.content || '');
    // Switch from the cached buffer: remote (SSH) files cannot be re-read on
    // this host, which is why clicking a tab previously appeared to do nothing.
    setDocument({ path: p, content, saved: true, refreshList: false });
    callJulia('flootyEditorEvent', JSON.stringify({ kind: 'select', session, path: p, content }))
      .catch(() => {});
  };
  const closeTab = (path) => {
    const p = String(path || '');
    const wasActive = state.currentPath === p;
    openTabs = openTabs.filter(t => t.path !== p);
    if (wasActive) {
      const next = openTabs[openTabs.length - 1];
      if (next) { switchTab(next.path); return; }
    }
    if (!openTabs.length) {
      // Closing the last tab must not leave the file open: clear the buffer and
      // reset the session's active path/content, then let the shell close
      // the now-empty editor pane.
      currentPath = null;
      setDocument({ path: null, content: '', saved: true, refreshList: false });
      callJulia('flootyEditorEvent', JSON.stringify({ kind: 'select', session, path: '', content: '' }))
        .catch(() => {});
      try { window.flootyOnEditorTabsEmpty && window.flootyOnEditorTabsEmpty(); } catch (e) {}
      return;
    }
    renderTabs();
  };
  function renderTabs() {
    if (!tabsEl) return;
    tabsEl.replaceChildren();
    for (const tab of openTabs) {
      const el = document.createElement('div');
      el.className = 'editor-tab' + (tab.path === state.currentPath ? ' active' : '');
      el.dataset.path = tab.path;
      el.title = tab.path;
      el.setAttribute('role', 'tab');
      const name = document.createElement('span');
      name.className = 'editor-tab-name';
      name.textContent = tab.name;
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'editor-tab-close';
      close.textContent = '×';
      close.title = 'Close file';
      close.addEventListener('click', (event) => { event.stopPropagation(); closeTab(tab.path); });
      el.addEventListener('click', () => { if (tab.path !== state.currentPath) switchTab(tab.path); });
      const children = [name];
      // Markdown tabs carry a hover-revealed eye: preview the rendered page in
      // the browser without leaving the editor (default open stays in-editor).
      if (/\.(md|markdown|mdown|mkd)$/i.test(tab.path)) {
        const eye = document.createElement('button');
        eye.type = 'button';
        eye.className = 'editor-tab-preview';
        eye.title = 'Preview in browser';
        eye.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
        eye.addEventListener('click', (event) => {
          event.stopPropagation();
          const isActive = tab.path === state.currentPath;
          const content = isActive && view ? view.state.doc.toString() : String(tab.content || '');
          if (typeof window.openMarkdownPreview === 'function') {
            window.openMarkdownPreview(content, tab.path, '');
          }
        });
        children.push(eye);
      }
      children.push(close);
      el.append(...children);
      tabsEl.appendChild(el);
    }
    // Keep the agent/backend aware of which files are open and which is active.
    window.callJulia && callJulia('flootyEditorTabsChanged', JSON.stringify({
      session,
      tabs: openTabs.map(t => ({ path: t.path, name: t.name })),
      active: state.currentPath || ''
    })).catch(() => {});
  }
  renderTabs();
  const sendChange = debounce((content) => {
    if (state.applyingExternalChange) return;
    callJulia('flootyEditorEvent', JSON.stringify({ kind: 'change', session, path: state.currentPath, content }))
      .catch(error => setStatus(String(error && error.message || error), 'error'));
  }, 160);
  const sendSelection = debounce((selection) => {
    callJulia('flootyEditorEvent', JSON.stringify({ kind: 'selection', session, path: state.currentPath, ...selection }))
      .catch(() => {});
  }, 120);

  let view = null;
  let updateCommentBubbleFromSelection = () => {};

  const applyLineHighlights = () => {
    if (!view) return;
    const lines = view.contentDOM.querySelectorAll('.cm-line');
    if (!lines.length) return;
    let firstLine = 1;
    try { firstLine = view.state.doc.lineAt(view.viewport.from).number; } catch (e) {}
    lines.forEach((lineEl, index) => {
      const lineNo = firstLine + index;
      lineEl.classList.toggle('cm-diff-add', diffOn && diffAdded.has(lineNo));
      lineEl.classList.toggle('cm-diff-del', diffOn && diffRemoved.has(lineNo));
      lineEl.classList.toggle('cm-recent-change', recentLines.has(lineNo));
      lineEl.classList.toggle('cm-agent-text', agentLines.has(lineNo));
    });
  };

  const removeAgentEdit = (key) => {
    const record = agentEdits.get(String(key));
    if (!record) return;
    window.clearTimeout(record.timer);
    record.el.remove();
    agentEdits.delete(String(key));
    const [first, last] = String(key).split('-').map(Number);
    for (let line = first; line <= last; line += 1) agentLines.delete(line);
    applyLineHighlights();
  };

  const positionAgentEdit = (record, first, last) => {
    if (!view) return;
    const start = view.state.doc.line(Math.max(1, Number(first) || 1));
    const stop = view.state.doc.line(Math.max(start.number, Number(last) || start.number));
    let startCoords = null;
    let stopCoords = null;
    try { startCoords = view.coordsAtPos(start.from); } catch (e) {}
    try { stopCoords = view.coordsAtPos(stop.to); } catch (e) {}
    if (!startCoords || !stopCoords) return;
    const hostRect = host.getBoundingClientRect();
    const top = startCoords.top - hostRect.top;
    const bottom = stopCoords.bottom - hostRect.top;
    const left = startCoords.left - hostRect.left;
    record.el.style.top = `${Math.max(0, Math.round(top))}px`;
    record.el.style.left = `${Math.max(0, Math.round(left))}px`;
    record.el.style.width = `${Math.max(24, Math.round(host.clientWidth - left - 12))}px`;
    record.el.style.height = `${Math.max(18, Math.round(bottom - top))}px`;
  };

  const showAgentEdit = (first, last) => {
    if (!view) return;
    const start = Math.max(1, Number(first) || 1);
    const stop = Math.max(start, Number(last) || start);
    const key = `${start}-${stop}`;
    if (agentEdits.has(key)) return;
    const el = document.createElement('div');
    el.className = 'editor-agent-edit';
    const highlight = document.createElement('div');
    highlight.className = 'editor-agent-edit-highlight';
    const controls = document.createElement('div');
    controls.className = 'editor-agent-edit-controls';
    const timer = document.createElement('span');
    timer.className = 'editor-agent-edit-timer';
    const accept = document.createElement('button');
    accept.type = 'button';
    accept.className = 'editor-agent-edit-accept';
    accept.textContent = '✓';
    accept.title = 'Accept agent edit';
    accept.onclick = (event) => { event.stopPropagation(); removeAgentEdit(key); };
    const reject = document.createElement('button');
    reject.type = 'button';
    reject.className = 'editor-agent-edit-reject';
    reject.textContent = '×';
    reject.title = 'Reject agent edit';
    reject.onclick = (event) => { event.stopPropagation(); removeAgentEdit(key); };
    controls.append(timer, accept, reject);
    el.append(highlight, controls);
    host.appendChild(el);
    const record = {
      el,
      timer: window.setTimeout(() => removeAgentEdit(key), 30000)
    };
    agentEdits.set(key, record);
    positionAgentEdit(record, start, stop);
    for (let line = start; line <= stop; line += 1) agentLines.add(line);
    applyLineHighlights();
  };

  const positionAgentEdits = () => {
    for (const [key, record] of agentEdits) {
      const [first, last] = String(key).split('-').map(Number);
      positionAgentEdit(record, first, last);
    }
  };

  const highlightChangedLines = (before, after, source = 'agent') => {
    window.clearTimeout(recentTimer);
    recentLines.clear();
    agentLines.clear();
    if (before === after) { applyLineHighlights(); return; }
    const a = String(before).split('\n');
    const b = String(after).split('\n');
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
    let suffix = 0;
    while (suffix < a.length - prefix && suffix < b.length - prefix &&
           a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix += 1;
    const first = prefix + 1;
    const last = b.length - suffix;
    for (let line = first; line <= last; line += 1) {
      recentLines.add(line);
      if (String(source) === 'agent') agentLines.add(line);
    }
    applyLineHighlights();
    if (String(source) === 'agent' && first <= last) showAgentEdit(first, last);
    recentTimer = window.setTimeout(() => {
      recentLines.clear();
      agentLines.clear();
      applyLineHighlights();
    }, 2200);
  };

  const refreshDiff = async () => {
    if (!view) return;
    if (!diffOn || !state.currentPath) {
      diffAdded.clear();
      diffRemoved.clear();
      applyLineHighlights();
      return;
    }
    const result = await callJulia('flootyEditorGitDiff', JSON.stringify({ session, path: state.currentPath })).catch(() => null);
    if (!result || result.success === false) {
      diffAdded.clear();
      diffRemoved.clear();
    } else {
      diffAdded = new Set((result.added || []).map(Number));
      diffRemoved = new Set((result.removed || []).map(Number));
    }
    applyLineHighlights();
  };

  view = new EditorView({
    parent: mount,
    state: EditorState.create({ doc: initialDoc, extensions: extensionsFor(null) }),
    dispatch(transaction) {
      if (!view) return;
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
        updateCommentBubbleFromSelection();
        positionSelActions();
      }
      applyLineHighlights();
    },
    domEventHandlers: {
      keydown(event, viewInstance) {
        if (event.key !== 'Tab') return false;
        event.preventDefault();
        const selection = viewInstance.state.selection.main;
        const insert = '  ';
        viewInstance.dispatch({
          changes: { from: selection.from, to: selection.to, insert },
          selection: { anchor: selection.from + insert.length }
        });
        return true;
      }
    }
  });

  const commentComposer = createCommentComposer({
    host,
    callJulia,
    getSelection: () => {
      const selection = view.state.selection.main;
      const first = view.state.doc.lineAt(selection.from).number;
      const last = view.state.doc.lineAt(selection.to).number;
      return { line: Math.min(first, last), endLine: Math.max(first, last) };
    },
    getPath: () => state.currentPath,
    getLineCoords: (line) => {
      if (!view) return null;
      const info = view.state.doc.line(Math.max(1, Number(line) || 1));
      let coords = null;
      try { coords = view.coordsAtPos(info.from); } catch (e) {}
      if (!coords) return null;
      const hostRect = host.getBoundingClientRect();
      return {
        top: coords.top - hostRect.top,
        bottom: coords.bottom - hostRect.top,
        left: coords.left - hostRect.left,
        right: coords.right - hostRect.left,
      };
    },
    getLineRangeCoords: (first, last) => {
      if (!view) return null;
      const start = view.state.doc.line(Math.max(1, Number(first) || 1));
      const stop = view.state.doc.line(Math.max(start.number, Number(last) || start.number));
      let startCoords = null;
      let stopCoords = null;
      try { startCoords = view.coordsAtPos(start.from); } catch (e) {}
      try { stopCoords = view.coordsAtPos(stop.to); } catch (e) {}
      if (!startCoords || !stopCoords) return null;
      const hostRect = host.getBoundingClientRect();
      return {
        top: startCoords.top - hostRect.top,
        bottom: stopCoords.bottom - hostRect.top,
        left: startCoords.left - hostRect.left,
        right: startCoords.right - hostRect.left,
      };
    },
    getLineElement: (line) => {
      if (!view) return null;
      try {
        const first = view.state.doc.lineAt(view.viewport.from).number;
        const lines = view.contentDOM.querySelectorAll('.cm-line');
        return lines[Math.max(0, Number(line) - first)] || null;
      } catch (e) {
        return null;
      }
    },
  });

  const hideCommentBubble = () => {
    bubbleLine = 0;
    bubble.hidden = true;
    bubble.classList.remove('is-visible');
  };

  const showCommentBubble = (line) => {
    if (!view) return;
    const lineInfo = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines)));
    let coords = null;
    try { coords = view.coordsAtPos(lineInfo.from); } catch (e) {}
    if (!coords) { hideCommentBubble(); return; }
    const hostRect = host.getBoundingClientRect();
    const mountRect = mount.getBoundingClientRect();
    const gutter = view.scrollDOM.querySelector('.cm-gutters');
    const gutterWidth = gutter ? gutter.getBoundingClientRect().width : 44;
    bubbleTop = coords.top - hostRect.top;
    bubbleLine = lineInfo.number;
    bubbleLeft = mountRect.left - hostRect.left + gutterWidth - 24;
    bubble.style.left = `${Math.max(4, bubbleLeft)}px`;
    bubble.style.top = `${Math.max(4, bubbleTop - 9)}px`;
    bubble.hidden = false;
    bubble.classList.add('is-visible');
  };

  updateCommentBubbleFromSelection = () => {
    if (!view) return;
    const selection = view.state.selection.main;
    if (selection.empty) {
      if (!bubbleLine) hideCommentBubble();
      return;
    }
    showCommentBubble(view.state.doc.lineAt(selection.from).number);
  };

  // Copy / Copy-link actions for the current selection.
  const positionSelActions = () => {
    if (!selActions || !view) return;
    const sel = view.state.selection.main;
    if (sel.empty) { selActions.hidden = true; return; }
    let coords = null;
    try { coords = view.coordsAtPos(sel.to); } catch (e) {}
    if (!coords) { try { coords = view.coordsAtPos(sel.from); } catch (e) {} }
    if (!coords) { selActions.hidden = true; return; }
    const hostRect = host.getBoundingClientRect();
    const top = coords.bottom - hostRect.top + 6;
    let left = coords.right - hostRect.left + 6;
    left = Math.min(left, hostRect.width - 72);
    selActions.style.top = `${Math.max(4, top)}px`;
    selActions.style.left = `${Math.max(4, left)}px`;
    selActions.hidden = false;
  };
  const selectionReference = () => {
    const sel = view.state.selection.main;
    const fromLine = view.state.doc.lineAt(sel.from).number;
    const toLine = view.state.doc.lineAt(sel.to).number;
    const path = state.currentPath || '';
    const name = path ? String(path).split(/[\\/]/).filter(Boolean).pop() : 'file';
    const range = toLine > fromLine ? `${fromLine}-${toLine}` : `${fromLine}`;
    const anchor = fromLine === toLine ? `L${fromLine}` : `L${fromLine}-L${toLine}`;
    const href = path ? `${encodeURI(path)}#${anchor}` : `#${anchor}`;
    return `[${name}:${range}](${href})`;
  };
  if (selActions) selActions.addEventListener('mousedown', (event) => event.preventDefault());
  if (selCopyBtn) selCopyBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    const sel = view.state.selection.main;
    copyText(view.state.sliceDoc(sel.from, sel.to));
  });
  if (selLinkBtn) selLinkBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    copyText(selectionReference());
  });
  // Keep the selection actions in sync with real (mouse/keyboard) selections,
  // independent of the transaction-dispatch path.
  document.addEventListener('selectionchange', () => {
    window.requestAnimationFrame(() => { try { positionSelActions(); } catch (e) {} });
  });

  bubble.addEventListener('mouseleave', () => {
    if (view.state.selection.main.empty) hideCommentBubble();
  });

  bubble.addEventListener('click', () => {
    const selection = view.state.selection.main;
    let first = bubbleLine;
    let last = bubbleLine;
    if (!selection.empty) {
      first = view.state.doc.lineAt(selection.from).number;
      last = view.state.doc.lineAt(selection.to).number;
    } else if (!first) {
      return;
    } else {
      const lineInfo = view.state.doc.line(first);
      view.dispatch({ selection: { anchor: lineInfo.from } });
    }
    commentComposer.open(first, last);
    hideCommentBubble();
  });

  view.scrollDOM.addEventListener('mousemove', event => {
    const rect = view.scrollDOM.getBoundingClientRect();
    const gutter = view.scrollDOM.querySelector('.cm-gutters');
    const gutterWidth = gutter ? gutter.getBoundingClientRect().width : 44;
    if (event.clientX <= rect.left + gutterWidth + 8) {
      let pos = null;
      try { pos = view.posAtCoords({ x: event.clientX, y: event.clientY }); } catch (e) {}
      if (pos !== null && pos !== undefined) {
        showCommentBubble(view.state.doc.lineAt(pos).number);
        return;
      }
    }
    if (view.state.selection.main.empty && !bubbleLine) hideCommentBubble();
  }, { passive: true });

  view.scrollDOM.addEventListener('mouseleave', event => {
    const to = event.relatedTarget;
    if (to && typeof to.closest === 'function' &&
        to.closest('.editor-comments-panel, .editor-comment-bubble')) return;
    if (view.state.selection.main.empty) hideCommentBubble();
  });

  view.contentDOM.addEventListener('click', (event) => {
    const lineEl = event.target.closest && event.target.closest('.cm-line.cm-agent-text');
    if (!lineEl) return;
    const first = view.state.doc.lineAt(view.viewport.from).number;
    const lines = [...view.contentDOM.querySelectorAll('.cm-line')];
    const line = first + lines.indexOf(lineEl);
    if (line > 0) showAgentEdit(line, line);
  });

  view.scrollDOM.addEventListener('scroll', () => {
    window.requestAnimationFrame(() => {
      applyLineHighlights();
      positionAgentEdits();
      commentComposer.reposition();
      if (!view.state.selection.main.empty) updateCommentBubbleFromSelection();
      else if (bubbleLine) showCommentBubble(bubbleLine);
      positionSelActions();
    });
  }, { passive: true });

  const setDocument = ({ path = null, content = '', language = 'typst', saved = true, projectRoot = null, source = 'viewer', refreshList = true } = {}) => {
    const before = view.state.doc.toString();
    const scrollTop = view.scrollDOM ? view.scrollDOM.scrollTop : 0;
    // Rebuild state with the grammar for this file's extension (keeps the
    // document + extensions consistent; a plain dispatch cannot change language).
    state.applyingExternalChange = true;
    view.setState(EditorState.create({ doc: String(content || ''), extensions: extensionsFor(path) }));
    state.applyingExternalChange = false;
    currentPath = path ? String(path) : null;
    if (view.scrollDOM) view.scrollDOM.scrollTop = scrollTop;
    if (projectRoot) state.projectRoot = String(projectRoot);
    state.currentPath = path ? String(path) : null;
    state.currentName = state.currentPath ? state.currentPath.split(/[\\/]/).filter(Boolean).pop() : null;
    ensureTab(state.currentPath, String(content || ''));
    renderTabs();
    updateHeading(state.currentPath);
    updateDirty(!saved);
    selectTreeItem(state.currentPath);
    highlightChangedLines(before, String(content || ''), String(source || 'viewer'));
    if (refreshList) refreshFiles();
    refreshDiff();
    view.focus();
    setStatus('Ready');
    updateCommentBubbleFromSelection();
    positionSelActions();
    // Comments are per-file: reload (and drop stale highlights) when the
    // document changes, otherwise the prior file's comments linger.
    if (typeof commentComposer?.hide === 'function') commentComposer.hide();
    if (typeof commentComposer?.refresh === 'function') commentComposer.refresh();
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
  const promptSavePath = async () => {
    const root = state.projectRoot || state.treeRoot || fileRoot(state.currentPath) || '';
    const fallback = root ? root.replace(/[\\/]+$/, '') + '/untitled.txt' : 'untitled.txt';
    const answer = typeof window.flootyPrompt === 'function'
      ? await window.flootyPrompt('Save as', 'File path', fallback).catch(() => null)
      : window.prompt('Save as', fallback);
    return answer ? String(answer).trim() : '';
  };
  const doSaveAs = async () => {
    const path = await promptSavePath();
    if (!path) return true;
    const content = view.state.doc.toString();
    setStatus('Saving…');
    try {
      const result = await callJulia('flootyEditorEvent', JSON.stringify({ kind: 'saveAs', session, path, content }));
      if (result && result.success === false) throw new Error(result.error || 'save failed');
      const root = state.projectRoot || state.treeRoot || fileRoot(state.currentPath) || '';
      const shownPath = root && !String(path).startsWith('/')
        ? root.replace(/[\\/]+$/, '') + '/' + path
        : path;
      setDocument({ path: shownPath, content, saved: true });
      setStatus('Saved');
    } catch (error) {
      setStatus(String(error && error.message || error), 'error');
    }
    return true;
  };
  const doSave = () => {
    if (state.currentPath) {
      setStatus('Saving…');
      callJulia('flootyEditorEvent', JSON.stringify({ kind: 'save', session, path: state.currentPath, content: view.state.doc.toString() }))
        .then(result => {
          if (result && result.success === false) throw new Error(result.error || 'save failed');
          updateDirty(false);
          setStatus('Saved');
          refreshDiff();
        })
        .catch(error => setStatus(String(error && error.message || error), 'error'));
    } else {
      doSaveAs();
    }
    return true;
  };
  const diffToggle = host.querySelector('#editorDiffToggle');
  const syncDiffToggle = () => {
    if (!diffToggle) return;
    diffToggle.classList.toggle('diff-on', diffOn);
    diffToggle.setAttribute('aria-pressed', String(diffOn));
  };
  syncDiffToggle();
  if (diffToggle) {
    diffToggle.addEventListener('click', () => {
      diffOn = !diffOn;
      try { localStorage.setItem('flooty.editor.diffOn', String(diffOn)); } catch (e) {}
      syncDiffToggle();
      refreshDiff();
    });
  }
  if (diffOn) refreshDiff();
  const wrapToggle = host.querySelector('#editorWrapToggle');
  const syncWrapToggle = () => {
    if (!wrapToggle) return;
    wrapToggle.classList.toggle('is-on', wordWrap);
    wrapToggle.setAttribute('aria-pressed', String(wordWrap));
    const label = wordWrap ? 'Disable word wrap' : 'Enable word wrap';
    wrapToggle.title = label;
    wrapToggle.setAttribute('aria-label', label);
  };
  syncWrapToggle();
  if (wrapToggle) wrapToggle.addEventListener('click', () => {
    wordWrap = !wordWrap;
    const scrollTop = view.scrollDOM.scrollTop;
    view.setState(EditorState.create({
      doc: view.state.doc,
      selection: view.state.selection,
      extensions: extensionsFor(currentPath)
    }));
    view.scrollDOM.scrollTop = scrollTop;
    syncWrapToggle();
    try { localStorage.setItem('flooty.editor.wrap', String(wordWrap)); } catch (e) {}
    view.focus();
    applyLineHighlights();
  });
  // Floating action button: small up-arrow that expands into a rounded pill
  // with Save + Word wrap.
  const fab = host.querySelector('#editorFab');
  const fabToggle = host.querySelector('#editorFabToggle');
  const fabSave = host.querySelector('#editorFabSave');
  const fabWrap = host.querySelector('#editorFabWrap');
  const setFabOpen = (open) => {
    if (!fab || !fabToggle) return;
    fab.classList.toggle('fab-open', !!open);
    fabToggle.setAttribute('aria-expanded', String(!!open));
  };
  const syncFabWrap = () => {
    if (!fabWrap) return;
    fabWrap.classList.toggle('is-on', wordWrap);
    fabWrap.setAttribute('aria-pressed', String(wordWrap));
  };
  syncFabWrap();
  if (fabToggle) fabToggle.addEventListener('click', (event) => {
    event.stopPropagation();
    setFabOpen(!(fab && fab.classList.contains('fab-open')));
  });
  if (fabSave) fabSave.addEventListener('click', (event) => { event.stopPropagation(); doSave(); setFabOpen(false); });
  if (fabWrap) fabWrap.addEventListener('click', (event) => {
    event.stopPropagation();
    wordWrap = !wordWrap;
    const scrollTop = view.scrollDOM.scrollTop;
    view.setState(EditorState.create({
      doc: view.state.doc,
      selection: view.state.selection,
      extensions: extensionsFor(currentPath)
    }));
    view.scrollDOM.scrollTop = scrollTop;
    syncWrapToggle();
    syncFabWrap();
    try { localStorage.setItem('flooty.editor.wrap', String(wordWrap)); } catch (e) {}
    view.focus();
    applyLineHighlights();
  });
  document.addEventListener('click', (event) => {
    if (fab && !fab.contains(event.target)) setFabOpen(false);
  });
  // Font family + size options (same menu as word wrap), applied via CSS vars.
  const FONT_STACKS = {
    sf: '"SF Mono","SFMono-Regular",ui-monospace,Menlo,Monaco,monospace',
    jetbrains: '"JetBrains Mono","SF Mono",ui-monospace,Menlo,monospace',
    menlo: 'Menlo,Monaco,"SF Mono",ui-monospace,monospace',
    fira: '"Fira Code","SF Mono",ui-monospace,Menlo,monospace',
  };
  const FONT_LABELS = { sf: 'SF Mono', jetbrains: 'JetBrains Mono', menlo: 'Menlo', fira: 'Fira Code' };
  const FONT_ORDER = ['sf', 'jetbrains', 'menlo', 'fira'];
  const fontBtn = host.querySelector('#editorFabFont');
  const decBtn = host.querySelector('#editorFabSizeDec');
  const incBtn = host.querySelector('#editorFabSizeInc');
  let fontKey = 'sf';
  let fontSize = 12;
  try { const f = localStorage.getItem('flooty.editor.font'); if (FONT_STACKS[f]) fontKey = f; } catch (e) {}
  try { const s = Number(localStorage.getItem('flooty.editor.fontSize')); if (Number.isFinite(s) && s >= 10 && s <= 22) fontSize = s; } catch (e) {}
  const applyFont = () => {
    host.style.setProperty('--editor-font', FONT_STACKS[fontKey] || FONT_STACKS.sf);
    host.style.setProperty('--editor-font-size', `${fontSize}px`);
    if (fontBtn) {
      const label = `Font: ${FONT_LABELS[fontKey] || fontKey} (click to change)`;
      fontBtn.title = label;
      fontBtn.setAttribute('aria-label', label);
    }
    window.requestAnimationFrame(() => { try { view.requestMeasure(); } catch (e) {} });
  };
  applyFont();
  if (fontBtn) fontBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    fontKey = FONT_ORDER[(FONT_ORDER.indexOf(fontKey) + 1) % FONT_ORDER.length];
    applyFont();
    try { localStorage.setItem('flooty.editor.font', fontKey); } catch (e) {}
  });
  const changeSize = (delta) => {
    fontSize = Math.max(10, Math.min(22, fontSize + delta));
    applyFont();
    try { localStorage.setItem('flooty.editor.fontSize', String(fontSize)); } catch (e) {}
  };
  if (decBtn) decBtn.addEventListener('click', (event) => { event.stopPropagation(); changeSize(-1); });
  if (incBtn) incBtn.addEventListener('click', (event) => { event.stopPropagation(); changeSize(1); });
  const saveAsButton = host.querySelector('#editorSaveAs');
  if (saveAsButton) saveAsButton.addEventListener('click', doSaveAs);
  host.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && String(event.key).toLowerCase() === 's') {
      event.preventDefault();
      event.stopPropagation();
      doSave();
    }
  }, true);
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
    if (!state.currentPath && !state.projectRoot) return;
    state.treeRoot = state.treeRoot || state.projectRoot || fileRoot(state.currentPath);
    updateTreeRoot();

    callJulia('flootyEditorListFiles', JSON.stringify({ session, path: state.currentPath || '', root: state.treeRoot }))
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
    openPath(button.dataset.path);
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
      fileEntries = entries.slice();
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
    getTabs: () => openTabs.map(t => ({ path: t.path, name: t.name, active: t.path === state.currentPath })),
    switchTab,
    openPath,
    setStatus,
    refreshReview: () => { refreshDiff(); commentComposer.refresh(); },
    clearAgentText: (first, last) => removeAgentEdit(`${Math.max(1, Number(first) || 1)}-${Math.max(1, Number(last) || Number(first) || 1)}`),
    focus: () => view.focus(),
    destroy: () => { view.destroy(); host.remove(); }
  };
  // ---- command palette: tabs, files, grep ----------------------------------
  const palette = host.querySelector('#editorPalette');
  const paletteInput = host.querySelector('#editorPaletteInput');
  const paletteResults = host.querySelector('#editorPaletteResults');
  let paletteResultsList = [];
  const paletteOpen = () => {
    if (!palette) return;
    palette.hidden = false;
    if (paletteInput) { paletteInput.value = ''; paletteInput.focus(); }
    renderPalette('');
  };
  const paletteClose = () => { if (palette) palette.hidden = true; };
  const renderPalette = (query) => {
    if (!paletteResults) return;
    const q = String(query || '').toLowerCase();
    const out = [];
    for (const t of openTabs) {
      if (!q || String(t.path).toLowerCase().includes(q))
        out.push({ kind: 'tab', label: 'Tab: ' + t.name, detail: t.path, target: t.path });
    }
    for (const e of fileEntries) {
      if (e.isDir) continue;
      const p = String(e.path || '');
      if (!q || p.toLowerCase().includes(q))
        out.push({ kind: 'file', label: p.split(/[\\/]/).pop(), detail: p, target: p });
    }
    paletteResultsList = out;
    paletteResults.replaceChildren();
    if (!out.length) {
      const empty = document.createElement('div');
      empty.className = 'editor-palette-empty';
      empty.textContent = q ? 'No matches — try grep: type a pattern' : 'Start typing…';
      paletteResults.appendChild(empty);
    }
    out.slice(0, 30).forEach((item, i) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'editor-palette-row' + (i === 0 ? ' selected' : '');
      row.innerHTML = '<span class="editor-palette-kind">' + item.kind + '</span>' +
        '<span class="editor-palette-label">' + String(item.label).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[c])) + '</span>' +
        '<span class="editor-palette-detail">' + String(item.detail).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[c])) + '</span>';
      row.addEventListener('click', () => { paletteActivate(item); });
      paletteResults.appendChild(row);
    });
    if (q.length >= 3) {
      callJulia('flootyEditorGrep', JSON.stringify({ session, query: q }))
        .then(res => {
          if (paletteInput && String(paletteInput.value).toLowerCase() !== q) return;
          const matches = (res && res.matches) || [];
          for (const m of matches) {
            const f = String(m.file || '');
            const fid = String(m.folder_id || '');
            out.push({ kind: 'grep', label: f.split(/[\\/]/).pop(), detail: f, target: f, folderId: fid });
          }
          paletteResultsList = out;
          const more = document.createElement('div');
          more.className = 'editor-palette-section';
          more.textContent = 'grep matches: ' + matches.length;
          paletteResults.appendChild(more);
          for (const m of matches.slice(0, 15)) {
            const f = String(m.file || '');
            const row = document.createElement('button');
            row.type = 'button';
            row.className = 'editor-palette-row';
            row.innerHTML = '<span class="editor-palette-kind">grep</span>' +
              '<span class="editor-palette-label">' + f.split(/[\\/]/).pop().replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[c])) + '</span>' +
              '<span class="editor-palette-detail">' + f.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[c])) + '</span>';
            row.addEventListener('click', () => paletteActivate({ kind: 'grep', target: f, folderId: String(m.folder_id || '') }));
            paletteResults.appendChild(row);
          }
        })
        .catch(() => {});
    }
  };
  const paletteActivate = (item) => {
    paletteClose();
    if (!item) return;
    if (item.kind === 'tab') switchTab(item.target);
    else if (item.kind === 'file' || item.kind === 'grep') {
      // Open through the editor: remote-safe via workspaceReadFile.
      openPath(item.target);
    }
  };
  if (paletteInput) paletteInput.addEventListener('input', () => renderPalette(paletteInput.value));
  if (paletteInput) paletteInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); paletteClose(); }
    else if (event.key === 'Enter') { event.preventDefault(); paletteActivate(paletteResultsList[0]); }
  });
  host.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && String(event.key).toLowerCase() === 'p') {
      event.preventDefault();
      event.stopPropagation();
      if (palette && !palette.hidden) paletteClose(); else paletteOpen();
    }
  }, true);

  state.ready = true;
  setStatus('Ready');
  applyLineHighlights();
  return api;
}