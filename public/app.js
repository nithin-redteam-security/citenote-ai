'use strict';
const $ = s => document.querySelector(s);
const state = { user: null, notebooks: [], currentId: null, current: null, usage: null, sources: [], notes: [], chats: [], gemini: { connected: false } };
let authMode = 'login';

function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
  requestAnimationFrame(() => t.classList.add('show'));
  clearTimeout(t._h);
  t._h = setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.classList.add('hidden'), 260); }, 3400);
}
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
function scrollChat(smooth) {
  const sc = $('#chatScroll');
  sc.scrollTo({ top: sc.scrollHeight, behavior: smooth && !reducedMotion() ? 'smooth' : 'auto' });
}
async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ('Request failed (' + res.status + ')'));
  return data;
}
function fmtDate(iso) { try { return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); } catch { return ''; } }

/* ---------- modal ---------- */
function openModal(title, bodyHtml) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = bodyHtml;
  const bd = $('#modalBackdrop'); bd.classList.remove('hidden');
  requestAnimationFrame(() => bd.classList.add('show'));
}
function closeModal() { const bd = $('#modalBackdrop'); bd.classList.remove('show'); bd.classList.add('hidden'); stopSpeech(); }
$('#modalClose').addEventListener('click', closeModal);
$('#modalBackdrop').addEventListener('click', e => { if (e.target === e.currentTarget) closeModal(); });

/* ---------- auth ---------- */
function setAuthMode(mode) {
  authMode = mode;
  $('#tabLogin').classList.toggle('active', mode === 'login');
  $('#tabRegister').classList.toggle('active', mode === 'register');
  $('#nameField').classList.toggle('hidden', mode === 'login');
  $('#authSubmit').textContent = mode === 'login' ? '👋 Sign in' : '➕ Make my account';
  $('#authPassword').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  $('#authError').classList.add('hidden');
}
$('#tabLogin').addEventListener('click', () => setAuthMode('login'));
$('#tabRegister').addEventListener('click', () => setAuthMode('register'));
$('#authForm').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = $('#authSubmit'); btn.disabled = true; btn.classList.add('loading');
  try {
    const payload = { email: $('#authEmail').value, password: $('#authPassword').value, name: $('#authName').value };
    const data = await api('/api/auth/' + authMode, { method: 'POST', body: JSON.stringify(payload) });
    state.user = data.user;
    await enterApp();
  } catch (err) {
    const el = $('#authError'); el.textContent = err.message; el.classList.remove('hidden');
  } finally { btn.disabled = false; btn.classList.remove('loading'); }
});
$('#logoutBtn').addEventListener('click', async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  location.reload();
});

async function enterApp() {
  $('#authView').classList.add('hidden');
  $('#appView').classList.remove('hidden');
  $('#userChip').textContent = state.user.email;
  await refreshGeminiBadge();
  await loadNotebooks();
}
async function refreshGeminiBadge() {
  try {
    const me = await api('/api/auth/me');
    state.gemini = me.gemini;
    const b = $('#geminiBadge');
    if (me.gemini.connected) { b.textContent = '🤖 AI ready'; b.className = 'badge ok'; }
    else { b.textContent = '🤖 AI off'; b.className = 'badge warn'; }
  } catch {}
}

/* ---------- notebooks ---------- */
async function loadNotebooks(selectId) {
  if (!state.notebooks.length) {
    $('#notebookList').innerHTML = '<li class="skeleton-item" aria-hidden="true"></li><li class="skeleton-item" aria-hidden="true"></li><li class="skeleton-item" aria-hidden="true"></li>';
    $('#noNotebooks').classList.add('hidden');
  }
  const { notebooks } = await api('/api/notebooks');
  state.notebooks = notebooks;
  renderNotebookList();
  const target = selectId || state.currentId || (notebooks[0] && notebooks[0].id);
  if (target && notebooks.some(n => n.id === target)) await selectNotebook(target, true);
  else renderEmptyNotebook();
}
function renderEmptyNotebook() {
  state.currentId = null; state.sources = []; state.notes = []; state.chats = [];
  $('#notebookTitle').textContent = '📓 Make your first notebook';
  $('#sourcesBlock').classList.add('hidden');
  $('#chatMessages').innerHTML = '';
  $('#chatEmpty').classList.remove('hidden');
  $('#chatEmptyHint').textContent = 'First tap ➕ New on the left.';
  renderNotes();
}
const detailCache = new Map();
function applyNotebookData(data) {
  state.sources = data.sources; state.chats = data.chats; state.notes = data.notes;
  state.current = data.notebook; state.usage = data.usage;
  $('#notebookTitle').textContent = (data.notebook.icon || '📓') + ' ' + data.notebook.title;
  $('#sourcesBlock').classList.remove('hidden');
  renderSources(); renderChats(); renderNotes();
}
async function selectNotebook(id, keepPanel) {
  state.currentId = id;
  document.querySelectorAll('.notebook-item').forEach(el => el.classList.toggle('active', el.dataset.id === id));
  const cached = detailCache.get(id);
  if (cached) applyNotebookData(cached); // instant paint, refresh below
  const data = await api('/api/notebooks/' + id);
  detailCache.set(id, data);
  if (state.currentId !== id) return;
  applyNotebookData(data);
  renderNotebookList();
  loadGuide();
  if (!keepPanel && window.innerWidth <= 1020) showPanel('chat');
}
$('#newNotebookBtn').addEventListener('click', async () => {
  const title = prompt('Notebook title:', 'Untitled notebook');
  if (title === null) return;
  try {
    const { notebook } = await api('/api/notebooks', { method: 'POST', body: JSON.stringify({ title }) });
    await loadNotebooks(notebook.id);
    toast('🎉 Notebook ready! Now add a file or video');
    if (window.innerWidth <= 1020) showPanel('sources');
  } catch (e) { toast(e.message); }
});
const _renameBtn = $('#renameBtn'); if (_renameBtn) _renameBtn.addEventListener('click', async () => {
  if (!state.currentId) return;
  const title = prompt('Rename notebook:', $('#notebookTitle').textContent);
  if (!title) return;
  try { await api('/api/notebooks/' + state.currentId, { method: 'PATCH', body: JSON.stringify({ title }) }); await loadNotebooks(state.currentId); }
  catch (e) { toast(e.message); }
});
$('#deleteNotebookBtn').addEventListener('click', async () => {
  if (!state.currentId) return;
  if (!confirm('Delete this notebook with all its sources, chats and notes? This cannot be undone.')) return;
  try { await api('/api/notebooks/' + state.currentId, { method: 'DELETE' }); state.currentId = null; await loadNotebooks(); toast('Notebook deleted'); }
  catch (e) { toast(e.message); }
});
$('#clearChatBtn').addEventListener('click', async () => {
  if (!state.currentId || !state.chats.length) return;
  if (!confirm('Clear this notebook’s chat history?')) return;
  try { await api('/api/notebooks/' + state.currentId + '/chats', { method: 'DELETE' }); state.chats = []; renderChats(); }
  catch (e) { toast(e.message); }
});

