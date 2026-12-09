export function createCommentComposer({ host, callJulia, getSelection, getPath, getLineCoords, getLineRangeCoords, getLineElement, clearAgentText }) {
  const session = host.dataset.session;
  const agentTimers = new Map();
  const USER_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="5" r="2.4" fill="currentColor"/><path d="M3.2 13c.5-2.6 2.4-4.1 4.8-4.1s4.3 1.5 4.8 4.1" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
  const AGENT_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="5" width="10" height="7" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="6" cy="8.2" r=".9" fill="currentColor"/><circle cx="10" cy="8.2" r=".9" fill="currentColor"/><path d="M8 3.2v1.6M5.8 3h4.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
  let panel = host.querySelector('#editorCommentsPanel');
  if (!panel) {
    panel = document.createElement('aside');
    panel.id = 'editorCommentsPanel';
    panel.className = 'editor-comments-panel';
    panel.hidden = true;
    panel.innerHTML = [
      '<div class="editor-comments-header"><span>Comments</span>',
      '<button type="button" id="editorCommentsClose" class="icon-button" title="Close comments">×</button></div>',
      '<div id="editorCommentsList" class="editor-comments-list"></div>'
    ].join('');
    host.appendChild(panel);
  }

  let inline = host.querySelector('#editorInlineComment');
  if (!inline) {
    inline = document.createElement('div');
    inline.id = 'editorInlineComment';
    inline.className = 'editor-inline-comment';
    inline.hidden = true;
    inline.innerHTML = [
      '<div class="editor-inline-comment-head"><span id="editorInlineTarget"></span>',
      '<button type="button" id="editorInlineCancel" class="icon-button" title="Cancel">×</button></div>',
      '<textarea id="editorInlineInput" class="editor-inline-input" rows="2" placeholder="Leave a comment for the agent"></textarea>',
      '<div class="editor-inline-actions">',
      '<button type="button" id="editorInlineSubmit" class="tool-button primary">Add comment</button>',
      '</div>'
    ].join('');
    host.appendChild(inline);
  }

  let rail = host.querySelector('#editorCommentRail');
  if (!rail) {
    rail = document.createElement('div');
    rail.id = 'editorCommentRail';
    rail.className = 'editor-comment-rail';
    rail.hidden = true;
    rail.innerHTML = [
      '<button type="button" id="editorRailToggle" class="editor-rail-toggle" title="Collapse comment rail">‹</button>',
      '<div id="editorRailMarkers" class="editor-rail-markers"></div>'
    ].join('');
    host.appendChild(rail);
  }

  let threads = host.querySelector('#editorCommentThreads');
  if (!threads) {
    threads = document.createElement('div');
    threads.id = 'editorCommentThreads';
    threads.className = 'editor-comment-threads';
    host.appendChild(threads);
  }

  const list = panel.querySelector('#editorCommentsList');
  const close = panel.querySelector('#editorCommentsClose');
  const inlineTarget = inline.querySelector('#editorInlineTarget');
  const inlineInput = inline.querySelector('#editorInlineInput');
  const inlineSubmit = inline.querySelector('#editorInlineSubmit');
  const inlineCancel = inline.querySelector('#editorInlineCancel');
  const railMarkers = rail.querySelector('#editorRailMarkers');
  const railToggle = rail.querySelector('#editorRailToggle');
  let target = { path: '', line: 1, endLine: 1, parentId: '' };
  let comments = [];

  const hideInline = () => { inline.hidden = true; };
  const hide = () => { panel.hidden = true; rail.hidden = true; hideInline(); };
  if (close) close.onclick = hide;
  if (inlineCancel) inlineCancel.onclick = hideInline;
  if (railToggle) railToggle.onclick = () => {
    rail.classList.toggle('collapsed');
    railToggle.textContent = rail.classList.contains('collapsed') ? '›' : '‹';
  };

  const locationFor = (value) => {
    const first = Math.max(1, Number(value.line) || 1);
    const last = Math.max(first, Number(value.end_line) || first);
    return last > first ? `${value.path}:${first}-${last}` : `${value.path}:${first}`;
  };
  const isAgent = (comment) => {
    const author = String(comment.author || 'user').toLowerCase();
    return author === 'agent' || author === 'assistant';
  };

  const clearCommentHighlights = () => {
    host.querySelectorAll('.editor-comment-highlight').forEach((el) => el.remove());
    host.querySelectorAll('.cm-line.cm-comment-line, .cm-line.cm-comment-gap').forEach((line) => {
      line.classList.remove('cm-comment-line');
      line.classList.remove('cm-comment-gap');
      line.style.removeProperty('--comment-gap');
    });
  };

  const highlightCommentRange = (first, last, thread) => {
    if (!thread._flootyHighlight) {
      const highlight = document.createElement('div');
      highlight.className = 'editor-comment-highlight';
      highlight.onclick = () => toggleThread(thread);
      thread._flootyHighlight = highlight;
      threads.appendChild(highlight);
    }
    const coords = getLineRangeCoords ? getLineRangeCoords(first, last) : null;
    if (!coords) return;
    const highlight = thread._flootyHighlight;
    highlight.style.top = `${Math.max(0, Math.round(coords.top))}px`;
    highlight.style.left = '0px';
    highlight.style.width = `${Math.max(24, Math.round(host.clientWidth))}px`;
    highlight.style.height = `${Math.max(18, Math.round(coords.bottom - coords.top))}px`;
  };

  const updateThreadGap = (_thread) => {};

  const updateSplitMode = () => {
    host.classList.remove('has-comment-split');
    for (const thread of threads.children) {
      if (thread._flootyBubble) thread._flootyBubble.style.right = '6px';
    }
  };

  const toggleThread = (thread) => {
    const collapsed = thread.classList.toggle('is-collapsed');
    const head = thread.querySelector('.editor-comment-thread-head');
    if (head) head.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    updateThreadGap(thread);
    updateSplitMode();
  };

  const positionThreads = () => {
    for (const thread of threads.children) {
      if (!thread.classList.contains('editor-comment-thread')) continue;
      const first = Number(thread.dataset.lineStart) || 1;
      const last = Math.max(first, Number(thread.dataset.lineEnd) || first);
      const coords = getLineRangeCoords ? getLineRangeCoords(first, last) : null;
      if (!coords) continue;
      thread.style.top = `${Math.max(0, Math.round(coords.bottom + 2))}px`;
      thread.style.left = `${Math.max(0, Math.round(coords.left))}px`;
      thread.style.right = '8px';
      const bubble = thread._flootyBubble;
      if (bubble) {
        bubble.style.top = `${Math.max(2, Math.round(coords.top - 20))}px`;
        bubble.style.right = '6px';
      }
      highlightCommentRange(first, last, thread);
      updateThreadGap(thread);
    }
    updateSplitMode();
  };

  const statusFor = (items) => {
    if (items.some((comment) => comment.resolved)) return 'addressed';
    if (items.some((comment) => String(comment.status || '').toLowerCase() === 'closed')) return 'closed';
    const last = items[items.length - 1];
    if (!last) return 'open';
    const status = String(last.status || '').toLowerCase();
    if (status === 'awaiting_feedback' || status === 'awaiting' || status === 'feedback') return 'awaiting';
    if (status === 'addressed' || status === 'resolved') return 'addressed';
    if (status === 'open') return 'open';
    if (isAgent(last)) {
      return /\?/.test(String(last.body || '')) ? 'awaiting' : 'addressed';
    }
    return items.some(isAgent) ? 'addressed' : 'open';
  };

  const statusTick = (status) => {
    const tick = document.createElement('span');
    tick.className = 'editor-comment-status is-' + status;
    if (status === 'addressed') {
      tick.textContent = '✓';
      tick.title = 'Addressed';
    } else if (status === 'awaiting') {
      tick.textContent = '◷';
      tick.title = 'Agent requested feedback';
    } else if (status === 'closed') {
      tick.textContent = '–';
      tick.title = 'Closed / not relevant';
    } else {
      tick.textContent = '';
    }
    return tick;
  };

  const authorIcon = (comment) => {
    const icon = document.createElement('span');
    icon.className = 'editor-comment-author-icon' + (isAgent(comment) ? ' is-agent' : ' is-user');
    icon.innerHTML = isAgent(comment) ? AGENT_ICON : USER_ICON;
    return icon;
  };

  const renderThreads = () => {
    threads.replaceChildren();
    clearCommentHighlights();
    const groups = new Map();
    const groupsById = new Map();
    for (const comment of comments) {
      if (comment.parent_id) continue;
      const first = Math.max(1, Number(comment.line) || 1);
      const last = Math.max(first, Number(comment.end_line) || first);
      const path = String(comment.path || '');
      const key = `${path}:${first}-${last}`;
      if (!groups.has(key)) {
        groups.set(key, { key, path, first, last, items: [] });
      }
      const group = groups.get(key);
      group.items.push(comment);
      if (comment.id) groupsById.set(String(comment.id), group);
    }
    for (const comment of comments) {
      if (!comment.parent_id) continue;
      const parent = groupsById.get(String(comment.parent_id));
      if (!parent) continue;
      parent.items.push(comment);
    }
    for (const group of groups.values()) {
      group.items.sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
      const coords = getLineRangeCoords ? getLineRangeCoords(group.first, group.last) : null;
      if (!coords) continue;
      const status = statusFor(group.items);
      const thread = document.createElement('div');
      thread.className = 'editor-comment-thread is-collapsed' +
        (status === 'addressed' ? ' is-addressed' : status === 'awaiting' ? ' is-awaiting' : status === 'closed' ? ' is-closed' : '');
      thread.dataset.threadKey = group.key;
      thread.dataset.lineStart = String(group.first);
      thread.dataset.lineEnd = String(group.last);
      thread.style.top = `${Math.max(0, Math.round(coords.bottom + 2))}px`;
      thread.style.left = `${Math.max(0, Math.round(coords.left))}px`;
      thread.style.right = '12px';

      const head = document.createElement('button');
      head.type = 'button';
      head.className = 'editor-comment-thread-head';
      head.setAttribute('aria-expanded', 'false');
      const chevron = document.createElement('span');
      chevron.className = 'editor-comment-thread-chevron';
      chevron.textContent = '›';
      const tick = statusTick(status);
      const range = document.createElement('span');
      range.className = 'editor-comment-thread-range';
      range.textContent = locationFor({ path: group.path, line: group.first, end_line: group.last });
      const last = group.items[group.items.length - 1];
      const summary = document.createElement('span');
      summary.className = 'editor-comment-thread-summary';
      summary.textContent = `${group.items.length} ${group.items.length === 1 ? 'message' : 'messages'} · ${last.author || 'user'}`;
      head.append(chevron, tick, summary, range);
      head.onclick = () => toggleThread(thread);

      const closeThread = document.createElement('button');
      closeThread.type = 'button';
      closeThread.className = 'editor-comment-thread-close';
      closeThread.textContent = '×';
      closeThread.title = status === 'closed' ? 'Closed' : 'Close (not relevant / addressed)';
      closeThread.onclick = (event) => {
        event.stopPropagation();
        const id = group.items[0]?.id;
        if (!id) return;
        callJulia('flootyEditorEvent', JSON.stringify({ kind: 'close_review_comment', session, id }))
          .catch(() => {});
        window.setTimeout(refresh, 80);
      };

      const body = document.createElement('div');
      body.className = 'editor-comment-thread-body';
      for (const comment of group.items) {
        const item = document.createElement('div');
        item.className = 'editor-comment-thread-item' +
          (isAgent(comment) ? ' is-agent' : ' is-user') +
          (comment.resolved ? ' is-resolved' : '');
        item.dataset.commentId = String(comment.id || '');
        const meta = document.createElement('div');
        meta.className = 'editor-comment-thread-meta';
        const when = comment.created_at ? new Date(comment.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        const label = document.createElement('span');
        label.textContent = `${comment.author || 'user'}${when ? ' · ' + when : ''}${comment.resolved ? ' · resolved' : ''}`;
        meta.append(authorIcon(comment), label);
        const text = document.createElement('div');
        text.className = 'editor-comment-thread-text';
        text.textContent = String(comment.body || '');
        item.append(meta, text);
        if (isAgent(comment)) {
          item.classList.add('is-agent-clickable');
          const actions = document.createElement('div');
          actions.className = 'editor-comment-thread-actions';
          const accept = document.createElement('button');
          accept.type = 'button';
          accept.className = 'editor-comment-thread-accept';
          accept.textContent = 'Accept';
          accept.onclick = (event) => {
            event.stopPropagation();
            callJulia('flootyEditorEvent', JSON.stringify({ kind: 'resolve_review_comment', session, id: comment.id }))
              .catch(() => {});
            window.setTimeout(refresh, 80);
          };
          const reject = document.createElement('button');
          reject.type = 'button';
          reject.className = 'editor-comment-thread-reject';
          reject.textContent = 'Reject';
          reject.onclick = (event) => {
            event.stopPropagation();
            callJulia('flootyEditorEvent', JSON.stringify({ kind: 'close_review_comment', session, id: comment.id }))
              .catch(() => {});
            window.setTimeout(refresh, 80);
          };
          const reply = document.createElement('button');
          reply.type = 'button';
          reply.className = 'editor-comment-thread-comment';
          reply.textContent = 'Comment';
          reply.onclick = (event) => {
            event.stopPropagation();
            target = {
              path: String(comment.path || getPath() || ''),
              line: Number(comment.line) || 1,
              endLine: Number(comment.end_line) || Number(comment.line) || 1,
              parentId: String(comment.id || '')
            };
            openComposer();
          };
          actions.append(accept, reject, reply);
          item.appendChild(actions);
          item.onclick = (event) => {
            if (event.target.closest('button')) return;
            item.classList.toggle('is-actions-open');
          };
        }
        if (!comment.resolved) {
          const resolve = document.createElement('button');
          resolve.type = 'button';
          resolve.className = 'editor-comment-thread-resolve';
          resolve.textContent = 'Resolve';
          resolve.onclick = () => {
            callJulia('flootyEditorEvent', JSON.stringify({ kind: 'resolve_review_comment', session, id: comment.id }))
              .catch(() => {});
            window.setTimeout(refresh, 80);
          };
          item.appendChild(resolve);
        }
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'editor-comment-thread-delete';
        remove.textContent = 'Delete';
        remove.title = 'Delete comment';
        remove.onclick = (event) => {
          event.stopPropagation();
          callJulia('flootyEditorEvent', JSON.stringify({ kind: 'delete_review_comment', session, id: comment.id }))
            .catch(() => {});
          window.setTimeout(refresh, 80);
        };
        item.appendChild(remove);
        body.appendChild(item);
      }
      const bubble = document.createElement('button');
      bubble.type = 'button';
      bubble.className = 'editor-comment-bubble' +
        (status === 'addressed' ? ' is-addressed' : status === 'awaiting' ? ' is-awaiting' : status === 'closed' ? ' is-closed' : '');
      bubble.textContent = group.items.length > 1 ? String(group.items.length) : '•';
      bubble.title = `${locationFor({ path: group.path, line: group.first, end_line: group.last })} · ${group.items.length} message(s)`;
      bubble.onclick = () => toggleThread(thread);
      thread._flootyBubble = bubble;
      thread.append(head, closeThread, body);
      threads.append(bubble, thread);
      highlightCommentRange(group.first, group.last, thread);
      positionThreads();
    }
    updateSplitMode();
    window.requestAnimationFrame(positionThreads);
  };

  const focusComment = (id) => {
    const item = list.querySelector(`[data-comment-id="${CSS.escape(String(id))}"]`);
    if (item) {
      item.scrollIntoView({ block: 'nearest' });
      item.classList.add('is-focused');
      setTimeout(() => item.classList.remove('is-focused'), 900);
    }
    const threadItem = threads.querySelector(`[data-comment-id="${CSS.escape(String(id))}"]`);
    if (threadItem) {
      const thread = threadItem.closest('.editor-comment-thread');
      if (thread) {
        thread.classList.remove('is-collapsed');
        const head = thread.querySelector('.editor-comment-thread-head');
        if (head) head.setAttribute('aria-expanded', 'true');
        thread.scrollIntoView({ block: 'nearest' });
        thread.classList.add('is-focused');
        setTimeout(() => thread.classList.remove('is-focused'), 900);
      }
    }
  };

  const renderRail = () => {
    railMarkers.replaceChildren();
    for (const comment of comments.filter(c => !c.parent_id)) {
      const line = Math.max(1, Number(comment.line) || 1);
      const coords = getLineCoords ? getLineCoords(line) : null;
      const marker = document.createElement('button');
      marker.type = 'button';
      marker.className = 'editor-rail-marker' + (isAgent(comment) ? ' is-agent' : ' is-user') + (comment.resolved ? ' is-resolved' : '');
      marker.title = `${locationFor(comment)} · ${comment.author || 'user'}\n${comment.body || ''}`;
      if (coords) marker.style.top = `${Math.round((coords.top + coords.bottom) / 2)}px`;
      marker.onclick = () => focusComment(comment.id);
      railMarkers.appendChild(marker);
    }
  };

  const renderList = (items) => {
    comments = Array.isArray(items) ? items : [];
    list.replaceChildren();
    if (!comments.length) {
      const empty = document.createElement('div');
      empty.className = 'editor-comments-empty';
      empty.textContent = 'No comments yet';
      list.appendChild(empty);
      renderRail();
      renderThreads();
      return;
    }
    for (const comment of comments) {
      const item = document.createElement('div');
      item.className = 'editor-comments-item' + (comment.parent_id ? ' is-reply' : '') +
        (isAgent(comment) ? ' is-agent' : ' is-user') + (comment.resolved ? ' is-resolved' : '');
      item.dataset.commentId = String(comment.id || '');
      const body = document.createElement('div');
      body.className = 'editor-comments-body';
      const meta = document.createElement('div');
      meta.className = 'editor-comments-meta';
      const when = comment.created_at ? new Date(comment.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
      const label = document.createElement('span');
      label.textContent = `${locationFor(comment)} · ${comment.author || 'user'}${when ? ' · ' + when : ''}${comment.resolved ? ' · resolved' : ''}`;
      meta.append(authorIcon(comment), label);
      const text = document.createElement('div');
      text.className = 'editor-comments-text';
      text.textContent = String(comment.body || '');
      const reply = document.createElement('button');
      reply.type = 'button';
      reply.className = 'editor-comments-reply';
      reply.textContent = 'Reply';
      reply.onclick = () => {
        target = {
          path: String(comment.path || getPath() || ''),
          line: Number(comment.line) || 1,
          endLine: Number(comment.end_line) || Number(comment.line) || 1,
          parentId: String(comment.id || '')
        };
        openComposer();
      };
      body.append(meta, text);
      item.append(body, reply);
      list.appendChild(item);
    }
    renderRail();
    renderThreads();
  };

  const refresh = async () => {
    const response = await callJulia('flootyEditorReview', JSON.stringify({ session, path: getPath() || '' })).catch(() => null);
    if (!response || response.success === false) {
      comments = [];
      list.replaceChildren();
      const empty = document.createElement('div');
      empty.className = 'editor-comments-empty';
      empty.textContent = String(response?.error || 'Could not load comments');
      list.appendChild(empty);
      renderRail();
      renderThreads();
      return;
    }
    renderList(response.review_comments);
  };

  const openComposer = () => {
    const parent = target.parentId ? ` · reply to ${target.parentId}` : '';
    inlineTarget.textContent = `${locationFor(target)}${parent}`;
    inlineInput.value = '';
    inline.hidden = false;
    const coords = getLineRangeCoords
      ? getLineRangeCoords(target.line, target.endLine)
      : (getLineCoords ? getLineCoords(target.line) : null);
    if (coords) {
      inline.style.top = `${Math.round(coords.bottom + 2)}px`;
      inline.style.left = `${Math.round(coords.left)}px`;
      inline.style.right = '8px';
    }
    inlineInput.focus();
  };

  const open = (line = 1, endLine = line) => {
    target = { path: getPath() || '', line: Math.max(1, Number(line) || 1), endLine: Math.max(1, Number(endLine) || Number(line) || 1), parentId: '' };
    refresh();
    openComposer();
  };

  const submitComment = async () => {
    const body = inlineInput.value.trim();
    if (!body) return;
    inlineSubmit.disabled = true;
    try {
      await callJulia('flootyEditorEvent', JSON.stringify({
        kind: 'review_comment', session,
        path: target.path, line: target.line, end_line: target.endLine,
        parent_id: target.parentId, body, author: 'user'
      }));
      hideInline();
      inlineInput.value = '';
      refresh();
    } catch (error) {
      inlineInput.placeholder = String(error && error.message || error);
    } finally {
      inlineSubmit.disabled = false;
    }
  };
  if (inlineSubmit) inlineSubmit.onclick = submitComment;
  if (inlineInput) inlineInput.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); hideInline(); }
    if (event.key === 'Enter') {
      if (event.shiftKey) return;
      event.preventDefault();
      submitComment();
    }
  });

  refresh();

  const openAgentText = async (line = 1, endLine = line) => {
    const first = Math.max(1, Number(line) || 1);
    const last = Math.max(first, Number(endLine) || first);
    const path = getPath() || '';
    const existing = comments.find((comment) =>
      !comment.parent_id && isAgent(comment) &&
      (Number(comment.line) || 1) === first &&
      (Number(comment.end_line) || Number(comment.line) || 1) === last);
    if (!existing) {
      await callJulia('flootyEditorEvent', JSON.stringify({
        kind: 'review_comment', session, path, line: first, end_line: last,
        body: 'Agent text', author: 'agent', status: 'open'
      })).catch(() => {});
      await refresh();
    }
    const key = `${path}:${first}-${last}`;
    const thread = [...threads.children].find((el) =>
      el.classList.contains('editor-comment-thread') && el.dataset.threadKey === key);
    if (thread) {
      thread.classList.remove('is-collapsed');
      const head = thread.querySelector('.editor-comment-thread-head');
      if (head) head.setAttribute('aria-expanded', 'true');
      updateSplitMode();
    }
  };

  return { open, refresh, hide, openAgentText, reposition: () => { renderRail(); positionThreads(); } };
}
