/* ============================================================
   API - part 2: rendering, navigation, setup, chat, lock.
   Loaded after app.js; shares the same top-level scope.
   ============================================================ */

/* ---------------- rendering ---------------- */

let showAll = {};        // keyId -> bool, for the tile cap
let renderQueued = false;

function scheduleRender(fn) {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; try { fn(); } catch (e) { console.error(e); } });
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) { n.textContent = text; n.dir = 'auto'; }
  return n;
}

function renderKeys() {
  const list = $('#keyList');
  list.textContent = '';
  $('#keysEmpty').hidden = state.keys.length > 0;
  $('#tbSub').textContent = state.keys.length ? state.keys.length + ' ' + t('tab.keys').toLowerCase() : '';

  state.keys.forEach(k => {
    const h = hueOf(k.name + k.provider);
    const models = (state.models[k.id] && state.models[k.id].list) || [];
    const status = k.status === 'live' ? models.length + ' ' + t('keys.status.live')
      : k.status === 'loading' ? t('keys.status.loading')
      : k.status === 'error' ? t('keys.status.error') : t('keys.status.none');

    const card = el('div', 'keycard');
    const dot = el('div', 'kc-dot', initials(k.name));
    dot.style.background = 'linear-gradient(135deg,hsl(' + h + ' 78% 63%),hsl(' + ((h + 38) % 360) + ' 72% 47%))';
    const body = el('div', 'kc-body');
    body.appendChild(el('div', 'kc-name', k.name));
    body.appendChild(el('div', 'kc-meta', status + ' \u00b7 ' + shortLabel(k)));
    const edit = el('button', 'kc-act');
    edit.setAttribute('aria-label', t('keys.edit'));
    edit.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 20h4l10-10-4-4L4 16v4z"/></svg>';
    const del = el('button', 'kc-act');
    del.setAttribute('aria-label', t('keys.delete'));
    del.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/></svg>';
    card.append(dot, body, edit, del);
    card.addEventListener('click', ev => {
      if (ev.target.closest('button') === edit) { openWizard(k.id); return; }
      if (ev.target.closest('button') === del) { deleteKey(k.id); return; }
      setTab('models');
    });
    list.appendChild(card);
  });
}

function modelTile(keyId, m, keyName) {
  const tile = el('div', 'tile');
  tile.setAttribute('role', 'button');
  tile.setAttribute('tabindex', '0');
  const icon = el('span', 'tile-icon');
  icon.innerHTML = iconSVG(m.id, m.name);
  tile.appendChild(icon);
  tile.appendChild(el('span', 'tile-name', m.name));
  const tags = el('span', 'tile-tags');
  tags.appendChild(el('span', 'tag ' + safeKind(m.kind), safeKind(m.kind)));
  if (keyName && filterKind === 'all' && !$('#modelSearch').value.trim()) tags.appendChild(el('span', 'tag', keyName));
  tile.appendChild(tags);

  const star = el('button', 'tile-star');
  star.setAttribute('aria-pressed', isFav(keyId, m.id) ? 'true' : 'false');
  star.setAttribute('aria-label', t('models.fav'));
  star.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 4l2.5 5.2 5.7.8-4.1 4 1 5.7L12 17l-5.1 2.7 1-5.7-4.1-4 5.7-.8z"/></svg>';
  star.addEventListener('click', ev => { ev.stopPropagation(); toggleFav(keyId, m.id); });
  tile.appendChild(star);

  const open = () => startChat(keyId, m);
  tile.addEventListener('click', ev => { if (ev.target.closest('.tile-star')) return; open(); });
  tile.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); } });
  return tile;
}

function recentModels() {
  const seen = new Set();
  const out = [];
  sortedConvs().forEach(c => {
    const ref = modelRef(c.keyId, c.modelId);
    if (seen.has(ref)) return;
    if (isFav(c.keyId, c.modelId)) return;
    const key = keyById(c.keyId);
    const entry = key && state.models[c.keyId];
    const found = entry && entry.list.find(m => m.id === c.modelId);
    if (!key || !found) return;
    seen.add(ref);
    out.push({ keyId: c.keyId, model: found, keyName: key.name });
  });
  return out.slice(0, RECENT_COUNT);
}

function favModels() {
  const out = [];
  state.favs.forEach(ref => {
    const at = ref.indexOf('::');
    if (at < 0) return;
    const keyId = ref.slice(0, at), modelId = ref.slice(at + 2);
    const key = keyById(keyId);
    const entry = state.models[keyId];
    const found = entry && entry.list.find(m => m.id === modelId);
    if (!key || !found) return;
    out.push({ keyId, model: found, keyName: key.name });
  });
  return out;
}

function modelMatches(m, q, kind) {
  if (kind !== 'all' && safeKind(m.kind) !== kind) return false;
  if (!q) return true;
  return m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q);
}

function renderModels() {
  const wrap = $('#modelGroups');
  const q = ($('#modelSearch').value || '').trim().toLowerCase();
  const frag = document.createDocumentFragment();
  let total = 0;
  let loading = state.keys.some(k => k.status === 'loading');

  const oldBar = $('#modelsLoadBar');
  if (oldBar) oldBar.remove();
  if (loading) {
    const bar = el('div', 'loadbar');
    bar.id = 'modelsLoadBar';
    bar.appendChild(el('i'));
    wrap.parentNode.insertBefore(bar, wrap);
  }

  const grid = items => {
    const g = el('div', 'grid');
    items.forEach(it => g.appendChild(modelTile(it.keyId, it.model, it.keyName)));
    return g;
  };

  if (!q) {
    const favs = favModels().filter(it => modelMatches(it.model, q, filterKind));
    if (favs.length) {
      const sec = el('div', 'mgroup');
      sec.appendChild(el('div', 'sec-head', t('models.fav')));
      sec.appendChild(grid(favs));
      frag.appendChild(sec);
      total += favs.length;
    }
    const recents = recentModels().filter(it => modelMatches(it.model, q, filterKind));
    if (recents.length) {
      const sec = el('div', 'mgroup');
      sec.appendChild(el('div', 'sec-head', t('models.recent')));
      sec.appendChild(grid(recents));
      frag.appendChild(sec);
      total += recents.length;
    }
  }

  state.keys.forEach(k => {
    const entry = state.models[k.id] || { list: [] };
    const models = entry.list.filter(m => modelMatches(m, q, filterKind));
    if (q && !models.length) return;
    if (filterKind !== 'all' && !models.length) return;
    total += models.length;

    const group = el('div', 'mgroup');
    const head = el('div', 'mgroup-head');
    const dot = el('span', 'mgroup-dot');
    dot.style.background = 'hsl(' + hueOf(k.name + k.provider) + ' 75% 60%)';
    head.appendChild(dot);
    head.appendChild(el('span', 'mgroup-name', k.name));
    head.appendChild(el('span', 'mgroup-count', models.length ? String(models.length) : ''));
    const addBtn = el('button', 'mgroup-add', '+');
    addBtn.setAttribute('aria-label', t('models.addManual'));
    addBtn.addEventListener('click', () => addManualModel(k.id));
    head.appendChild(addBtn);
    group.appendChild(head);

    if (!models.length && k.status === 'loading') {
      const p = el('div', 'mgroup-err');
      p.innerHTML = '<span class="spin"></span> ' + esc(t('models.loading'));
      group.appendChild(p);
      frag.appendChild(group);
      return;
    }
    if (!models.length && k.status === 'error') {
      const errBox = el('div', 'mgroup-err');
      errBox.appendChild(el('div', null, k.error || t('models.noModels')));
      if (k.hint === 'relay') {
        const b = el('button', 'hint-btn', t('models.useRelay'));
        b.style.marginTop = '8px';
        b.addEventListener('click', openRelaySheet);
        errBox.appendChild(b);
      }
      group.appendChild(errBox);
    }

    if (models.length) {
      const cap = showAll[k.id] ? models.length : Math.min(models.length, TILES_PER_GROUP);
      const g = el('div', 'grid');
      for (let i = 0; i < cap; i++) g.appendChild(modelTile(k.id, models[i], null));
      if (models.length > cap) {
        const more = el('button', 'tile tile-add');
        more.appendChild(el('span', 'tile-name', 'Show ' + (models.length - cap) + ' more'));
        more.addEventListener('click', () => { showAll[k.id] = true; renderModels(); });
        g.appendChild(more);
      }
      if (!q && filterKind === 'all') {
        const add = el('button', 'tile tile-add');
        add.innerHTML = '<span class="tile-icon tile-icon-add"><svg viewBox="0 0 44 44"><path d="M22 14v16M14 22h16"/></svg></span>';
        add.appendChild(el('span', 'tile-name', t('models.addManual')));
        const tg = el('span', 'tile-tags');
        tg.appendChild(el('span', 'tag', 'fallback'));
        add.appendChild(tg);
        add.addEventListener('click', () => addManualModel(k.id));
        g.appendChild(add);
      }
      group.appendChild(g);
    }
    frag.appendChild(group);
  });

  wrap.textContent = '';
  wrap.appendChild(frag);

  const nothing = total === 0;
  $('#modelsEmpty').hidden = !nothing;
  const title = $('#modelsEmptyTitle');
  const text = $('#modelsEmptyText');
  const btn = $('#modelsEmptyBtn');
  if (nothing) {
    if (q) {
      title.textContent = t('models.empty.search');
      text.textContent = '';
      btn.hidden = true;
    } else if (!state.keys.length) {
      title.textContent = t('models.empty.title');
      text.textContent = t('models.empty.text');
      btn.hidden = false;
      btn.textContent = t('models.addFirst');
      btn.onclick = () => openWizard(null);
    } else if (filterKind !== 'all') {
      title.textContent = t('models.empty.search');
      text.textContent = '';
      btn.hidden = true;
    } else {
      title.textContent = t('models.empty.title');
      text.textContent = t('models.loading');
      btn.hidden = true;
    }
  }
}