/* ---------- sources ---------- */
function renderSources() {
  const list = $('#sourceList');
  $('#sourceCount').textContent = state.sources.length ? state.sources.filter(s => s.selected).length + '/' + state.sources.length + ' selected' : '';
  $('#noSources').classList.toggle('hidden', state.sources.length > 0);
  list.innerHTML = state.sources.map(s => `
    <li class="source-item">
      <input type="checkbox" data-sel="${s.id}" ${s.selected ? 'checked' : ''} aria-label="Use ${esc(s.title)} in chat">
      <div class="grow">
        <div class="t" data-view="${s.id}" title="View extracted text">${esc(s.title)}</div>
        <div class="m"><span class="kind-tag">${esc(s.kind)}</span>${Math.max(1, Math.round(s.char_count / 1000))}k chars${s.origin ? ' · ' + esc(s.origin) : ''}</div>
      </div>
      <button class="icon-btn" data-guide="${s.id}" title="Source guide" aria-label="Source guide">ℹ️</button>
      <button class="icon-btn" data-del="${s.id}" title="Delete source" aria-label="Delete source">🗑</button>
    </li>`).join('');
  list.querySelectorAll('[data-sel]').forEach(cb => cb.addEventListener('change', async () => {
    try {
      await api(`/api/notebooks/${state.currentId}/sources/${cb.dataset.sel}`, { method: 'PATCH', body: JSON.stringify({ selected: cb.checked }) });
      const s = state.sources.find(x => x.id === cb.dataset.sel); if (s) s.selected = cb.checked ? 1 : 0;
      renderSources(); renderChatHint();
    } catch (e) { toast(e.message); cb.checked = !cb.checked; }
  }));
  list.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('Delete this source?')) return;
    try { await api(`/api/notebooks/${state.currentId}/sources/${b.dataset.del}`, { method: 'DELETE' }); await selectNotebook(state.currentId, true); toast('Source deleted'); }
    catch (e) { toast(e.message); }
  }));
  list.querySelectorAll('[data-guide]').forEach(b => b.addEventListener('click', () => openSourceGuide(b.dataset.guide)));
  list.querySelectorAll('[data-view]').forEach(el => el.addEventListener('click', async () => {
    try {
      const { source } = await api(`/api/notebooks/${state.currentId}/sources/${el.dataset.view}/text`);
      openModal(source.title, `<p class="muted">${esc(source.kind)}${source.origin ? ' · ' + esc(source.origin) : ''} · ${source.text.length.toLocaleString()} characters extracted</p><pre>${esc(source.text.slice(0, 60000))}</pre>`);
    } catch (e) { toast(e.message); }
  }));
  renderChatHint();
}
function renderChatHint() {
  const sel = state.sources.filter(s => s.selected).length;
  $('#chatEmptyHint').textContent = !state.sources.length
    ? 'Step 2: add a file, link or video on the left. 👈'
    : sel ? `✅ Ready! ${sel} file${sel === 1 ? '' : 's'} picked. Ask below 👇` : '☑️ Tick one file on the left, then ask.';
}
function sourceStatus(msg) { const el = $('#sourceStatus'); el.textContent = msg || ''; el.classList.toggle('hidden', !msg); el.classList.toggle('spinner-line', !!msg); }

$('#fileInput').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file || !state.currentId) return;
  sourceStatus('Uploading and extracting text from ' + file.name + '…');
  try {
    const fd = new FormData(); fd.append('file', file);
    const res = await fetch(`/api/notebooks/${state.currentId}/sources/upload`, { method: 'POST', body: fd });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Upload failed');
    sourceStatus('');
    await selectNotebook(state.currentId, true);
    toast('Source added: ' + data.source.title);
  } catch (err) { sourceStatus(''); toast(err.message); }
});
$('#pasteBtn').addEventListener('click', () => {
  if (!state.currentId) return;
  openModal('Paste text source', `
    <label>Title<input id="pasteTitle" type="text" placeholder="e.g. Meeting notes" maxlength="200"></label>
    <label>Text<textarea id="pasteText" rows="10" placeholder="Paste the text here…"></textarea></label>
    <div class="modal-actions"><button class="btn primary" id="pasteSave" type="button">Add source</button></div>`);
  $('#pasteSave').addEventListener('click', async () => {
    const btn = $('#pasteSave'); btn.disabled = true; btn.textContent = 'Adding…';
    try {
      await api(`/api/notebooks/${state.currentId}/sources/text`, { method: 'POST', body: JSON.stringify({ title: $('#pasteTitle').value, text: $('#pasteText').value }) });
      closeModal(); await selectNotebook(state.currentId, true); toast('Source added');
    } catch (e) { toast(e.message); btn.disabled = false; btn.textContent = 'Add source'; }
  });
});
$('#urlBtn').addEventListener('click', () => {
  if (!state.currentId) return;
  openModal('Add web URL', `
    <label>Web page URL<input id="urlInput" type="url" placeholder="https://example.com/article"></label>
    <p class="muted small-text">The readable text of the page will be extracted as a source. Local/private addresses are blocked.</p>
    <div class="modal-actions"><button class="btn primary" id="urlSave" type="button">Fetch &amp; add</button></div>`);
  $('#urlSave').addEventListener('click', async () => {
    const btn = $('#urlSave'); btn.disabled = true; btn.textContent = 'Fetching…';
    try {
      const { source } = await api(`/api/notebooks/${state.currentId}/sources/url`, { method: 'POST', body: JSON.stringify({ url: $('#urlInput').value }) });
      closeModal(); await selectNotebook(state.currentId, true); toast('Source added: ' + source.title);
    } catch (e) { toast(e.message); btn.disabled = false; btn.textContent = 'Fetch & add'; }
  });
});

/* ---------- chat ---------- */

/* Clean content only: no [1]/[1,2] numbers, no raw #/** markdown */
function cleanMd(text) {
  let t = String(text || '')
    .replace(/\s*\[\d+(?:\s*[-,]\s*\d+)*\]/g, '')
    .replace(/([a-zA-Z)\]])\s+\d{1,2}(?:\s*,\s*\d{1,2})*(?=\.(?:\s|$))/g, '$1')
    .replace(/([a-zA-Z)\]])\s+\d{1,2}(?:\s*,\s*\d{1,2})*(?=\s*\n)/g, '$1')
    .replace(/\s*\[\d{1,2}:\d{2}(?::\d{2})?\]/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/:(?=[A-Z])/g, ': ');
  const lines = t.split(/\n/); let out = '', list = null;
  const inline = x => esc(x).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  const closeList = () => { if (list) { out += list === 'ol' ? '</ol>' : '</ul>'; list = null; } };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { closeList(); continue; }
    const h = line.match(/^(#{1,6})\s+(.*)/);
    if (h) { closeList(); const lvl = Math.min(h[1].length + 2, 6); out += `<h${lvl} class="md-h">${inline(h[2])}</h${lvl}>`; continue; }
    const ol = line.match(/^\d+[.)]\s+(.*)/);
    const ul = line.match(/^[-*•]\s+(.*)/);
    if (ol) { if (list !== 'ol') { closeList(); out += '<ol class="md-list">'; list = 'ol'; } out += `<li>${inline(ol[1])}</li>`; continue; }
    if (ul) { if (list !== 'ul') { closeList(); out += '<ul class="md-list">'; list = 'ul'; } out += `<li>${inline(ul[1])}</li>`; continue; }
    closeList(); out += `<p class="md-p">${inline(line)}</p>`;
  }
  closeList(); return out;
}
function renderAnswerHtml(msg) { return cleanMd(msg.content); }
function renderAnswerHtmlOld(msg) {
  let html = esc(msg.content);
  // light markdown: **bold**
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Hide citation numbers like [1] / [1, 2] — user wants clean answers.
  html = html.replace(/\s*\[\d+(?:\s*[-,]\s*\d+)*\]/g, '');
  return html;
}
function renderChats(smoothScroll) {
  const box = $('#chatMessages');
  $('#chatEmpty').classList.toggle('hidden', state.chats.length > 0);
  box.innerHTML = state.chats.map((m, i) => `
    <div class="msg ${m.role}${smoothScroll && i >= state.chats.length - 2 ? ' msg-in' : ''}">
      ${m.role === 'assistant' ? `<div class="mode-tag">${m.mode === 'gemini' ? 'Gemini · grounded in your sources' : 'Source search — Gemini not connected'}</div>` : ''}
      <div class="bubble">${m.role === 'assistant' ? renderAnswerHtml(m) : esc(m.content)}</div>
      ${m.role === 'assistant' ? `<div class="msg-actions"><button type="button" data-copy="${m.id}">Copy</button><button type="button" data-savenote="${m.id}">Save to note</button></div>` : ''}
    </div>`).join('');
  box.querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', async () => {
    const m = state.chats.find(x => x.id === b.dataset.copy);
    try { await navigator.clipboard.writeText(m.content); toast('Copied'); } catch { toast('Copy not available in this browser'); }
  }));
  box.querySelectorAll('[data-savenote]').forEach(b => b.addEventListener('click', async () => {
    try {
      const { note } = await api(`/api/notebooks/${state.currentId}/chats/${b.dataset.savenote}/save-note`, { method: 'POST', body: '{}' });
      state.notes.unshift(note); renderNotes(); toast('Saved to notes');
    } catch (e) { toast(e.message); }
  }));
  box.querySelectorAll('[data-cite]').forEach(b => b.addEventListener('click', () => {
    const [msgId, n] = b.dataset.cite.split(':');
    const msg = state.chats.find(x => x.id === msgId);
    const c = msg && (msg.citations || []).find(x => x.index === Number(n));
    if (!c) return;
    openModal(`[${c.index}] ${c.sourceTitle}`, `<p class="muted">Exact passage used for this citation:</p><div class="passage-box">${esc(c.passage)}</div>`);
  }));
  scrollChat(smoothScroll);
}
$('#chatForm').addEventListener('submit', async e => {
  e.preventDefault();
  const q = $('#chatInput').value.trim();
  if (!q) return;
  if (!state.currentId) { toast('Create a notebook first'); return; }
  const btn = $('#chatSend'); btn.disabled = true; btn.classList.add('loading'); btn.textContent = 'Thinking…';
  const input = $('#chatInput'); input.value = ''; autoGrowChat(); syncSendBtn();
  $('#chatEmpty').classList.add('hidden');
  const pending = document.createElement('div');
  pending.innerHTML = `<div class="msg user msg-in"><div class="bubble">${esc(q)}</div></div>
    <div class="msg assistant msg-in" id="typingMsg"><div class="bubble typing-bubble" aria-label="AI is thinking"><span class="dot"></span><span class="dot"></span><span class="dot"></span></div></div>`;
  $('#chatMessages').appendChild(pending);
  scrollChat(true);
  try {
    const data = await api(`/api/notebooks/${state.currentId}/chat`, { method: 'POST', body: JSON.stringify({ question: q }) });
    state.chats.push(data.userMessage, data.message);
    renderChats(true);
  } catch (err) { pending.remove(); renderChats(); toast(err.message); input.value = q; autoGrowChat(); }
  finally { btn.classList.remove('loading'); btn.textContent = 'Ask'; syncSendBtn(); input.focus(); }
});
function autoGrowChat() {
  const input = $('#chatInput');
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 140) + 'px';
}
function syncSendBtn() { $('#chatSend').disabled = !$('#chatInput').value.trim(); }
$('#chatInput').addEventListener('input', () => { autoGrowChat(); syncSendBtn(); });
autoGrowChat(); syncSendBtn();
$('#chatInput').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#chatForm').requestSubmit(); }
});

/* ---------- studio / notes ---------- */
function renderNotes() {
  const list = $('#noteList');
  $('#noNotes').classList.toggle('hidden', state.notes.length > 0);
  list.innerHTML = state.notes.map(n => `
    <li class="note-item" data-note="${n.id}">
      <div class="t">${esc(n.title)}<span class="mode-pill ${n.mode === 'gemini' ? 'gemini' : 'extractive'}">${n.mode === 'gemini' ? 'Gemini' : 'Extractive'}</span></div>
      <div class="m">${esc(n.kind)} · ${fmtDate(n.updated_at)}</div>
    </li>`).join('');
  list.querySelectorAll('[data-note]').forEach(el => el.addEventListener('click', () => openNote(el.dataset.note)));
}
document.querySelectorAll('.studio-btn').forEach(btn => btn.addEventListener('click', async () => {
  if (!state.currentId) { toast('Create a notebook and add sources first'); return; }
  if (btn.dataset.kind === 'audio-script') return openAudioOptions();
  if (btn.dataset.kind === 'custom-report') return openCustomReport();
  generateStudio(btn.dataset.kind, {});
}));
async function generateStudio(kind, extra) {
  const st = $('#studioStatus');
  document.querySelectorAll('.studio-btn').forEach(b => b.disabled = true);
  st.textContent = state.gemini.connected ? 'Generating with Gemini…' : 'Building extractive note from your sources…';
  st.classList.remove('hidden'); st.classList.add('spinner-line');
  try {
    const { note } = await api(`/api/notebooks/${state.currentId}/studio`, { method: 'POST', body: JSON.stringify({ kind, ...extra }) });
    state.notes.unshift(note); renderNotes(); st.classList.add('hidden');
    openNote(note.id);
  } catch (e) { st.classList.add('hidden'); toast(e.message); }
  finally { document.querySelectorAll('.studio-btn').forEach(b => b.disabled = false); }
}