function chatRow(conv) {
  const row = el('div', 'chat-row');
  if (state.active && state.active.convId === conv.id) row.classList.add('current');
  const icon = el('div', 'cr-icon');
  icon.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 5h16v11H9l-5 4z"/></svg>';
  const body = el('div', 'cr-body');
  body.appendChild(el('div', 'cr-title', convTitle(conv)));
  const when = new Date(conv.ts || conv.created || Date.now());
  const meta = (conv.modelName || '') + ' \u00b7 ' +
    when.toLocaleTimeString(lang === 'ar' ? 'ar-MA' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  body.appendChild(el('div', 'cr-meta', meta));
  const ren = el('button', 'cr-act');
  ren.setAttribute('aria-label', t('chats.rename'));
  ren.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 20h4l10-10-4-4L4 16v4z"/></svg>';
  ren.addEventListener('click', ev => { ev.stopPropagation(); renameConv(conv.id); });
  row.append(icon, body, ren);
  row.addEventListener('click', () => openConv(conv.id));
  return row;
}

function dayBucket(ts) {
  const d = new Date(ts || 0);
  const now = new Date();
  const startOf = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(d)) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return 'earlier';
}

function renderChats() {
  const list = $('#chatList');
  const q = ($('#chatSearch').value || '').trim().toLowerCase();
  const all = sortedConvs();
  const shown = all.filter(c => {
    if (!q) return true;
    return convTitle(c).toLowerCase().includes(q) || String(c.modelName || '').toLowerCase().includes(q);
  });
  list.textContent = '';
  const frag = document.createDocumentFragment();
  const groups = { today: [], yesterday: [], earlier: [] };
  shown.forEach(c => groups[dayBucket(c.ts || c.created)].push(c));
  ['today', 'yesterday', 'earlier'].forEach(b => {
    if (!groups[b].length) return;
    const sec = el('div', 'mgroup');
    sec.appendChild(el('div', 'sec-head', t('chats.' + b)));
    groups[b].forEach(c => sec.appendChild(chatRow(c)));
    frag.appendChild(sec);
  });
  list.appendChild(frag);
  $('#chatsEmpty').hidden = shown.length > 0;
  const empty = $('#chatsEmpty');
  if (!shown.length) {
    const title = empty.querySelector('.empty-title');
    const text = empty.querySelector('.empty-text');
    if (q) { title.textContent = t('chats.none'); text.textContent = ''; }
    else { title.textContent = t('chats.empty.title'); text.textContent = t('chats.empty.text'); }
  }
}

function safeAttSrc(a) {
  const u = String(a.dataUrl || '');
  if (a.kind === 'image' && /^data:image\/(png|jpeg|webp|gif);base64,/.test(u)) return u;
  if (a.kind === 'audio' && /^(data:audio\/[a-z0-9.+-]+;base64,|blob:)/.test(u)) return u;
  return '';
}

function bubble(m, convId) {
  const cls = m.role === 'user' ? 'msg user' : m.error ? 'msg err' : 'msg bot';
  const node = el('div', cls);
  node.dataset.mid = m.id || '';

  if (m.error) {
    node.appendChild(el('strong', null, t(m.errorKind === 'refused' ? 'chat.refusedTitle' : 'chat.failedTitle')));
    node.appendChild(el('div', null, m.text || ''));
  } else {
    node.appendChild(el('div', 'msg-text', m.text || ''));
  }
  (m.atts || []).forEach(a => {
    const wrap = el('span', 'att');
    if (a.kind === 'image') {
      const img = document.createElement('img');
      img.loading = 'lazy';
      img.decoding = 'async';
      const src = safeAttSrc(a);
      if (src) img.src = src;
      img.alt = a.name || 'image';
      wrap.appendChild(img);
    } else if (a.kind === 'audio' && !safeAttSrc(a)) {
      wrap.appendChild(el('span', 'fileline', (a.name || mt('note')) + ' \u00b7 ' + mt('sent') + (a.secs ? ' \u00b7 ' + a.secs + 's' : '')));
    } else if (a.kind === 'audio') {
      const au = document.createElement('audio');
      au.controls = true;
      au.preload = 'none';
      const src = safeAttSrc(a);
      if (src) au.src = src;
      wrap.appendChild(au);
    } else if (a.kind === 'text') {
      wrap.appendChild(el('span', 'fileline', (a.name || 'file') + ' \u00b7 ' + (a.text ? a.text.length : 0) + ' chars'));
    }
    if (wrap.childNodes.length) node.appendChild(wrap);
  });

  if (m.role === 'assistant' && !m.streaming && m.text && !m.error) {
    node.appendChild(replyActions(m));
  }

  if (m.hint === 'relay') {
    const box = el('div', 'hintbox');
    box.appendChild(el('div', 'hint-text', t('chat.relayHint')));
    const b = el('button', 'hint-btn', t('chat.relayBtn'));
    b.addEventListener('click', openRelaySheet);
    box.appendChild(b);
    node.appendChild(box);
  }
  if (m.chip) {
    const chipCls = m.chip === 'offline' ? 'offline' : m.chip === 'failed' ? 'failed' : m.chip === 'stopped' ? 'stopped' : 'sending';
    const chip = el('span', 'msg-chip ' + chipCls, t('chat.chip.' + m.chip));
    node.appendChild(chip);
  }
  if (m.status) node.appendChild(el('div', 'msg-status', m.status));
  if (m.streaming) node.classList.add('caret');
  if (m.retryable && convId) {
    const btn = el('button', 'retry');
    btn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v4h-4"/></svg>';
    btn.appendChild(el('span', null, t('chat.retry')));
    btn.addEventListener('click', ev => { ev.stopPropagation(); retryReply(convId, m.id); });
    node.appendChild(btn);
  }

  if (m.role === 'assistant' && !m.streaming && m.text) {
    node.addEventListener('click', ev => {
      if (ev.target.closest('a') || ev.target.closest('button')) return;
      if (window.getSelection && String(window.getSelection()).length) return;
      navigator.clipboard.writeText(m.text).then(() => toast(t('common.copied')), () => toast(t('common.copyFail')));
    });
  }
  return node;
}

function renderChatTop() {
  const conv = currentConv();
  if (conv) {
    $('#tbTitle').textContent = convTitle(conv);
    const k = keyById(conv.keyId);
    $('#tbSub').textContent = conv.modelName + (k ? ' \u00b7 ' + k.name : '');
  } else {
    $('#tbTitle').textContent = t('tab.chat');
    $('#tbSub').textContent = '';
  }
}

function renderChat() {
  const box = $('#messages');
  const conv = currentConv();
  const atBottom = isAtBottom();
  box.textContent = '';
  $('#chatEmpty').hidden = !!(conv && conv.messages.length);

  if (state.tab === 'chat') renderChatTop();
  const emptyBtn = $('#chatEmptyBtn');
  const title = $('#chatEmptyTitle');
  const text = $('#chatEmptyText');
  const input = $('#input');

  if (!conv) {
    if (!state.keys.length) {
      title.textContent = t('chat.empty.addKey');
      text.textContent = t('chat.empty.addKeyText');
      emptyBtn.textContent = t('chat.empty.addKey');
      emptyBtn.onclick = () => openWizard(null);
    } else {
      title.textContent = t('chat.empty.pick');
      text.textContent = t('chat.empty.pickText');
      emptyBtn.textContent = t('chat.empty.pick');
      emptyBtn.onclick = () => setTab('models');
    }
    emptyBtn.hidden = false;
    input.placeholder = t('chat.ph');
    return;
  }
  emptyBtn.hidden = true;
  const isMedia = conv.kind === 'video' || conv.kind === 'image';
  title.textContent = isMedia ? t('chat.empty.media') : t('chat.empty.say');
  text.textContent = isMedia ? t('chat.empty.mediaText') : t('chat.empty.sayText');
  input.placeholder = isMedia ? t('chat.ph.' + conv.kind) : t('chat.ph');

  const frag = document.createDocumentFragment();
  conv.messages.forEach(m => frag.appendChild(bubble(m, conv.id)));
  box.appendChild(frag);
  if (atBottom) scrollChat();
}