let speechUtterance = null;
function stopSpeech() { if (window.speechSynthesis) speechSynthesis.cancel(); }
function openNote(noteId) {
  const note = state.notes.find(n => n.id === noteId);
  if (!note) return;
  if (note.data) return openStructuredNote(note);
  const isAudio = note.kind === 'audio-script';
  openModal(note.title, `
    <p class="muted small-text">${note.mode === 'gemini' ? 'Written by Gemini from your selected sources.' : 'Extractive, source-based — Gemini not connected.'}</p>
    <div class="note-content" id="noteContent">${cleanMd(note.content)}</div>
    <div class="modal-actions">
      <button class="btn primary" id="noteDownload" type="button">Download .md</button>
      ${isAudio ? '<button class="btn" id="notePlay" type="button">▶ Play audio</button><button class="btn" id="noteStop" type="button">■ Stop</button>' : ''}
      <button class="btn" id="noteToSource" type="button">Convert to source</button>
      <button class="btn" id="noteEdit" type="button">Edit</button>
      <button class="btn danger" id="noteDelete" type="button">Delete</button>
    </div>`);
  $('#noteDownload').addEventListener('click', () => downloadNote(note));
  const play = $('#notePlay');
  if (play) play.addEventListener('click', () => {
    if (!window.speechSynthesis) { toast('Speech is not supported in this browser'); return; }
    stopSpeech();
    const text = note.content.replace(/^#.*$/m, '').replace(/^>.*$/gm, '').replace(/[*_`#]/g, '');
    speechUtterance = new SpeechSynthesisUtterance(text);
    speechSynthesis.speak(speechUtterance);
  });
  const stop = $('#noteStop'); if (stop) stop.addEventListener('click', stopSpeech);
  const toSrc = $('#noteToSource');
  if (toSrc) toSrc.addEventListener('click', async () => {
    try { await api(`/api/notebooks/${state.currentId}/notes/${note.id}/to-source`, { method: 'POST', body: '{}' }); closeModal(); await selectNotebook(state.currentId, true); toast('Note added as a source — it is now citable in chat'); }
    catch (e) { toast(e.message); }
  });
  $('#noteDelete').addEventListener('click', async () => {
    if (!confirm('Delete this note?')) return;
    try { await api(`/api/notebooks/${state.currentId}/notes/${note.id}`, { method: 'DELETE' }); state.notes = state.notes.filter(n => n.id !== note.id); renderNotes(); closeModal(); toast('Note deleted'); }
    catch (e) { toast(e.message); }
  });
  $('#noteEdit').addEventListener('click', () => {
    openModal('Edit note', `
      <label>Title<input id="editTitle" type="text" value="${esc(note.title)}" maxlength="200"></label>
      <label>Content (Markdown)<textarea id="editContent" rows="16">${esc(note.content)}</textarea></label>
      <div class="modal-actions"><button class="btn primary" id="editSave" type="button">Save note</button></div>`);
    $('#editSave').addEventListener('click', async () => {
      try {
        const title = $('#editTitle').value, content = $('#editContent').value;
        await api(`/api/notebooks/${state.currentId}/notes/${note.id}`, { method: 'PATCH', body: JSON.stringify({ title, content }) });
        note.title = title; note.content = content; renderNotes(); openNote(note.id); toast('Note saved');
      } catch (e) { toast(e.message); }
    });
  });
}
function downloadNote(note) {
  // Direct server download works on laptop + iPhone (Save to Files).
  const a = document.createElement('a');
  a.href = `/api/notebooks/${state.currentId}/notes/${note.id}/download`;
  a.download = '';
  document.body.appendChild(a); a.click(); a.remove();
}

/* ---------- settings ---------- */
$('#settingsBtn').addEventListener('click', async () => {
  let s;
  try { s = await api('/api/settings'); } catch (e) { toast(e.message); return; }
  openModal('Settings', `
    <p class="kv"><b>Account:</b> ${esc(s.user.name)} · ${esc(s.user.email)}</p>
    <p class="kv"><b>Gemini model:</b> ${esc(s.model)}</p>
    <p class="kv"><b>Your Gemini key:</b> ${s.hasUserKey ? 'Saved (encrypted, never shown again)' : 'Not saved'}${s.hasServerKey ? ' · a server key is also configured' : ''}</p>
    ${s.canSaveKey ? '' : `<p class="error">${esc(s.canSaveKeyNote)}</p>`}
    <label>Gemini API key<input id="geminiKeyInput" type="password" placeholder="Paste your free key from aistudio.google.com/apikey" autocomplete="off"></label>
    <p class="muted small-text">Get a free key at <strong>aistudio.google.com/apikey</strong>, then paste it only here (never in chat). It is encrypted on the server and never sent back to the browser.</p>
    <div class="modal-actions">
      <button class="btn" id="keyTest" type="button">Test connection</button>
      <button class="btn primary" id="keySave" type="button" ${s.canSaveKey ? '' : 'disabled'}>Save key</button>
      ${s.hasUserKey ? '<button class="btn danger" id="keyRemove" type="button">Remove saved key</button>' : ''}
    </div>
    <p id="keyStatus" class="status hidden"></p>`);
  const status = msg => { const el = $('#keyStatus'); el.textContent = msg; el.classList.remove('hidden'); };
  $('#keyTest').addEventListener('click', async () => {
    status('Testing…');
    try { const r = await api('/api/settings/gemini-key/test', { method: 'POST', body: JSON.stringify({ apiKey: $('#geminiKeyInput').value.trim() }) }); status('✓ Connected — model ' + r.model + ' is reachable with this key.'); }
    catch (e) { status('✕ ' + e.message); }
  });
  $('#keySave').addEventListener('click', async () => {
    try {
      await api('/api/settings/gemini-key', { method: 'PUT', body: JSON.stringify({ apiKey: $('#geminiKeyInput').value.trim() }) });
      $('#geminiKeyInput').value = '';
      status('✓ Key saved (encrypted). Gemini answers are now on.');
      await refreshGeminiBadge();
    } catch (e) { status('✕ ' + e.message); }
  });
  const rm = $('#keyRemove');
  if (rm) rm.addEventListener('click', async () => {
    if (!confirm('Remove your saved Gemini key? Chat will return to source-search mode.')) return;
    try { await api('/api/settings/gemini-key', { method: 'DELETE' }); status('Key removed.'); await refreshGeminiBadge(); }
    catch (e) { status('✕ ' + e.message); }
  });
});
$('#geminiBadge').addEventListener('click', () => $('#settingsBtn').click());

/* ---------- mobile panels ---------- */
function showPanel(name) {
  document.querySelectorAll('.mtab').forEach(t => t.classList.toggle('active', t.dataset.panel === name));
  ['sources', 'chat', 'studio'].forEach(p => $('#panel-' + p).classList.toggle('mobile-active', p === name));
}
document.querySelectorAll('.mtab').forEach(t => t.addEventListener('click', () => showPanel(t.dataset.panel)));
showPanel('chat');

/* ---------- boot ---------- */
(async () => {
  const pubMatch = location.pathname.match(/^\/p\/([a-f0-9]+)$/);
  if (pubMatch) return renderPublicView(pubMatch[1]);
  try {
    const cfg = await api('/api/config');
    document.title = cfg.appName;
    document.querySelectorAll('[data-appname]').forEach(el => el.textContent = cfg.appName);
  } catch {}
  try {
    const me = await api('/api/auth/me');
    state.user = me.user;
    await enterApp();
  } catch {
    $('#authView').classList.remove('hidden');
  }
})();

/* ================= A–Z expansion ================= */
function renderNotebookList() {
  const q = ($('#nbSearch')?.value || '').toLowerCase();
  const sort = $('#nbSort')?.value || 'recent';
  const filter = $('#nbFilter')?.value || 'all';
  const collection = $('#nbCollection')?.value || '';
  // collection options
  const cols = [...new Set(state.notebooks.map(n => n.collection).filter(Boolean))];
  const colSel = $('#nbCollection');
  if (colSel && colSel.options.length !== cols.length + 1) {
    colSel.innerHTML = '<option value="">All collections</option>' + cols.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    colSel.value = collection;
  }
  let rows = state.notebooks.filter(n =>
    (!q || n.title.toLowerCase().includes(q)) &&
    (filter === 'all' || (filter === 'mine' ? n.role === 'owner' : n.role !== 'owner')) &&
    (!collection || n.collection === collection));
  if (sort === 'title') rows = [...rows].sort((a, b) => a.title.localeCompare(b.title));
  const list = $('#notebookList');
  list.innerHTML = rows.map(n => `
    <li class="notebook-item ${n.id === state.currentId ? 'active' : ''}" data-id="${n.id}">
      <span class="nb-icon" style="background:${esc(n.color || '#4f46e5')}">${esc(n.icon || '📓')}</span>
      <div style="min-width:0">
        <div class="t">${esc(n.title)}${n.role && n.role !== 'owner' ? `<span class="role-tag">${esc(n.role)}</span>` : ''}${n.collection ? `<span class="collection-tag">${esc(n.collection)}</span>` : ''}</div>
        <div class="m">${n.source_count} source${n.source_count === 1 ? '' : 's'} · ${fmtDate(n.updated_at)}${n.role !== 'owner' && n.owner_email ? ' · by ' + esc(n.owner_email) : ''}</div>
      </div>
    </li>`).join('') || '<li class="empty">No notebooks match.</li>';
  $('#noNotebooks').classList.toggle('hidden', state.notebooks.length > 0);
  list.querySelectorAll('.notebook-item[data-id]').forEach(el => el.addEventListener('click', () => selectNotebook(el.dataset.id)));
}
['nbSearch', 'nbSort', 'nbFilter', 'nbCollection'].forEach(id => {
  const el = document.getElementById(id);
  if (el) el.addEventListener('input', renderNotebookList);
});

async function loadGuide() {
  const box = $('#guideBox'), sug = $('#suggestedBox');
  if (!state.currentId || !state.sources.some(s => s.selected)) { box.classList.add('hidden'); sug.classList.add('hidden'); return; }
  try {
    const g = await api(`/api/notebooks/${state.currentId}/guide`);
    if (g.summary) {
      box.innerHTML = `<h4>Notebook summary <span class="muted">(extractive, from selected sources)</span></h4>
        <div style="margin:0 0 8px">${cleanMd(g.summary)}</div>
        <div>${g.topics.map(t => `<span class="topic-chip">${esc(t)}</span>`).join('')}</div>`;
      box.classList.remove('hidden');
    } else box.classList.add('hidden');
    sug.innerHTML = g.suggestedQuestions.map(q => `<button type="button" class="suggested-q">${esc(q)}</button>`).join('');
    sug.classList.toggle('hidden', !g.suggestedQuestions.length);
    sug.querySelectorAll('.suggested-q').forEach(b => b.addEventListener('click', () => {
      $('#chatInput').value = b.textContent;
      if (window.innerWidth <= 1020) showPanel('chat');
      $('#chatForm').requestSubmit();
    }));
  } catch { box.classList.add('hidden'); sug.classList.add('hidden'); }
}

async function openSourceGuide(sourceId) {
  try {
    const g = await api(`/api/notebooks/${state.currentId}/sources/${sourceId}/guide`);
    openModal('Source guide — ' + g.title, `
      <p class="muted small-text">Extractive guide built directly from this source.</p>
      <h4>Summary</h4><div>${cleanMd(g.summary || 'No summary available.')}</div>
      <h4>Key topics</h4><div>${g.topics.map(t => `<span class="topic-chip">${esc(t)}</span>`).join('')}</div>
      <h4>Suggested questions</h4>
      <div class="suggested-box" style="margin:0">${g.suggestedQuestions.map(q => `<button type="button" class="suggested-q guide-q">${esc(q)}</button>`).join('')}</div>`);
    document.querySelectorAll('.guide-q').forEach(b => b.addEventListener('click', () => {
      closeModal(); $('#chatInput').value = b.textContent;
      if (window.innerWidth <= 1020) showPanel('chat');
      $('#chatForm').requestSubmit();
    }));
  } catch (e) { toast(e.message); }
}

/* ----- studio option modals ----- */
function openAudioOptions() {
  openModal('Audio Overview options', `
    <label>Language<select id="audioLang" class="field">
      ${['English', 'Tamil', 'Hindi', 'Telugu', 'Malayalam', 'Kannada', 'Spanish', 'French'].map(l => `<option ${state.current?.output_language === l ? 'selected' : ''}>${l}</option>`).join('')}
    </select></label>
    <label>Length<select id="audioLen" class="field">
      <option value="short">Short (1–2 min)</option><option value="medium" selected>Medium (3–4 min)</option><option value="long">Long (6–8 min)</option>
    </select></label>
    <label>Focus (optional)<input id="audioFocus" type="text" placeholder="e.g. focus on exam-important points" maxlength="300"></label>
    <p class="muted small-text">Generates a two-host script you can play with browser voice and download. ${state.gemini.connected ? '' : 'Without Gemini, the script is extractive and in the sources’ language.'}</p>
    <div class="modal-actions"><button class="btn primary" id="audioGo" type="button">Generate audio overview</button></div>`);
  $('#audioGo').addEventListener('click', () => {
    const extra = { language: $('#audioLang').value, length: $('#audioLen').value, focus: $('#audioFocus').value };
    closeModal(); generateStudio('audio-script', extra);
  });
}
function openCustomReport() {
  openModal('Custom Report', `
    <label>What should the report do?<textarea id="customPrompt" rows="4" placeholder="e.g. Write a one-page briefing for a manager, with risks and next steps"></textarea></label>
    <div class="modal-actions"><button class="btn primary" id="customGo" type="button">Generate report</button></div>`);
  $('#customGo').addEventListener('click', () => {
    const prompt = $('#customPrompt').value.trim();
    if (!prompt) { toast('Describe the report first'); return; }
    closeModal(); generateStudio('custom-report', { prompt });
  });
}

/* ----- structured note viewers ----- */
function noteActionsHtml(note, extra = '') {
  return `<div class="modal-actions">
    <button class="btn primary" data-act="download" type="button">Download .md</button>
    ${extra}
    <button class="btn" data-act="tosource" type="button">Convert to source</button>
    <button class="btn danger" data-act="delete" type="button">Delete</button>
  </div>`;
}
function wireNoteActions(note) {
  document.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', async () => {
    if (b.dataset.act === 'download') downloadNote(note);
    if (b.dataset.act === 'tosource') {
      try { await api(`/api/notebooks/${state.currentId}/notes/${note.id}/to-source`, { method: 'POST', body: '{}' }); closeModal(); await selectNotebook(state.currentId, true); toast('Added as source'); }
      catch (e) { toast(e.message); }
    }
    if (b.dataset.act === 'delete' && confirm('Delete this note?')) {
      try { await api(`/api/notebooks/${state.currentId}/notes/${note.id}`, { method: 'DELETE' }); state.notes = state.notes.filter(n => n.id !== note.id); renderNotes(); closeModal(); toast('Note deleted'); }
      catch (e) { toast(e.message); }
    }
  }));
}
function modeLine(note) {
  return `<p class="muted small-text">${note.mode === 'gemini' ? 'Written by Gemini from your selected sources.' : 'Extractive, source-based — Gemini not connected.'}</p>`;
}

function openStructuredNote(note) {
  const d = note.data || {};
  if (note.kind === 'flashcards' && d.cards) return openFlashcards(note, d.cards);
  if (note.kind === 'quiz' && d.questions) return openQuiz(note, d.questions);
  if ((note.kind === 'slides' || note.kind === 'presentation') && d.slides) return openSlides(note, d.slides);
  if (note.kind === 'mindmap' && d.tree) return openMindmap(note, d.tree);
  if (note.kind === 'infographic') return openInfographic(note, d);
  if (note.kind === 'data-table' && d.rows) return openDataTable(note, d);
  if (note.kind === 'timeline' && d.events) return openTimeline(note, d.events);
  // fallback: plain content
  openModal(note.title, modeLine(note) + `<div class="note-content">${cleanMd(note.content)}</div>` + noteActionsHtml(note));
  wireNoteActions(note);
}

function openFlashcards(note, cards) {
  let i = 0, flipped = false; const known = new Set();
  openModal(note.title, modeLine(note) + `<div id="fcBox"></div>` + noteActionsHtml(note));
  wireNoteActions(note);
  const render = () => {
    const c = cards[i];
    $('#fcBox').innerHTML = `
      <div class="flashcard" id="fcCard" title="Tap to flip">
        <span class="side-label">${flipped ? 'Answer' : 'Question'} · Card ${i + 1} of ${cards.length}</span>
        <div class="card-text">${esc(flipped ? c.back : c.front)}</div>
        ${flipped && c.source ? `<div class="muted small-text">From ${esc(c.source)}</div>` : ''}
        <span class="muted small-text">Tap card to flip</span>
      </div>
      <div class="card-nav">
        <button class="btn" id="fcPrev" type="button" ${i === 0 ? 'disabled' : ''}>← Prev</button>
        <button class="btn" id="fcKnow" type="button">✓ I know this</button>
        <button class="btn" id="fcDont" type="button">✗ Still learning</button>
        <button class="btn" id="fcNext" type="button" ${i === cards.length - 1 ? 'disabled' : ''}>Next →</button>
      </div>
      <p class="muted small-text" style="text-align:center">Known: ${known.size} / ${cards.length}</p>`;
    $('#fcCard').addEventListener('click', () => { flipped = !flipped; render(); });
    const prev = $('#fcPrev'), next = $('#fcNext');
    if (prev) prev.addEventListener('click', () => { i--; flipped = false; render(); });
    if (next) next.addEventListener('click', () => { i++; flipped = false; render(); });
    $('#fcKnow').addEventListener('click', () => { known.add(i); if (i < cards.length - 1) { i++; flipped = false; } render(); });
    $('#fcDont').addEventListener('click', () => { known.delete(i); flipped = true; render(); });
  };
  render();
}

function openQuiz(note, questions) {
  let answered = 0, score = 0;
  openModal(note.title, modeLine(note) + `<p class="kv"><b>Score:</b> <span id="quizScore">0 / ${questions.length}</span></p><div id="quizBox"></div>` + noteActionsHtml(note));
  wireNoteActions(note);
  $('#quizBox').innerHTML = questions.map((q, qi) => `
    <div class="quiz-q"><strong>Q${qi + 1}.</strong> ${esc(q.question)}
      ${(q.options || []).map((o, oi) => `<button type="button" class="quiz-opt" data-q="${qi}" data-o="${oi}">${'ABCD'[oi]}. ${esc(o)}</button>`).join('')}
      <div class="quiz-explain hidden" id="quizExp${qi}"></div>
    </div>`).join('');
  document.querySelectorAll('.quiz-opt').forEach(btn => btn.addEventListener('click', () => {
    const qi = Number(btn.dataset.q), oi = Number(btn.dataset.o), q = questions[qi];
    const box = btn.closest('.quiz-q');
    if (box.dataset.done) return;
    box.dataset.done = '1'; answered++;
    box.querySelectorAll('.quiz-opt').forEach((b, j) => {
      if (j === q.answerIndex) b.classList.add('correct');
      else if (j === oi) b.classList.add('wrong');
      b.disabled = true;
    });
    if (oi === q.answerIndex) score++;
    const exp = $('#quizExp' + qi);
    exp.innerHTML = (oi === q.answerIndex ? '✓ Correct. ' : '✗ Not quite. ') + esc(q.explanation || '') + (q.source ? ` <em>(from ${esc(q.source)})</em>` : '');
    exp.classList.remove('hidden');
    $('#quizScore').textContent = `${score} / ${questions.length}${answered === questions.length ? ' — finished!' : ''}`;
  }));
}