function updateBubble(m) {
  const conv = currentConv();
  const old = document.querySelector('.msg[data-mid="' + m.id + '"]');
  if (!old) { renderChat(); return; }
  const atBottom = isAtBottom();
  const fresh = bubble(m, conv ? conv.id : null);
  old.replaceWith(fresh);
  if (atBottom) scrollChat();
}

function isAtBottom() {
  const sc = $('#chatScroll');
  return sc.scrollHeight - sc.scrollTop - sc.clientHeight < 90;
}

function scrollChat() {
  const sc = $('#chatScroll');
  requestAnimationFrame(() => { sc.scrollTop = sc.scrollHeight; });
}

/* ---------------- navigation ---------------- */

const TABS = ['keys', 'models', 'chats', 'chat'];

function setTab(tab) {
  if (tab !== 'chat') stopSpeaking();
  state.tab = tab;
  TABS.forEach(x => { $('#screen-' + x).hidden = x !== tab; });
  $$('.tab').forEach(b => b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'));
  const conv = currentConv();
  $('#backBtn').hidden = tab !== 'chat' || !conv;
  $('#refreshBtn').hidden = tab !== 'models';
  $('#chatNewBtn').hidden = tab !== 'chat' || !conv;
  if (tab === 'keys') { $('#tbTitle').textContent = 'API'; $('#tbSub').textContent = state.keys.length ? state.keys.length + ' ' + t('tab.keys').toLowerCase() : ''; }
  if (tab === 'models') { $('#tbTitle').textContent = t('tab.models'); $('#tbSub').textContent = ''; renderModels(); }
  if (tab === 'chats') { $('#tbTitle').textContent = t('tab.chats'); $('#tbSub').textContent = ''; renderChats(); }
  if (tab === 'chat') { renderChat(); renderChatTop(); }
  window.scrollTo(0, 0);
  save();
}

/* ---------------- guided key setup ---------------- */

let wiz = { editId: null, step: 'A', provider: 'openai', base: '', relayOn: false, relay: '', name: '', key: '', result: null, savedKeyId: null };

function wizOrder() { return ['A', 'B', 'C', 'D']; }

function stepLabel() {
  const order = wizOrder();
  const at = order.indexOf(wiz.step);
  if (at < 0) return '';
  return t('wiz.step') + ' ' + (at + 1) + '/' + order.length;
}

function openWizard(keyId) {
  const k = keyId ? keyById(keyId) : null;
  wiz = {
    editId: keyId || null,
    step: 'A',
    provider: k ? k.provider : 'openai',
    base: k ? k.base : PROVIDERS[k ? k.provider : 'openai'].base,
    relayOn: !!state.relay,
    relay: state.relay || '',
    name: k ? k.name : '',
    key: k ? k.key : '',
    result: null,
    savedKeyId: null
  };
  $('#wiz').hidden = false;
  document.body.style.overflow = 'hidden';
  renderWizard();
}

function closeWizard() {
  $('#wiz').hidden = true;
  document.body.style.overflow = '';
  wiz.result = null;
  renderKeys();
  renderModels();
}

function renderProvGrid() {
  const grid = $('#provGrid');
  grid.textContent = '';
  Object.keys(PROVIDERS).forEach(id => {
    const p = PROVIDERS[id];
    const b = el('button', 'prov');
    b.setAttribute('aria-pressed', wiz.provider === id ? 'true' : 'false');
    b.appendChild(el('span', 'prov-name', p.short || p.label));
    b.appendChild(el('span', 'prov-host', p.base ? originOf(p.base).replace(/^https?:\/\//, '') : t('wiz.key.namePh')));
    b.addEventListener('click', () => {
      wiz.provider = id;
      wiz.base = p.base || '';
      renderProvGrid();
      updateDest();
    });
    grid.appendChild(b);
  });
}

function updateDest() {
  const box = $('#destBox');
  box.textContent = '';
  let info;
  try { info = validateBase(wiz.base || (PROVIDERS[wiz.provider] && PROVIDERS[wiz.provider].base), wiz.provider); }
  catch (e) {
    box.className = 'dest bad';
    box.textContent = e.message;
    return;
  }
  box.className = 'dest' + (info.warnings.length ? ' warn' : '');
  box.appendChild(el('div', 'dest-label', t('wiz.review.where')));
  const line = el('div', 'dest-host');
  const strong = el('strong', null, info.host);
  strong.dir = 'ltr';
  line.appendChild(strong);
  box.appendChild(line);
  if (wiz.relayOn) {
    let relayHost = wiz.relay;
    try { relayHost = validateRelay(wiz.relay).host; } catch (e) {}
    box.appendChild(el('div', 'dest-warn', t('wiz.review.relayOn') + (relayHost && relayHost !== wiz.relay ? ' (' + relayHost + ')' : '') + '. ' + t('wiz.relay.note')));
  }
  info.warnings.forEach(w => box.appendChild(el('div', 'dest-warn', w)));
}

function syncRelayToggle() {
  const sw = $('#relayToggle');
  sw.setAttribute('aria-checked', wiz.relayOn ? 'true' : 'false');
  $('#relayBlock').hidden = !wiz.relayOn;
}

function renderWizard() {
  ['A', 'B', 'C', 'D', 'E'].forEach(s => { $('#wiz' + s).hidden = s !== wiz.step; });
  $('#wizTitle').textContent = wiz.editId ? t('wiz.edit.title') : t('wiz.add.title');
  $('#wizStep').textContent = stepLabel();
  $('#wizBack').hidden = wiz.step === 'A' || wiz.step === 'E';
  $('#wizFoot').hidden = wiz.step === 'E';
  $('#wizNext').textContent = wiz.step === 'D' ? t('wiz.review.save') : t('common.next');

  if (wiz.step === 'A') renderProvGrid();

  if (wiz.step === 'B') {
    $('#fBase').value = wiz.base;
    const pv = PROVIDERS[wiz.provider];
    $('#providerHint').textContent = pv ? (lang === 'ar' && pv.hintAr ? pv.hintAr : pv.hint) : '';
    $('#fRelay').value = wiz.relay;
    syncRelayToggle();
    updateDest();
  }

  if (wiz.step === 'C') {
    $('#fName').value = wiz.name;
    $('#fKey').value = wiz.key;
    $('#fKey').type = 'password';
    $('#revealBtn').textContent = t('common.show');
    let host = '';
    try { host = validateBase(wiz.base, wiz.provider).host; } catch (e) {}
    $('#keyNote').textContent = t('wiz.key.note') + (host ? ' (' + host + ')' : '');
  }

  if (wiz.step === 'D') renderReview();
  if (wiz.step === 'E') renderResult();
}

function renderReview() {
  const box = $('#reviewBox');
  box.textContent = '';
  let info = null;
  try { info = validateBase(wiz.base, wiz.provider); } catch (e) {}
  const rows = [
    [t('wiz.review.name'), wiz.name || '\u2014', false],
    [t('wiz.review.provider'), (PROVIDERS[wiz.provider] && PROVIDERS[wiz.provider].label) || wiz.provider, false],
    [t('wiz.review.where'), info ? info.host : (wiz.base || '\u2014'), true],
    [t('wiz.review.relay'), wiz.relayOn ? (t('wiz.review.relayOn') + ' (' + (wiz.relay || '') + ')') : t('wiz.review.relayOff'), true]
  ];
  rows.forEach(r => {
    const row = el('div', 'rev-row');
    row.appendChild(el('div', 'rev-k', r[0]));
    row.appendChild(el('div', 'rev-v' + (r[2] ? ' mono' : ''), r[1]));
    box.appendChild(row);
  });
  if (info) info.warnings.forEach(w => box.appendChild(el('div', 'rev-warn', w)));
  if (wiz.relayOn) box.appendChild(el('div', 'rev-warn', t('wiz.relay.note')));
}

function diagnose(r) {
  if (r.status === 401 || r.status === 403) return { key: 'wiz.err.key', fix: 'key' };
  if (r.corsHint) return { key: 'wiz.err.relay', fix: 'relay' };
  const m = String(r.message || '').toLowerCase();
  if (/401|403|unauthor|invalid.*(key|token)|api[ _-]?key|forbidden|authenticat/.test(m)) return { key: 'wiz.err.key', fix: 'key' };
  if (r.network || /could not reach|timed out|network|fetch/.test(m)) return { key: 'wiz.err.net', fix: 'relay' };
  if (/400|404|address|not a full|https|url/.test(m)) return { key: 'wiz.err.address', fix: 'address' };
  return { key: 'wiz.err.other', fix: null };
}

function renderResult() {
  const box = $('#resultBox');
  box.textContent = '';
  const r = wiz.result;

  if (!r) {
    const icon = el('div', 'result-icon load');
    icon.innerHTML = '<span class="spin"></span>';
    box.appendChild(icon);
    box.appendChild(el('h2', null, t('wiz.connecting')));
    box.appendChild(el('p', null, (wiz.base ? originOf(wiz.base).replace(/^https?:\/\//, '') : '')));
    return;
  }

  if (r.ok) {
    const icon = el('div', 'result-icon ok');
    icon.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 13l4 4L19 7"/></svg>';
    box.appendChild(icon);
    box.appendChild(el('h2', null, r.count === 1 ? t('wiz.connectedOne') : r.count === 0 ? t('wiz.connectedNone') : tf('wiz.connected', r.count)));
    box.appendChild(el('p', null, wiz.name || ''));
    const actions = el('div', 'result-actions');
    const go = el('button', 'btn primary', t('wiz.seeModels'));
    go.addEventListener('click', () => { closeWizard(); setTab('models'); });
    const done = el('button', 'btn ghost', t('common.close'));
    done.style.flex = '1';
    done.addEventListener('click', closeWizard);
    actions.append(go, done);
    box.appendChild(actions);
    return;
  }

  const d = diagnose(r);
  const icon = el('div', 'result-icon bad');
  icon.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 8v6M12 17.5v.5"/><circle cx="12" cy="12" r="9"/></svg>';
  box.appendChild(icon);
  box.appendChild(el('h2', null, t('keys.status.error')));
  box.appendChild(el('p', null, t(d.key)));
  const err = el('div', 'err-text', r.message || '');
  box.appendChild(err);

  const actions = el('div', 'result-actions');
  const again = el('button', 'btn primary', t('wiz.retry'));
  again.addEventListener('click', () => connectKey());
  actions.appendChild(again);
  if (d.fix === 'relay') {
    const fix = el('button', 'btn ghost', t('wiz.fixRelay'));
    fix.style.flex = '1';
    fix.addEventListener('click', () => { wiz.relayOn = true; wiz.step = 'B'; renderWizard(); });
    actions.appendChild(fix);
  } else if (d.fix === 'key') {
    const fix = el('button', 'btn ghost', t('wiz.fixKey'));
    fix.style.flex = '1';
    fix.addEventListener('click', () => { wiz.step = 'C'; renderWizard(); });
    actions.appendChild(fix);
  } else if (d.fix === 'address') {
    const fix = el('button', 'btn ghost', t('wiz.fixAddress'));
    fix.style.flex = '1';
    fix.addEventListener('click', () => { wiz.step = 'B'; renderWizard(); });
    actions.appendChild(fix);
  }
  const close = el('button', 'btn ghost', t('common.close'));
  close.style.flex = '1';
  close.addEventListener('click', closeWizard);
  actions.appendChild(close);
  box.appendChild(actions);
}

function wizStepNext() {
  if (wiz.step === 'A') {
    wiz.step = 'B';
    renderWizard();
    setTimeout(() => { const f = $('#fBase'); if (f) f.focus(); }, 60);
    return;
  }
  if (wiz.step === 'B') {
    try { validateBase(wiz.base, wiz.provider); } catch (e) { toast(e.message, 5000); return; }
    if (wiz.relayOn) {
      try { validateRelay(wiz.relay); } catch (e) { toast(e.message, 5000); return; }
    }
    wiz.step = 'C';
    renderWizard();
    setTimeout(() => { const f = wiz.name ? $('#fKey') : $('#fName'); if (f) f.focus(); }, 60);
    return;
  }
  if (wiz.step === 'C') {
    if (!wiz.name.trim()) { toast(t('wiz.nameRequired')); return; }
    if (!wiz.key.trim()) { toast(t('wiz.keyRequired')); return; }
    wiz.step = 'D';
    renderWizard();
    return;
  }
  if (wiz.step === 'D') { connectKey(); }
}

function wizStepBack() {
  const order = wizOrder();
  const at = order.indexOf(wiz.step);
  if (at <= 0) return;
  wiz.step = order[at - 1];
  renderWizard();
}

async function connectKey() {
  let info;
  try { info = validateBase(wiz.base, wiz.provider); } catch (e) { toast(e.message, 5000); wiz.step = 'B'; renderWizard(); return; }
  if (wiz.relayOn) {
    try { state.relay = validateRelay(wiz.relay).url; } catch (e) { toast(e.message, 5000); wiz.step = 'B'; renderWizard(); return; }
  }

  let k;
  if (wiz.editId) {
    k = keyById(wiz.editId);
    if (!k) { closeWizard(); return; }
    const originChanged = originOf(k.base) !== info.origin;
    Object.assign(k, { name: wiz.name.trim(), provider: wiz.provider, base: info.url, key: wiz.key.trim(), status: '' });
    if (originChanged) toast(t('chat.originChanged'), 4600);
  } else {
    k = { id: uid(), name: wiz.name.trim(), provider: wiz.provider, base: info.url, key: wiz.key.trim(), ts: Date.now(), status: '' };
    state.keys.push(k);
  }
  wiz.savedKeyId = k.id;
  await saveNow();
  renderKeys();
  wiz.step = 'E';
  wiz.result = null;
  renderWizard();
  const res = await loadModels(k, true);
  wiz.result = res;
  if ($('#wiz').hidden) return;
  renderWizard();
}

/* ---------------- relay sheet ---------------- */

function openRelaySheet() {
  $('#fRelay2').value = state.relay || '';
  updateRelayDest();
  $('#relayBackdrop').hidden = false;
  $('#relaySheet').hidden = false;
  setTimeout(() => $('#fRelay2').focus(), 60);
}

function closeRelaySheet() {
  $('#relayBackdrop').hidden = true;
  $('#relaySheet').hidden = true;
}

function updateRelayDest() {
  const box = $('#relayDest');
  box.textContent = '';
  const raw = $('#fRelay2').value.trim();
  if (!raw) { box.className = 'dest'; return; }
  try {
    const r = validateRelay(raw);
    box.className = 'dest';
    box.appendChild(el('div', 'dest-label', t('wiz.relay.label')));
    const line = el('div', 'dest-host');
    const strong = el('strong', null, r.host);
    strong.dir = 'ltr';
    line.appendChild(strong);
    box.appendChild(line);
    box.appendChild(el('div', 'dest-warn', t('wiz.relay.note')));
  } catch (e) {
    box.className = 'dest bad';
    box.textContent = e.message;
  }
}

async function saveRelay(off) {
  if (off) {
    state.relay = '';
    await saveNow();
    closeRelaySheet();
    renderKeys();
    renderHeroText();
    toast(t('relay.offMsg'));
    return;
  }
  const raw = $('#fRelay2').value.trim();
  if (!raw) { toast(t('relay.paste')); return; }
  let r;
  try { r = validateRelay(raw); } catch (e) { toast(e.message, 5000); return; }
  state.relay = r.url;
  await saveNow();
  closeRelaySheet();
  renderKeys();
  renderHeroText();
  toast(t('relay.on') + r.host);
}

/* ---------------- keys: delete, manual model ---------------- */

async function deleteKey(id) {
  const k = keyById(id);
  if (!k) return;
  if (!confirm(t('keys.deleteAsk'))) return;
  state.keys = state.keys.filter(x => x.id !== id);
  delete state.models[id];
  Object.keys(state.chats).forEach(cid => { if (state.chats[cid].keyId === id) delete state.chats[cid]; });
  if (state.active && !state.chats[state.active.convId]) state.active = null;
  if (state.mediaJob && state.mediaJob.keyId === id) state.mediaJob = null;
  state.favs = state.favs.filter(ref => ref.indexOf(id + '::') !== 0);
  await saveNow();
  renderKeys();
  renderModels();
  renderChats();
  renderChat();
  toast(t('keys.deleted'));
}

function addManualModel(keyId) {
  const id = prompt(t('models.manualPrompt'));
  if (!id || !id.trim()) return;
  let name = id.trim(), kind = '';
  const m = name.match(/^(.*):(chat|image|video|audio)$/i);
  if (m) { name = m[1]; kind = m[2].toLowerCase(); }
  if (name.length > 200) { toast(t('models.manualLong')); return; }
  const entry = state.models[keyId] || (state.models[keyId] = { ts: Date.now(), list: [] });
  if (entry.list.some(x => x.id === name)) { toast(t('models.manualExists')); return; }
  entry.list.push({ id: name, name, kind: safeKind(kind || guessKind(name)) });
  const k = keyById(keyId);
  if (k) { k.status = 'live'; k.count = entry.list.length; }
  save();
  renderKeys();
  renderModels();
}

/* ---------------- conversations: open, new, rename ---------------- */

function newConv(keyId, model) {
  const key = keyById(keyId);
  if (!key) return null;
  const conv = {
    id: uid(), keyId, modelId: model.id, modelName: model.name, kind: safeKind(model.kind),
    origin: originOf(key.base), provider: key.provider, title: '', messages: [], draft: '',
    created: Date.now(), ts: Date.now()
  };
  state.chats[conv.id] = conv;
  return conv;
}

function startChat(keyId, model) {
  const key = keyById(keyId);
  if (!key) return;
  const reuse = sortedConvs().find(c => c.keyId === keyId && c.modelId === model.id && !c.messages.length);
  const conv = reuse || newConv(keyId, model);
  if (conv) openConv(conv.id);
}

function openConv(id) {
  const conv = convById(id);
  if (!conv) return;
  stopSpeaking();
  state.active = { convId: id };
  save();
  setTab('chat');
  const input = $('#input');
  input.value = conv.draft || '';
  autoGrow(input);
  pendingAtts = [];
  renderAttachStrip();
  renderChat();
  renderChatTop();
  $('#backBtn').hidden = false;
  $('#chatNewBtn').hidden = false;
}

function newChatFromCurrent() {
  const conv = currentConv();
  if (!conv) { setTab('models'); return; }
  startChat(conv.keyId, { id: conv.modelId, name: conv.modelName, kind: conv.kind });
}

function renameConv(id) {
  const conv = convById(id);
  if (!conv) return;
  const next = prompt(t('chats.renamePrompt'), convTitle(conv));
  if (next == null) return;
  conv.title = clipTitle(next) || '';
  save();
  renderChats();
  renderChatTop();
  if (next.trim()) toast(t('chats.renamed'));
}

/* ---------------- send ---------------- */

function implFor(key, conv) {
  const kind = conv.kind || 'chat';
  if ((kind === 'video' || kind === 'image') && ['wavespeed', 'runware', 'gemini', 'byteplus'].includes(key.provider)) return chatTask;
  return PROVIDERS[key.provider].chat;
}

async function send() {
  const conv = currentConv();
  if (!conv) { toast(t('chat.pickModel')); return; }
  if (controller) return;
  const input = $('#input');
  const text = input.value.trim();
  if (!text && !pendingAtts.length) return;

  const key = keyById(conv.keyId);
  if (!key) { toast(t('chat.keyGone')); return; }
  if (originOf(key.base) !== conv.origin) { toast(t('chat.originChanged'), 6000); return; }

  stopSpeaking();
  const userMsg = { id: uid(), role: 'user', text, atts: pendingAtts.slice(), ts: Date.now() };
  conv.messages.push(userMsg);
  const history = conv.messages.map(m => ({ role: m.role, text: m.text, atts: m.atts }));
  const reply = { id: uid(), role: 'assistant', text: '', status: '', ts: Date.now(), streaming: true, chip: 'sending' };
  conv.messages.push(reply);
  pendingAtts = [];
  conv.draft = '';
  conv.ts = Date.now();
  input.value = '';
  autoGrow(input);
  renderAttachStrip();
  renderChat();
  await save();

  if (navigator.onLine === false) {
    reply.streaming = false;
    reply.chip = 'offline';
    reply.error = true;
    reply.retryable = true;
    reply.text = t('chat.offlineNow');
    conv.draft = text;
    input.value = text;
    autoGrow(input);
    await saveNow();
    renderChat();
    return;
  }

  controller = new AbortController();
  const signal = controller.signal;
  $('#sendBtn').hidden = true;
  $('#stopBtn').hidden = false;

  let firstByte = false;
  let dirty = false;
  const flush = () => {
    if (!dirty) return;
    dirty = false;
    updateBubble(reply);
  };
  const persistTimer = setInterval(() => { if (dirty) { dirty = false; save(); updateBubble(reply); } }, 700);

  const onDelta = d => {
    if (!firstByte) { firstByte = true; reply.status = ''; reply.chip = null; }
    reply.text += d;
    dirty = true;
    const node = document.querySelector('.msg[data-mid="' + reply.id + '"]');
    if (node) {
      const tEl = node.querySelector('.msg-text');
      if (tEl) tEl.textContent = reply.text; else updateBubble(reply);
      if (isAtBottom()) scrollChat();
    } else updateBubble(reply);
  };
  const onStatus = s => { reply.status = s; updateBubble(reply); };

  try {
    const impl = implFor(key, conv);
    await impl(key, conv.modelId, history, onDelta, signal, onStatus, conv.kind);
    reply.streaming = false;
    reply.status = '';
    reply.chip = null;
    if (!reply.text) {
      reply.error = true;
      reply.retryable = true;
      reply.chip = 'failed';
      reply.text = t('chat.noText');
    }
  } catch (e) {
    reply.streaming = false;
    reply.status = '';
    if (e.name === 'AbortError') {
      reply.chip = 'stopped';
      if (!reply.text) reply.text = t('chat.stopped');
    } else {
      const offline = !!(e.network || e.name === 'TypeError' || navigator.onLine === false);
      reply.error = true;
      reply.errorKind = e.refused ? 'refused' : 'failed';
      reply.chip = offline ? 'offline' : 'failed';
      reply.retryable = true;
      reply.text = (e.message || String(e)) + '\n\n' + t('chat.nothingResent');
      if (e.corsHint) reply.hint = 'relay';
      if (!firstByte) {
        conv.draft = text;
        input.value = text;
        autoGrow(input);
      }
    }
  }
  clearInterval(persistTimer);
  flush();
  if (!reply.error) dropAudioPayloads(conv);
  controller = null;
  $('#sendBtn').hidden = false;
  $('#stopBtn').hidden = true;
  conv.ts = Date.now();
  await saveNow();
  renderChat();
  renderChats();
}

function stop() { if (controller) controller.abort(); }

async function retryReply(convId, replyId) {
  const conv = state.chats[convId];
  if (!conv || controller) return;
  const idx = conv.messages.findIndex(m => m.id === replyId);
  if (idx < 1) return;
  const userMsg = conv.messages[idx - 1];
  if (!userMsg || userMsg.role !== 'user') return;
  const text = userMsg.text;
  const atts = (userMsg.atts || []).slice();
  conv.messages.splice(idx - 1, 2);
  conv.draft = text;
  pendingAtts = atts;
  renderAttachStrip();
  const input = $('#input');
  input.value = text;
  autoGrow(input);
  if (!state.active || state.active.convId !== convId) openConv(convId);
  else renderChat();
  await send();
}

/* ---------------- voice notes ---------------- */

/* Only a Gemini key can take audio: it is the one request builder that
   forwards a clip. Everything else would drop it silently, so the mic stays
   honest and says so instead of recording something that goes nowhere. */
const MAX_REC_MS = 30000;
const MAX_WAV_BYTES = 4 * 1024 * 1024;

const MIC_TEXT = {
  ar: {
    noAudio: 'هاد الموديل ما كياخدش الصوت. ختار موديل من Gemini باش تصيفط رسالة صوتية.',
    blocked: 'الميكرو مسدود. سمح للمتصفح بالميكرو وعاود.',
    failed: 'ما قدرناش نسجلو الصوت. عاود جرب.',
    tooBig: 'التسجيل طويل بزاف. خليه أقصر من 30 ثانية.',
    note: 'رسالة صوتية',
    sent: 'تصيفطت',
    recording: 'كنسجل...'
  },
  en: {
    noAudio: 'This model does not take voice. Pick a Gemini model to send a voice note.',
    blocked: 'The microphone is blocked. Allow it in the browser and try again.',
    failed: 'Could not record the audio. Try again.',
    tooBig: 'That recording is too long. Keep it under 30 seconds.',
    note: 'voice note',
    sent: 'sent',
    recording: 'recording...'
  }
};

function mt(k) {
  const tb = MIC_TEXT[lang] || MIC_TEXT.ar;
  return tb[k] || MIC_TEXT.en[k] || k;
}

function writeWav(view, offset, text) {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
}

/* Gemini accepts wav; phones record webm or mp4. Decode, downmix to mono,
   resample to 16 kHz and hand back a small wav so the clip stays light. */
async function toWav(blob) {
  const bytes = await blob.arrayBuffer();
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  let decoded;
  try {
    decoded = await new Promise((res, rej) => ctx.decodeAudioData(bytes.slice(0), res, rej));
  } finally {
    try { ctx.close(); } catch (e) {}
  }
  const rate = 16000;
  const frames = Math.max(1, Math.ceil(decoded.duration * rate));
  const off = new OfflineAudioContext(1, frames, rate);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  const pcm = rendered.getChannelData(0);
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const view = new DataView(buf);
  writeWav(view, 0, 'RIFF');
  view.setUint32(4, 36 + pcm.length * 2, true);
  writeWav(view, 8, 'WAVE');
  writeWav(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeWav(view, 36, 'data');
  view.setUint32(40, pcm.length * 2, true);
  let o = 44;
  for (let i = 0; i < pcm.length; i++, o += 2) {
    const v = Math.max(-1, Math.min(1, pcm[i]));
    view.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return { blob: new Blob([view], { type: 'audio/wav' }), secs: Math.round(decoded.duration * 10) / 10 };
}

async function startRec() {
  if (!navigator.mediaDevices || !window.MediaRecorder) { toast(mt('failed')); return; }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    toast(mt('blocked'), 4200);
    return;
  }
  recChunks = [];
  const mime = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm'
    : MediaRecorder.isTypeSupported('audio/mp4') ? 'audio/mp4' : '';
  let rec;
  try {
    rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  } catch (e) {
    stream.getTracks().forEach(t => t.stop());
    toast(mt('failed'));
    return;
  }
  recorder = rec;
  rec.ondataavailable = e => { if (e.data.size) recChunks.push(e.data); };
  rec.onstop = async () => {
    stream.getTracks().forEach(t => t.stop());
    const type = rec.mimeType || mime || 'audio/webm';
    const blob = new Blob(recChunks, { type });
    recChunks = [];
    if (recorder === rec) recorder = null;
    clearInterval(recTimer);
    $('#recStrip').hidden = true;
    $('#micBtn').classList.remove('rec');
    if (!blob.size) { toast(mt('failed')); return; }
    try {
      const wav = await toWav(blob);
      if (wav.blob.size > MAX_WAV_BYTES) { toast(mt('tooBig'), 4600); return; }
      const dataUrl = await blobToDataUrl(wav.blob);
      pendingAtts.push({ kind: 'audio', name: mt('note'), mime: 'audio/wav', dataUrl, b64: dataUrl.split(',')[1], secs: wav.secs });
      renderAttachStrip();
      const conv = currentConv();
      if (conv) { conv.draft = $('#input').value; save(); }
    } catch (e) {
      toast(mt('failed'), 4200);
    }
  };
  rec.start();
  recStart = Date.now();
  $('#recStrip').hidden = false;
  $('#micBtn').classList.add('rec');
  recTimer = setInterval(() => {
    const s = Math.floor((Date.now() - recStart) / 1000);
    $('#recTime').textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    if (s * 1000 >= MAX_REC_MS) stopRec();
  }, 500);
}

function stopRec() {
  const rec = recorder;
  if (!rec) return;
  clearInterval(recTimer);
  $('#recStrip').hidden = true;
  $('#micBtn').classList.remove('rec');
  if (rec.state !== 'inactive') rec.stop();
}

function cancelRec() {
  const rec = recorder;
  recorder = null;
  recChunks = [];
  clearInterval(recTimer);
  if (rec) {
    rec.onstop = null;
    rec.ondataavailable = null;
    try { if (rec.state !== 'inactive') rec.stop(); } catch (e) {}
    try { if (rec.stream) rec.stream.getTracks().forEach(t => t.stop()); } catch (e) {}
  }
  $('#recStrip').hidden = true;
  $('#micBtn').classList.remove('rec');
}

/* After a clip has gone to the provider, keep the line but drop the bytes,
   so his encrypted store does not fill up with audio. */
function dropAudioPayloads(conv) {
  if (!conv) return false;
  let changed = false;
  (conv.messages || []).forEach(m => (m.atts || []).forEach(a => {
    if (a.kind === 'audio' && (a.dataUrl || a.b64)) {
      delete a.dataUrl;
      delete a.b64;
      a.sent = true;
      changed = true;
    }
  }));
  return changed;
}

/* ---------------- read aloud and copy ---------------- */

const VOICE_TEXT = {
  ar: {
    speak: 'اقرا الجواب بصوت عالي',
    stop: 'وقف القراية',
    noVoice: 'ما كاينش صوت لهاد اللغة فهاد الجهاز.',
    copied: 'تنسخ الجواب كامل',
    copyFail: 'ما قدرناش ننسخو.',
    copy: 'نسخ الجواب'
  },
  en: {
    speak: 'Read this aloud',
    stop: 'Stop reading',
    noVoice: 'This device has no voice for that language.',
    copied: 'Copied the whole answer',
    copyFail: 'Could not copy.',
    copy: 'Copy the answer'
  }
};

function vt(k) {
  const tb = VOICE_TEXT[lang] || VOICE_TEXT.ar;
  return tb[k] || VOICE_TEXT.en[k] || k;
}

let speaking = { id: null, utter: null };

function voiceLangOf(text) {
  const body = String(text || '');
  if ((body.match(/[\u0600-\u06FF]/g) || []).length > 2) return 'ar';
  if ((body.match(/[\u0400-\u04FF]/g) || []).length > 2) return 'ru';
  return 'en';
}

function voicesFor(l) {
  try {
    if (!window.speechSynthesis) return [];
    return (speechSynthesis.getVoices() || []).filter(v => String(v.lang || '').toLowerCase().indexOf(l) === 0);
  } catch (e) { return []; }
}

function stopSpeaking() {
  try { if (window.speechSynthesis) speechSynthesis.cancel(); } catch (e) {}
  if (speaking.id) {
    const id = speaking.id;
    speaking = { id: null, utter: null };
    refreshSpeakButton(id);
  }
}

function refreshSpeakButton(id) {
  const node = document.querySelector('.msg[data-mid="' + id + '"] .msg-act.speak');
  if (!node) return;
  const on = speaking.id === id;
  node.setAttribute('aria-pressed', on ? 'true' : 'false');
  node.setAttribute('aria-label', on ? vt('stop') : vt('speak'));
  node.title = on ? vt('stop') : vt('speak');
  node.classList.toggle('on', on);
}

function speakMessage(m) {
  if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') { toast(vt('noVoice'), 4200); return; }
  if (speaking.id === m.id) { stopSpeaking(); return; }
  stopSpeaking();
  const l = voiceLangOf(m.text);
  const voices = voicesFor(l);
  if (!voices.length) { toast(vt('noVoice'), 4600); return; }
  const u = new SpeechSynthesisUtterance(String(m.text || '').slice(0, 30000));
  u.voice = voices[0];
  u.lang = voices[0].lang || l;
  u.onend = () => { if (speaking.utter === u) { speaking = { id: null, utter: null }; refreshSpeakButton(m.id); } };
  u.onerror = () => { if (speaking.utter === u) { speaking = { id: null, utter: null }; refreshSpeakButton(m.id); } };
  speaking = { id: m.id, utter: u };
  try { speechSynthesis.speak(u); } catch (e) { speaking = { id: null, utter: null }; toast(vt('noVoice'), 4200); return; }
  refreshSpeakButton(m.id);
}

async function copyMessage(m) {
  const text = String(m.text || '');
  if (!text) return;
  let done = false;
  try {
    await navigator.clipboard.writeText(text);
    done = true;
  } catch (e) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-1000px;left:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      done = document.execCommand('copy');
      ta.remove();
    } catch (e2) { done = false; }
  }
  toast(done ? vt('copied') : vt('copyFail'), 2200);
}

function replyActions(m) {
  const row = el('div', 'msg-actions');
  const speak = el('button', 'msg-act speak');
  speak.type = 'button';
  speak.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 9v6h3l4 4V5L7 9H4z"/><path d="M16 8.5a4.5 4.5 0 0 1 0 7"/><path d="M18.5 6a8 8 0 0 1 0 12"/></svg>';
  speak.setAttribute('aria-pressed', speaking.id === m.id ? 'true' : 'false');
  speak.setAttribute('aria-label', speaking.id === m.id ? vt('stop') : vt('speak'));
  speak.title = speak.getAttribute('aria-label');
  if (speaking.id === m.id) speak.classList.add('on');
  speak.addEventListener('click', ev => { ev.stopPropagation(); speakMessage(m); });

  const copy = el('button', 'msg-act copy');
  copy.type = 'button';
  copy.innerHTML = '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M15 5.5A2.5 2.5 0 0 0 12.5 3H6.5A2.5 2.5 0 0 0 4 5.5v6A2.5 2.5 0 0 0 6.5 14"/></svg>';
  copy.setAttribute('aria-label', vt('copy'));
  copy.title = vt('copy');
  copy.addEventListener('click', ev => { ev.stopPropagation(); copyMessage(m); });

  row.append(speak, copy);
  return row;
}

/* ---------------- attachments ---------------- */

function renderAttachStrip() {
  const strip = $('#attachStrip');
  strip.textContent = '';
  strip.hidden = pendingAtts.length === 0;
  pendingAtts.forEach((a, i) => {
    const chip = el('span', 'chip');
    if (a.kind === 'image' && safeAttSrc(a)) {
      const img = document.createElement('img');
      img.src = safeAttSrc(a);
      img.alt = '';
      chip.appendChild(img);
    }
    chip.appendChild(el('span', null, a.name || a.kind));
    const x = el('button', null, '\u00d7');
    x.setAttribute('aria-label', 'Remove');
    x.addEventListener('click', () => { pendingAtts.splice(i, 1); renderAttachStrip(); });
    chip.appendChild(x);
    strip.appendChild(chip);
  });
}

function downscale(file) {
  return new Promise(resolve => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, 900 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      const dataUrl = c.toDataURL('image/jpeg', 0.72);
      resolve({ dataUrl, b64: dataUrl.split(',')[1], mime: 'image/jpeg' });
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
}

async function handleFile(file) {
  if (!file) return;
  if (file.size > 8 * 1024 * 1024) { toast('That file is over 8 MB'); return; }
  if (file.type.startsWith('image/')) {
    const small = await downscale(file);
    if (!small) { toast('Could not read that image'); return; }
    pendingAtts.push({ kind: 'image', name: file.name.slice(0, 80), mime: small.mime, dataUrl: small.dataUrl, b64: small.b64 });
    renderAttachStrip();
    return;
  }
  const text = await file.text();
  pendingAtts.push({ kind: 'text', name: file.name.slice(0, 80), text: text.slice(0, 20000) });
  renderAttachStrip();
  if (text.length > 20000) toast('File trimmed to 20,000 characters');
}

function blobToDataUrl(blob) {
  return new Promise(res => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.readAsDataURL(blob);
  });
}

function autoGrow(elm) {
  elm.style.height = 'auto';
  elm.style.height = Math.min(elm.scrollHeight, 132) + 'px';
}

/* ---------------- lock ---------------- */

function renderHeroText() {
  const node = $('#heroText');
  if (!node) return;
  let text = t('keys.hero.text');
  if (state.relay) {
    let host = state.relay;
    try { host = validateRelay(state.relay).host; } catch (e) {}
    text += ' ' + t('wiz.review.relayOn') + ' (' + host + '). ' + t('wiz.relay.note');
  }
  node.textContent = text;
}

function updateMatch() {
  const m = $('#lockMatch');
  if (lockMode !== 'create') { m.hidden = true; return; }
  const p = $('#lockPass').value;
  const c = $('#lockConfirm').value;
  m.hidden = false;
  if (p.length < 8) { m.className = 'lock-match'; m.textContent = t('lock.match.short'); return; }
  if (!c) { m.className = 'lock-match'; m.textContent = ''; return; }
  if (p === c) { m.className = 'lock-match ok'; m.textContent = t('lock.match.ok'); }
  else { m.className = 'lock-match no'; m.textContent = t('lock.match.no'); }
}

function refreshLockText() {
  const mode = lockMode;
  $('#lockTitle').textContent = t(mode === 'create' ? 'lock.title.create' : mode === 'unlock' ? 'lock.title.unlock' : 'lock.title.welcome');
  $('#lockIntro').hidden = mode !== 'welcome';
  $('#lockText').textContent = t(mode === 'create' ? 'lock.text.create' : mode === 'unlock' ? 'lock.text.unlock' : 'lock.text.welcome');
  $('#lockBtn').textContent = t(mode === 'create' ? 'lock.btn.create' : mode === 'unlock' ? 'lock.btn.unlock' : 'lock.btn.continue');
  $('#lockNote').textContent = t('lock.note');
  $('#lockNote').hidden = mode === 'welcome';
  $$('#lockLang button').forEach(b => b.setAttribute('aria-pressed', b.dataset.lang === lang ? 'true' : 'false'));
  if (mode === 'create') updateMatch();
}

function showLock(mode, message) {
  lockMode = mode;
  lockMessage = message || '';
  locked = true;
  $('#lockScreen').hidden = false;
  $('#appShell').hidden = true;
  $('#wiz').hidden = true;
  document.body.style.overflow = '';
  $('#lockPass').value = '';
  $('#lockConfirm').value = '';
  $('#lockError').textContent = message || '';
  $('#lockFields').hidden = mode === 'welcome';
  $('#lockConfirm').hidden = mode !== 'create';
  refreshLockText();
  if (mode !== 'welcome') setTimeout(() => $('#lockPass').focus(), 80);
}

function hideLock() {
  locked = false;
  $('#lockScreen').hidden = true;
  $('#appShell').hidden = false;
  bumpIdle();
}

async function doLockAction() {
  if (lockMode === 'welcome') { showLock('create'); return; }
  const pass = $('#lockPass').value;
  const confirmText = $('#lockConfirm').value;
  $('#lockError').textContent = '';
  if (pass.length < 8) { $('#lockError').textContent = t('lock.err.short'); return; }
  if (lockMode === 'create') {
    if (pass !== confirmText) { $('#lockError').textContent = t('lock.err.mismatch'); return; }
    try {
      const made = await newVaultKeys(pass);
      vault = made.vault; dataKey = made.key; dataKeyRaw = made.raw; activePass = pass;
      const legacy = readLegacy();
      state = legacy || { v: SCHEMA, keys: [], models: {}, chats: {}, active: null, tab: 'keys', relay: '', lang: '', favs: [] };
      validateState(state);
      locked = false;                       // the first write must not be refused by the lock
      const wrote = await saveNow();
      let stored = null;
      try { stored = await idbGet(DB_KEY); } catch (e) {}
      if (!wrote || !stored) {
        locked = true; dataKey = null;
        try { if (dataKeyRaw) new Uint8Array(dataKeyRaw).fill(0); } catch (e) {}
        dataKeyRaw = null;
        activePass = null;
        $('#lockError').textContent = t('lock.err.storage');
        return;
      }
      if (legacy) { try { localStorage.removeItem(LS_LEGACY); } catch (e) {} }
      hideLock();
      start();
      if (legacy) toast(t('lock.legacyDone'));
    } catch (e) {
      $('#lockError').textContent = 'Could not create the store: ' + (e.message || e);
    }
    return;
  }
  try {
    const rec = await idbGet(DB_KEY);
    if (!rec) { showLock('create'); return; }
    let opened;
    try {
      opened = await decryptState(rec, pass);
    } catch (e) {
      $('#lockError').textContent = t('lock.err.wrong');
      return;
    }
    dataKey = opened.key; dataKeyRaw = opened.raw; vault = opened.vault; activePass = pass;
    try {
      state = validateState(opened.data);
    } catch (e) {
      await quarantine(rec);
      state = { v: SCHEMA, keys: [], models: {}, chats: {}, active: null, tab: 'keys', relay: '', lang: '', favs: [] };
      toast('The stored data could not be read. It was kept aside and the app started empty.', 6000);
    }
    hideLock();
    start();
  } catch (e) {
    $('#lockError').textContent = 'Could not open the store: ' + (e.message || e);
  }
}

function readLegacy() {
  try {
    const raw = localStorage.getItem(LS_LEGACY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!obj || !Array.isArray(obj.keys) || !obj.keys.length) return null;
    return obj;
  } catch (e) { return null; }
}

async function quarantine(rec) {
  try { await idbSet(DB_KEY + '-quarantine-' + Date.now(), rec); } catch (e) {}
}

async function changePassphrase() {
  const next = prompt(t('lock.changeAsk'));
  if (!next) return;
  if (next.length < 8) { toast(t('lock.err.short')); return; }
  if (next !== prompt(t('lock.changeAgain'))) { toast(t('lock.err.mismatch')); return; }
  try {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const kek = await deriveKek(next, salt, KDF_ITER);
    const kekIv = crypto.getRandomValues(new Uint8Array(12));
    const wrappedKey = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: kekIv }, kek, dataKeyRaw);
    vault = { salt, iterations: KDF_ITER, kekIv, wrappedKey };
    activePass = next;
    await saveNow();
    toast(t('lock.changed'));
  } catch (e) { toast(t('lock.saveFail') + (e.message || e)); }
}

function lockNow() {
  stopSpeaking();
  locked = true;
  dataKey = null;
  try { if (dataKeyRaw) new Uint8Array(dataKeyRaw).fill(0); } catch (e) {}
  dataKeyRaw = null;
  activePass = null;
  controller = null;
  state = { v: SCHEMA, keys: [], models: {}, chats: {}, active: null, tab: 'keys', relay: '', lang: '', favs: [] };
  if (recorder) cancelRec();
  $('#wiz').hidden = true;
  document.body.style.overflow = '';
  $('#messages').textContent = '';
  $('#modelGroups').textContent = '';
  $('#keyList').textContent = '';
  $('#chatList').textContent = '';
  showLock('unlock');
}

function bumpIdle() {
  clearTimeout(idleTimer);
  if (locked) return;
  idleTimer = setTimeout(() => { lockNow(); }, IDLE_LOCK_MS);
}

function wireLockTimers() {
  ['pointerdown', 'keydown', 'focus'].forEach(ev => window.addEventListener(ev, bumpIdle, { passive: true }));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') hiddenAt = Date.now();
    else if (hiddenAt && Date.now() - hiddenAt > HIDDEN_LOCK_MS) lockNow();
  });
}

/* ---------------- storage helpers ---------------- */

function storageReport() {
  const ids = Object.keys(state.chats);
  let bytes = 0;
  try { bytes = new Blob([JSON.stringify(state)]).size; } catch (e) {}
  return { chats: ids.length, keys: state.keys.length, bytes };
}

function pruneOldestChats(howMany) {
  const ids = Object.keys(state.chats)
    .filter(id => !state.active || id !== state.active.convId)
    .sort((a, b) => (state.chats[a].ts || 0) - (state.chats[b].ts || 0));
  const remove = ids.slice(0, howMany);
  remove.forEach(id => delete state.chats[id]);
  return remove.length;
}

async function manageStorage() {
  const r = storageReport();
  const msg = t('storage.report').replace('%k', r.keys).replace('%c', r.chats).replace('%s', Math.round(r.bytes / 1024));
  const answer = prompt(msg);
  if (!answer) return;
  const n = parseInt(answer, 10);
  if (!n || n < 1) { toast(t('storage.bad')); return; }
  const removed = pruneOldestChats(n);
  await saveNow();
  renderChat();
  renderChats();
  toast(tf('storage.deleted', removed));
}

/* ---------------- wiring and boot ---------------- */

function wire() {
  $$('.tab').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
  $('#addKeyBtn').addEventListener('click', () => openWizard(null));
  $('#modelsEmptyBtn').addEventListener('click', () => openWizard(null));
  $('#newChatBtn').addEventListener('click', () => setTab('models'));
  $('#chatNewBtn').addEventListener('click', newChatFromCurrent);
  $('#backBtn').addEventListener('click', () => setTab('chats'));
  $('#langBtn').addEventListener('click', () => setLang(lang === 'ar' ? 'en' : 'ar', true));
  $$('#lockLang button').forEach(b => b.addEventListener('click', () => setLang(b.dataset.lang, true)));

  $('#refreshBtn').addEventListener('click', async () => {
    if (!state.keys.length) { toast(t('models.addFirst')); return; }
    toast(t('models.refreshing') + ' (' + state.keys.length + ')');
    for (const k of state.keys) await loadModels(k, true);
    toast(t('models.refreshed'));
  });

  $('#modelSearch').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => scheduleRender(renderModels), 160);
  });
  $$('#modelFilters .fchip').forEach(b => b.addEventListener('click', () => {
    filterKind = b.dataset.kind;
    $$('#modelFilters .fchip').forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
    renderModels();
  }));

  $('#chatSearch').addEventListener('input', () => {
    clearTimeout(chatSearchTimer);
    chatSearchTimer = setTimeout(() => scheduleRender(renderChats), 160);
  });

  $('#sendBtn').addEventListener('click', send);
  $('#stopBtn').addEventListener('click', stop);
  $('#chatEmptyBtn').addEventListener('click', () => { if (!state.keys.length) openWizard(null); else setTab('models'); });
  $('#attachBtn').addEventListener('click', () => $('#filePicker').click());
  $('#filePicker').addEventListener('change', e => { handleFile(e.target.files[0]); e.target.value = ''; });
  $('#micBtn').addEventListener('click', () => {
    if (recorder) { stopRec(); return; }
    if (!currentConv()) { toast(t('chat.pickModel')); return; }
    startRec();
  });
  $('#recStop').addEventListener('click', stopRec);
  $('#recCancel').addEventListener('click', cancelRec);
  $('#manageStorage').addEventListener('click', manageStorage);

  $('#relayBtn').addEventListener('click', openRelaySheet);
  $('#relayBackdrop').addEventListener('click', closeRelaySheet);
  $('#relaySave').addEventListener('click', () => saveRelay(false));
  $('#relayClear').addEventListener('click', () => saveRelay(true));
  $('#fRelay2').addEventListener('input', updateRelayDest);

  // guided setup
  $('#wizNext').addEventListener('click', wizStepNext);
  $('#wizBack').addEventListener('click', wizStepBack);
  $('#wizClose').addEventListener('click', closeWizard);
  $('#wizCancel').addEventListener('click', closeWizard);
  $('#fBase').addEventListener('input', () => { wiz.base = $('#fBase').value; updateDest(); });
  $('#fRelay').addEventListener('input', () => { wiz.relay = $('#fRelay').value; updateDest(); });
  $('#fName').addEventListener('input', () => { wiz.name = $('#fName').value; });
  $('#fKey').addEventListener('input', () => { wiz.key = $('#fKey').value; });
  $('#relayToggle').addEventListener('click', () => {
    wiz.relayOn = !wiz.relayOn;
    syncRelayToggle();
    updateDest();
    if (wiz.relayOn && !wiz.relay) wiz.relay = state.relay || '';
    $('#fRelay').value = wiz.relay;
    if (wiz.relayOn) setTimeout(() => $('#fRelay').focus(), 60);
  });
  $('#revealBtn').addEventListener('click', () => {
    const f = $('#fKey');
    f.type = f.type === 'password' ? 'text' : 'password';
    $('#revealBtn').textContent = f.type === 'password' ? t('common.show') : t('common.hide');
  });

  // lock
  $('#lockBtn').addEventListener('click', doLockAction);
  $('#lockPass').addEventListener('keydown', e => { if (e.key === 'Enter') doLockAction(); });
  $('#lockConfirm').addEventListener('keydown', e => { if (e.key === 'Enter') doLockAction(); });
  ['#lockPass', '#lockConfirm'].forEach(s => $(s).addEventListener('input', updateMatch));
  $('#lockBtn2').addEventListener('click', () => {
    if (!confirm(t('lock.ask'))) return;
    lockNow();
  });

  const input = $('#input');
  input.addEventListener('input', () => {
    autoGrow(input);
    const conv = currentConv();
    if (!conv) return;
    conv.draft = input.value;
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => save(), 500);
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && window.innerWidth > 620) { e.preventDefault(); send(); }
  });
}