function openSlides(note, slides) {
  let i = 0;
  const isPres = note.kind === 'presentation';
  openModal(note.title, modeLine(note) +
    (isPres ? '<p class="muted small-text">Narrated presentation mode: fullscreen slides with browser voice. This is not an MP4 video file.</p>' : '') +
    `<div id="slideBox"></div>` +
    noteActionsHtml(note, `<button class="btn" data-act="present" type="button">▶ Present${isPres ? ' with narration' : ''}</button>
      <button class="btn" data-act="dlhtml" type="button">Download HTML</button>
      <button class="btn" data-act="print" type="button">Print / PDF</button>`));
  wireNoteActions(note);
  const render = () => {
    const sl = slides[i];
    $('#slideBox').innerHTML = `
      <div class="slide-view slide-print"><h2>${esc(sl.title)}</h2>
      <ul>${(sl.bullets || []).map(b => `<li>${esc(b)}</li>`).join('')}</ul></div>
      <div class="card-nav">
        <button class="btn" id="slPrev" type="button" ${i === 0 ? 'disabled' : ''}>← Prev</button>
        <span class="muted">Slide ${i + 1} of ${slides.length}</span>
        <button class="btn" id="slNext" type="button" ${i === slides.length - 1 ? 'disabled' : ''}>Next →</button>
      </div>`;
    const prev = $('#slPrev'), next = $('#slNext');
    if (prev) prev.addEventListener('click', () => { i--; render(); });
    if (next) next.addEventListener('click', () => { i++; render(); });
  };
  render();
  document.querySelector('[data-act="present"]').addEventListener('click', () => presentSlides(note, slides, isPres));
  document.querySelector('[data-act="print"]').addEventListener('click', () => window.print());
  document.querySelector('[data-act="dlhtml"]').addEventListener('click', () => {
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(note.title)}</title><style>body{font-family:sans-serif;max-width:800px;margin:40px auto;padding:0 20px}section{border:1px solid #ddd;border-radius:16px;padding:30px;margin-bottom:24px}h2{margin-top:0}</style></head><body>` +
      slides.map(sl => `<section><h2>${esc(sl.title)}</h2><ul>${(sl.bullets || []).map(b => `<li>${esc(b)}</li>`).join('')}</ul></section>`).join('') + '</body></html>';
    downloadBlob(new Blob([html], { type: 'text/html' }), note.title.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() + '.html');
  });
}
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
function presentSlides(note, slides, narrate) {
  closeModal();
  let i = 0, playing = narrate;
  const ov = document.createElement('div');
  ov.className = 'present-overlay';
  document.body.appendChild(ov);
  if (ov.requestFullscreen) ov.requestFullscreen().catch(() => {});
  const speak = () => {
    if (!playing || !window.speechSynthesis) return;
    speechSynthesis.cancel();
    const sl = slides[i];
    const u = new SpeechSynthesisUtterance(sl.title + '. ' + (sl.bullets || []).join('. '));
    u.onend = () => { if (playing && i < slides.length - 1) { i++; render(); } };
    speechSynthesis.speak(u);
  };
  const render = () => {
    const sl = slides[i];
    ov.innerHTML = `
      <div class="present-slide"><h2>${esc(sl.title)}</h2>
      <ul>${(sl.bullets || []).map(b => `<li>${esc(b)}</li>`).join('')}</ul></div>
      <div class="present-bar">
        <button class="btn" id="prPrev" type="button">← Prev</button>
        <span>Slide ${i + 1} / ${slides.length}${narrate ? ' · Presentation mode (not MP4)' : ''}</span>
        <button class="btn" id="prPlay" type="button">${playing ? '⏸ Pause narration' : '▶ Play narration'}</button>
        <button class="btn" id="prNext" type="button">Next →</button>
        <button class="btn" id="prExit" type="button">✕ Exit</button>
      </div>`;
    $('#prPrev').addEventListener('click', () => { if (i > 0) i--; render(); });
    $('#prNext').addEventListener('click', () => { if (i < slides.length - 1) i++; render(); });
    $('#prPlay').addEventListener('click', () => { playing = !playing; if (!playing) stopSpeech(); render(); });
    $('#prExit').addEventListener('click', exit);
    speak();
  };
  const exit = () => { playing = false; stopSpeech(); ov.remove(); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); };
  render();
}

function openMindmap(note, tree) {
  // Simple radial-ish tree: root centre-left, branches stacked, click node -> ask chat
  const branches = tree.children || [];
  const rowH = 64, width = 760;
  const height = Math.max(220, branches.reduce((a, b) => a + Math.max(1, (b.children || []).length), 0) * rowH + 40);
  let y = 30; const parts = [];
  const nodeSvg = (x, yy, label, fill, q) => `
    <g class="mindmap-node" data-q="${esc(q)}"><rect x="${x}" y="${yy - 20}" width="${Math.min(230, 26 + label.length * 7.5)}" height="40" rx="12" fill="${fill}" stroke="#4f46e5"/>
    <text x="${x + 13}" y="${yy + 5}" font-size="13.5" fill="currentColor">${esc(label.slice(0, 30))}</text></g>`;
  parts.push(nodeSvg(10, height / 2, tree.label, '#eef0fa', `Summarise ${tree.label}`));
  for (const b of branches) {
    const kids = b.children || [];
    const span = Math.max(1, kids.length) * rowH;
    const by = y + span / 2;
    parts.push(`<line x1="240" y1="${height / 2}" x2="290" y2="${by}" stroke="#b9bce0"/>`);
    parts.push(nodeSvg(290, by, b.label, '#fff', `What do the sources say about ${b.label}?`));
    kids.forEach((k, ki) => {
      const ky = y + ki * rowH + rowH / 2;
      parts.push(`<line x1="520" y1="${by}" x2="560" y2="${ky}" stroke="#d5d7ee"/>`);
      parts.push(nodeSvg(560, ky, k.label, '#fff', `Explain ${k.label} from the sources`));
    });
    y += span;
  }
  openModal(note.title, modeLine(note) +
    `<p class="muted small-text">Tap any node to ask the chat about it.</p>
     <div class="mindmap-wrap"><svg width="${width}" height="${height}" role="img" aria-label="Mind map">${parts.join('')}</svg></div>` +
    noteActionsHtml(note));
  wireNoteActions(note);
  document.querySelectorAll('.mindmap-node').forEach(n => n.addEventListener('click', () => {
    closeModal(); $('#chatInput').value = n.dataset.q;
    if (window.innerWidth <= 1020) showPanel('chat');
    $('#chatForm').requestSubmit();
  }));
}