function start() {
  try {
    startInner();
  } catch (e) {
    console.error(e);
    if (window.__apiFail) window.__apiFail('start: ' + (e && e.message ? e.message : e));
  }
}

function startInner() {
  setLang(state.lang || lang, false);
  let conv = currentConv();
  if (!conv) {
    const newest = newestConv();
    if (newest) { state.active = { convId: newest.id }; conv = newest; }
  }
  renderHeroText();
  setTab(conv ? 'chat' : (state.tab || 'keys'));
  renderKeys();
  renderModels();
  renderChats();
  renderChat();
  if (conv) {
    const input = $('#input');
    input.value = conv.draft || '';
    autoGrow(input);
  }
  const stale = state.keys.filter(k => {
    const m = state.models[k.id];
    return !m || !m.ts || Date.now() - m.ts > 12 * 3600 * 1000;
  });
  stale.forEach(k => loadModels(k, true));
  if (state.mediaJob) {
    const jconv = state.chats[state.mediaJob.convId];
    if (jconv) {
      const last = jconv.messages[jconv.messages.length - 1];
      if (last && last.role === 'assistant' && last.streaming) {
        state.active = { convId: state.mediaJob.convId };
        setTab('chat');
        resumeJob(jconv, last).catch(e => { last.streaming = false; last.error = true; last.text = e.message || String(e); renderChat(); });
      }
    } else {
      state.mediaJob = null;
    }
  }
}

async function boot() {
  window.__API_BOOTED = true;
  try {
    await bootInner();
  } catch (e) {
    console.error(e);
    if (window.__apiFail) window.__apiFail('boot: ' + (e && e.message ? e.message : e));
  }
}

async function bootInner() {
  setLang('ar', false);
  wire();
  wireLockTimers();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  let rec = null;
  try { rec = await idbGet(DB_KEY); } catch (e) { /* IDB blocked */ }
  if (!rec) {
    const legacy = readLegacy();
    if (legacy) showLock('create', t('lock.legacy'));
    else showLock('welcome');
  } else {
    showLock('unlock');
  }
}

document.addEventListener('DOMContentLoaded', boot);