function infographicSvg(d) {
  const points = (d.points || []).slice(0, 5);
  const stats = (d.stats || []).slice(0, 4);
  const wrap = (t, n) => { const words = String(t).split(' '); const lines = []; let line = ''; for (const w of words) { if ((line + ' ' + w).length > n) { lines.push(line); line = w; } else line = line ? line + ' ' + w : w; } if (line) lines.push(line); return lines.slice(0, 3); };
  let y = 150;
  const pointSvg = points.map(p => {
    const lines = wrap(p, 62);
    const block = `<circle cx="52" cy="${y - 5}" r="6" fill="#7c3aed"/>` +
      lines.map((l, i) => `<text x="72" y="${y + i * 21}" font-size="16" fill="#22243d">${esc(l)}</text>`).join('');
    y += lines.length * 21 + 22;
    return block;
  }).join('');
  const statSvg = stats.map((st, i) => `
    <rect x="${40 + i * 185}" y="${y + 6}" width="170" height="86" rx="14" fill="#eef0fa"/>
    <text x="${58 + i * 185}" y="${y + 48}" font-size="27" font-weight="bold" fill="#4f46e5">${esc(String(st.value).slice(0, 12))}</text>
    <text x="${58 + i * 185}" y="${y + 74}" font-size="14" fill="#5b5f7a">${esc(String(st.label).slice(0, 20))}</text>`).join('');
  const height = y + 130;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="${height}" viewBox="0 0 800 ${height}">
    <rect width="800" height="${height}" fill="#ffffff"/>
    <rect width="800" height="104" fill="#4f46e5"/>
    <text x="40" y="52" font-size="30" font-weight="bold" fill="#ffffff" font-family="sans-serif">${esc(String(d.title || 'Infographic').slice(0, 44))}</text>
    <text x="40" y="82" font-size="15" fill="#d9dbff" font-family="sans-serif">${esc((d.topics || []).slice(0, 6).join(' · '))}</text>
    <g font-family="sans-serif">${pointSvg}${statSvg}</g></svg>`;
}
function openInfographic(note, d) {
  const svg = infographicSvg(d);
  openModal(note.title, modeLine(note) +
    `<div class="mindmap-wrap">${svg}</div>` +
    noteActionsHtml(note, `<button class="btn" data-act="png" type="button">Download PNG</button><button class="btn" data-act="svg" type="button">Download SVG</button>`));
  wireNoteActions(note);
  document.querySelector('[data-act="svg"]').addEventListener('click', () =>
    downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), 'infographic.svg'));
  document.querySelector('[data-act="png"]').addEventListener('click', () => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.width * 2; canvas.height = img.height * 2;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(b => downloadBlob(b, 'infographic.png'), 'image/png');
    };
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  });
}

function openDataTable(note, d) {
  openModal(note.title, modeLine(note) +
    `<div class="table-scroll"><table class="data-table"><thead><tr>${(d.headers || []).map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
     <tbody>${(d.rows || []).map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` +
    noteActionsHtml(note, `<button class="btn" data-act="csv" type="button">Download CSV</button>`));
  wireNoteActions(note);
  document.querySelector('[data-act="csv"]').addEventListener('click', () => {
    const csvCell = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
    const csv = [(d.headers || []).map(csvCell).join(','), ...(d.rows || []).map(r => r.map(csvCell).join(','))].join('\n');
    downloadBlob(new Blob([csv], { type: 'text/csv' }), 'data-table.csv');
  });
}

function openTimeline(note, events) {
  openModal(note.title, modeLine(note) +
    (events.length
      ? events.map(e => `<div class="timeline-item"><span class="timeline-year">${esc(e.year)}</span><div>${esc(e.event)}${e.source ? `<div class="muted small-text">From ${esc(e.source)}</div>` : ''}</div></div>`).join('')
      : '<div class="empty">No dated events (years) were found in the selected sources.</div>') +
    noteActionsHtml(note));
  wireNoteActions(note);
}

/* ----- manual note ----- */
const manualBtn = $('#manualNoteBtn');
if (manualBtn) manualBtn.addEventListener('click', () => {
  if (!state.currentId) { toast('Create a notebook first'); return; }
  openModal('Write a note', `
    <label>Title<input id="manualTitle" type="text" maxlength="200" placeholder="Note title"></label>
    <label>Note<textarea id="manualContent" rows="9" placeholder="Write your note… (Markdown works)"></textarea></label>
    <div class="modal-actions"><button class="btn primary" id="manualSave" type="button">Save note</button></div>`);
  $('#manualSave').addEventListener('click', async () => {
    try {
      const { note } = await api(`/api/notebooks/${state.currentId}/notes`, { method: 'POST', body: JSON.stringify({ title: $('#manualTitle').value, content: $('#manualContent').value }) });
      state.notes.unshift(note); renderNotes(); closeModal(); toast('Note saved — convert it to a source any time');
    } catch (e) { toast(e.message); }
  });
});

/* ----- notebook settings / share / export ----- */
const nbSettingsBtn = $('#nbSettingsBtn');
if (nbSettingsBtn) nbSettingsBtn.addEventListener('click', () => {
  if (!state.current) { toast('Select a notebook first'); return; }
  const nb = state.current, u = state.usage || {};
  openModal('Notebook settings', `
    <p class="kv"><b>Your role:</b> ${esc(nb._role || 'owner')} · <b>Usage:</b> ${u.sources || 0} sources (${(u.sourceChars || 0).toLocaleString()} chars), ${u.chats || 0} chat messages, ${u.notes || 0} notes</p>
    <label>Title<input id="setTitle" type="text" value="${esc(nb.title)}" maxlength="120"></label>
    <label>Icon (emoji)<input id="setIcon" type="text" value="${esc(nb.icon || '📓')}" maxlength="8"></label>
    <label>Colour<input id="setColor" type="color" value="${esc(nb.color || '#4f46e5')}" style="height:44px;padding:4px"></label>
    <label>Collection / folder<input id="setCollection" type="text" value="${esc(nb.collection || '')}" maxlength="60" placeholder="e.g. Work, Studies"></label>
    <label>Custom instructions for answers<textarea id="setCustom" rows="3" maxlength="2000" placeholder="e.g. Explain like I am preparing for an interview">${esc(nb.custom_instructions || '')}</textarea></label>
    <label>Output language<select id="setLang" class="field">
      ${['English', 'Tamil', 'Hindi', 'Telugu', 'Malayalam', 'Kannada', 'Spanish', 'French', 'German'].map(l => `<option ${nb.output_language === l ? 'selected' : ''}>${l}</option>`).join('')}
    </select></label>
    <label>Answer style<select id="setStyle" class="field">
      ${[['concise', 'Concise'], ['balanced', 'Balanced'], ['detailed', 'Detailed']].map(([v, l]) => `<option value="${v}" ${nb.answer_style === v ? 'selected' : ''}>${l}</option>`).join('')}
    </select></label>
    <div class="modal-actions">
      <button class="btn primary" id="setSave" type="button">Save settings</button>
      <button class="btn" id="setClearChat" type="button">Delete chat history</button>
    </div>
    <p class="muted small-text">Settings can be changed by the notebook owner. Custom instructions/language/style apply to Gemini answers.</p>`);
  $('#setSave').addEventListener('click', async () => {
    try {
      await api(`/api/notebooks/${state.currentId}`, { method: 'PATCH', body: JSON.stringify({
        title: $('#setTitle').value, icon: $('#setIcon').value, color: $('#setColor').value,
        collection: $('#setCollection').value, customInstructions: $('#setCustom').value,
        outputLanguage: $('#setLang').value, answerStyle: $('#setStyle').value,
      }) });
      closeModal(); await loadNotebooks(state.currentId); toast('Notebook settings saved');
    } catch (e) { toast(e.message); }
  });
  $('#setClearChat').addEventListener('click', async () => {
    if (!confirm('Delete this notebook’s chat history?')) return;
    try { await api(`/api/notebooks/${state.currentId}/chats`, { method: 'DELETE' }); state.chats = []; renderChats(); closeModal(); toast('Chat history deleted'); }
    catch (e) { toast(e.message); }
  });
});

const shareBtn = $('#shareBtn');
if (shareBtn) shareBtn.addEventListener('click', async () => {
  if (!state.currentId) { toast('Select a notebook first'); return; }
  let shares = [], hasPublicLink = !!state.current?.hasPublicLink, ownerError = '';
  try { const r = await api(`/api/notebooks/${state.currentId}/shares`); shares = r.shares; hasPublicLink = r.hasPublicLink; }
  catch (e) { ownerError = e.message; }
  openModal('Share notebook', `
    ${ownerError ? `<p class="error">${esc(ownerError)} — sharing is managed by the owner.</p>` : `
    <label>Share with (their account email)<input id="shareEmail" type="email" placeholder="friend@example.com"></label>
    <label>Role<select id="shareRole" class="field"><option value="viewer">Viewer (read + chat)</option><option value="editor">Editor (add sources, notes, studio)</option></select></label>
    <div class="modal-actions"><button class="btn primary" id="shareAdd" type="button">Share</button></div>
    <h4>People with access</h4>
    <div id="shareList">${shares.length ? shares.map(sh => `
      <div class="share-row"><span>${esc(sh.name)} · ${esc(sh.email)} <span class="role-tag">${esc(sh.role)}</span></span>
      <button class="btn small danger" data-unshare="${sh.user_id}" type="button">Remove</button></div>`).join('') : '<p class="muted">Not shared with anyone yet.</p>'}</div>
    <h4>Public read-only link</h4>
    <p class="muted small-text">${hasPublicLink ? 'A public link is active. Anyone with it can view sources list and notes (read-only). Creating a new link revokes the old one.' : 'No public link. Anyone with the link will be able to view this notebook read-only.'}</p>
    <div class="modal-actions">
      <button class="btn" id="publicCreate" type="button">${hasPublicLink ? 'Create new link (revokes old)' : 'Create public link'}</button>
      ${hasPublicLink ? '<button class="btn danger" id="publicRevoke" type="button">Revoke public link</button>' : ''}
    </div>
    <p id="publicLinkOut" class="kv"></p>`}`);
  if (ownerError) return;
  $('#shareAdd').addEventListener('click', async () => {
    try {
      await api(`/api/notebooks/${state.currentId}/shares`, { method: 'POST', body: JSON.stringify({ email: $('#shareEmail').value, role: $('#shareRole').value }) });
      toast('Shared'); shareBtn.click();
    } catch (e) { toast(e.message); }
  });
  document.querySelectorAll('[data-unshare]').forEach(b => b.addEventListener('click', async () => {
    try { await api(`/api/notebooks/${state.currentId}/shares/${b.dataset.unshare}`, { method: 'DELETE' }); toast('Access removed'); shareBtn.click(); }
    catch (e) { toast(e.message); }
  }));
  $('#publicCreate').addEventListener('click', async () => {
    try {
      const r = await api(`/api/notebooks/${state.currentId}/share/public`, { method: 'POST', body: '{}' });
      const url = location.origin + r.path;
      $('#publicLinkOut').innerHTML = `Public link: <a href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a>`;
      try { await navigator.clipboard.writeText(url); toast('Public link copied'); } catch {}
    } catch (e) { toast(e.message); }
  });
  const revoke = $('#publicRevoke');
  if (revoke) revoke.addEventListener('click', async () => {
    try { await api(`/api/notebooks/${state.currentId}/share/public`, { method: 'DELETE' }); toast('Public link revoked'); shareBtn.click(); }
    catch (e) { toast(e.message); }
  });
});

const exportBtn = $('#exportBtn');
if (exportBtn) exportBtn.addEventListener('click', () => {
  if (!state.currentId) { toast('Select a notebook first'); return; }
  const a = document.createElement('a');
  a.href = `/api/notebooks/${state.currentId}/export.zip`;
  document.body.appendChild(a); a.click(); a.remove();
  toast('Exporting notebook (.zip with sources, notes, chat)');
});

/* ----- Discover ----- */
const discoverBtn = $('#discoverBtn');
if (discoverBtn) discoverBtn.addEventListener('click', () => {
  if (!state.currentId) { toast('Create a notebook first'); return; }
  openModal('Discover sources', `
    <label>Topic<input id="discoverQuery" type="text" placeholder="e.g. zero trust security best practices" maxlength="300"></label>
    <div class="modal-actions">
      <button class="btn primary" id="fastResearch" type="button">Fast Research (search web)</button>
      <button class="btn" id="deepResearch" type="button">Deep Research (Gemini + report)</button>
    </div>
    <p class="muted small-text">Fast: search the web, review results, import the ones you pick. Deep: Gemini plans searches, imports up to 8 pages and writes a cited report (needs Gemini key).</p>
    <p id="discoverStatus" class="status hidden"></p>
    <div id="discoverResults"></div>`);
  const status = m => { const el = $('#discoverStatus'); el.textContent = m || ''; el.classList.toggle('hidden', !m); };
  $('#fastResearch').addEventListener('click', async () => {
    const query = $('#discoverQuery').value.trim();
    if (!query) { toast('Type a topic first'); return; }
    status('Searching the web…'); $('#discoverResults').innerHTML = '';
    try {
      const { results } = await api(`/api/notebooks/${state.currentId}/discover/search`, { method: 'POST', body: JSON.stringify({ query }) });
      status(results.length + ' results — tick the ones to import as sources:');
      $('#discoverResults').innerHTML = results.map((r, i) => `
        <label class="discover-result" style="font-weight:400;margin:0 0 8px">
          <input type="checkbox" class="discover-check" value="${esc(r.url)}" ${i < 3 ? 'checked' : ''}>
          <span><strong>${esc(r.title)}</strong><br><span class="muted small-text">${esc(r.url)}</span>
          ${r.snippet ? `<br><span class="small-text">${esc(r.snippet.slice(0, 220))}</span>` : ''}</span>
        </label>`).join('') +
        '<div class="modal-actions"><button class="btn primary" id="discoverImport" type="button">Import selected as sources</button></div>';
      $('#discoverImport').addEventListener('click', async () => {
        const urls = [...document.querySelectorAll('.discover-check:checked')].map(c => c.value);
        if (!urls.length) { toast('Tick at least one result'); return; }
        status('Importing ' + urls.length + ' pages…');
        try {
          const r = await api(`/api/notebooks/${state.currentId}/discover/import`, { method: 'POST', body: JSON.stringify({ urls }) });
          status(`Imported ${r.imported.length} source(s)${r.failed.length ? `, ${r.failed.length} failed (${r.failed.map(f => f.error).join('; ')})` : ''}.`);
          await selectNotebook(state.currentId, true);
          if (r.imported.length) setTimeout(closeModal, 900);
        } catch (e) { status('✕ ' + e.message); }
      });
    } catch (e) { status('✕ ' + e.message); }
  });
  $('#deepResearch').addEventListener('click', async () => {
    const query = $('#discoverQuery').value.trim();
    if (!query) { toast('Type a topic first'); return; }
    status('Deep Research running — planning searches, importing pages, writing cited report… (can take a minute)');
    try {
      const r = await api(`/api/notebooks/${state.currentId}/discover/deep`, { method: 'POST', body: JSON.stringify({ query }) });
      status(`Done — imported ${r.imported} sources and saved the report to notes.`);
      await selectNotebook(state.currentId, true);
      setTimeout(() => openNote(r.note.id), 600);
    } catch (e) { status('✕ ' + e.message); }
  });
});

/* ----- public read-only view ----- */
async function renderPublicView(token) {
  const view = $('#publicView');
  view.classList.remove('hidden');
  view.innerHTML = '<p class="muted">Loading shared notebook…</p>';
  try {
    const data = await api('/api/public/' + token);
    document.title = data.notebook.title;
    view.innerHTML = `
      <div class="brand"><span class="logo">C</span><span>CiteNote AI</span><span class="role-tag">public · read-only</span></div>
      <h1 style="margin:22px 0 6px">${esc(data.notebook.icon || '📓')} ${esc(data.notebook.title)}</h1>
      <p class="muted">Shared notebook — view only. Create your own account to build notebooks like this.</p>
      <h3>Sources (${data.sources.length})</h3>
      ${data.sources.map(s => `<div class="share-row"><span><span class="kind-tag">${esc(s.kind)}</span>${esc(s.title)}</span><span class="muted">${Math.max(1, Math.round(s.char_count / 1000))}k chars</span></div>`).join('') || '<p class="muted">No sources.</p>'}
      <h3 style="margin-top:26px">Notes (${data.notes.length})</h3>
      ${data.notes.map(n => `<article class="guide-box" style="margin:0 0 14px"><h4>${esc(n.title)}</h4><div class="note-content">${cleanMd(n.content)}</div></article>`).join('') || '<p class="muted">No notes.</p>'}
      <p><a href="/">Open CiteNote AI →</a></p>`;
  } catch (e) {
    view.innerHTML = `<div class="empty big-empty"><h3>Link unavailable</h3><p>${esc(e.message)}</p><p><a href="/">Open CiteNote AI →</a></p></div>`;
  }
}
