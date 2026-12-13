'use strict';

/* ============================================================
   API - one client for every model key you own.
   Static, no framework. Keys are stored encrypted on this
   device only, and sent only as authentication to the address
   configured for that key. Never to us, never to a third party.
   ============================================================ */

const SCHEMA = 2;
const LS_LEGACY = 'api.v1.state';
const DB_NAME = 'api-app';
const DB_STORE = 'vault';
const DB_KEY = 'state';
const KDF_ITER = 310000;
const IDLE_LOCK_MS = 5 * 60 * 1000;
const HIDDEN_LOCK_MS = 60 * 1000;
const CONNECT_TIMEOUT_MS = 20000;
const IDLE_TIMEOUT_MS = 45000;
const MAX_MODELS_PER_KEY = 2000;
const MAX_JSON_BODY = 8 * 1024 * 1024;
const TILES_PER_GROUP = 60;

const KINDS = ['chat', 'image', 'video', 'audio', 'other'];

/* ---------------- providers ---------------- */

const PROVIDERS = {
  openai: {
    label: 'OpenAI-compatible',
    base: 'https://api.openai.com/v1',
    hint: 'Any endpoint that speaks /chat/completions and /models: OpenAI, Groq, DeepSeek, xAI, Together, Mistral, OpenRouter, Numes, Agnes, one-api panels. Change the base URL to switch.',
    discover: discoverOpenAI,
    chat: chatOpenAI
  },
  gemini: {
    label: 'Google Gemini',
    base: 'https://generativelanguage.googleapis.com/v1beta',
    hint: 'A key from Google AI Studio. Lists chat, image and video models from the key itself.',
    discover: discoverGemini,
    chat: chatGemini
  },
  anthropic: {
    label: 'Anthropic Claude',
    base: 'https://api.anthropic.com',
    hint: 'A Claude API key. Browser calls need the opt-in header, which this app sends for you.',
    discover: discoverAnthropic,
    chat: chatAnthropic
  },
  byteplus: {
    label: 'BytePlus ModelArk',
    base: 'https://ark.ap-southeast.bytepluses.com/api/v3',
    hint: 'BytePlus ModelArk key. One list covers chat, image and video models.',
    discover: discoverByteplus,
    chat: chatOpenAI
  },
  wavespeed: {
    label: 'WaveSpeed (image + video)',
    base: 'https://api.wavespeed.ai/api/v3',
    hint: 'WaveSpeed key. Lists image and video models with their prices.',
    discover: discoverWaveSpeed,
    chat: chatTask
  },
  wavespeed_llm: {
    label: 'WaveSpeed LLM (chat)',
    base: 'https://llm.wavespeed.ai/v1',
    hint: 'WaveSpeed language models, OpenAI-compatible.',
    discover: discoverOpenAI,
    chat: chatOpenAI
  },
  runware: {
    label: 'Runware (image + video)',
    base: 'https://api.runware.ai/v1',
    hint: 'Runware key. Its catalogue is searched with a POST, not a models list.',
    discover: discoverRunware,
    chat: chatTask
  },
  custom: {
    label: 'Something else (models by hand)',
    base: '',
    hint: 'For a provider with no list endpoint: give the https base URL and type the model id yourself.',
    discover: discoverNone,
    chat: chatOpenAI
  }
};

const KNOWN_HOSTS = {
  openai: ['api.openai.com', 'api.groq.com', 'api.deepseek.com', 'api.x.ai', 'api.together.xyz', 'api.mistral.ai', 'openrouter.ai', 'api.numes.ai', 'apihub.agnes-ai.com'],
  gemini: ['generativelanguage.googleapis.com'],
  anthropic: ['api.anthropic.com'],
  byteplus: ['ark.ap-southeast.bytepluses.com'],
  wavespeed: ['api.wavespeed.ai'],
  wavespeed_llm: ['llm.wavespeed.ai'],
  runware: ['api.runware.ai']
};

/* ---------------- state ---------------- */

let state = { v: SCHEMA, keys: [], models: {}, chats: {}, active: null, tab: 'keys', relay: '' };
let dataKey = null;          // non-extractable CryptoKey, memory only
let dataKeyRaw = null;       // Uint8Array, memory only, used to rewrap
let vault = null;            // {salt, iterations, kekIv, wrappedKey}
let saveTimer = null;
let controller = null;
let pendingAtts = [];
let recorder = null, recTimer = null, recStart = 0, recChunks = [];
let editingKeyId = null;
let locked = true;
let idleTimer = null, hiddenAt = 0;
let searchTimer = null;
let mediaJob = null;         // {keyId, model, kind, taskId, provider, startedAt, origin}

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

/* ---------------- small helpers ---------------- */

function uid() {
  const b = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return Math.abs(h);
}

function hueOf(str) { return hash(str) % 360; }

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = String(msg).slice(0, 300);
  t.hidden = false;
  clearTimeout(t._t);
  t._t = setTimeout(() => { t.hidden = true; }, ms);
}

function initials(name) {
  const clean = String(name).replace(/^[A-Za-z0-9]+:\s*/, ' ');
  const tokens = clean.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (!tokens.length) return '?';
  if (tokens.length === 1) {
    const w = tokens[0];
    const digit = w.match(/\d/);
    if (digit && w.length > 2) return (w[0] + digit[0]).toUpperCase();
    return w.slice(0, 2).toUpperCase();
  }
  const first = tokens[0][0], last = tokens[tokens.length - 1][0];
  return (first !== last ? first + last : first + tokens[1][0]).toUpperCase();
}

let iconSeq = 0;
function iconSVG(seed, name) {
  const h = hueOf(seed);
  const h2 = (h + 44) % 360;
  const id = 'g' + (++iconSeq);
  const letters = initials(name);
  const fs = letters.length > 1 ? 15.5 : 19;
  const variant = hash(seed) % 4;
  let deco;
  if (variant === 0) deco = '<circle cx="35" cy="9" r="15" fill="#fff" opacity=".14"/>';
  else if (variant === 1) deco = '<path d="M-6 32 L22 46 L50 28 L50 50 L-6 50 Z" fill="#000" opacity=".13"/>';
  else if (variant === 2) deco = '<rect x="27" y="-7" width="24" height="24" rx="7" fill="#fff" opacity=".13" transform="rotate(20 39 5)"/>';
  else deco = '<circle cx="8" cy="40" r="17" fill="#000" opacity=".10"/>';
  return '<svg viewBox="0 0 44 44" aria-hidden="true"><defs><linearGradient id="' + id + '" x1="0" y1="0" x2="1" y2="1">' +
    '<stop offset="0" stop-color="hsl(' + h + ' 78% 63%)"/><stop offset="1" stop-color="hsl(' + h2 + ' 72% 47%)"/>' +
    '</linearGradient></defs><rect width="44" height="44" rx="13" fill="url(#' + id + ')"/>' + deco +
    '<text x="22" y="22" text-anchor="middle" dominant-baseline="central" font-family="-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif" font-size="' + fs + '" font-weight="800" fill="#0b0d12" opacity=".92">' + esc(letters) + '</text></svg>';
}

function keyById(id) { return state.keys.find(k => k.id === id); }

function shortLabel(k) {
  const map = { openai: 'OpenAI-compatible', gemini: 'Gemini', anthropic: 'Claude', byteplus: 'BytePlus', wavespeed: 'WaveSpeed', wavespeed_llm: 'WaveSpeed LLM', runware: 'Runware', custom: 'Custom' };
  return map[k.provider] || k.provider;
}

function safeKind(k) { return KINDS.includes(k) ? k : 'other'; }

function originOf(base) {
  try { return new URL(base).origin; } catch (e) { return ''; }
}

function convIdFor(key, modelId) {
  return key.id + '::' + originOf(key.base) + '::' + modelId;
}

function currentConv() {
  if (!state.active) return null;
  return state.chats[state.active.convId] || null;
}

/* ---------------- encrypted store ---------------- */

function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(DB_STORE)) r.result.createObjectStore(DB_STORE); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function idbGet(k) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(k);
    tx.onsuccess = () => res(tx.result);
    tx.onerror = () => rej(tx.error);
  });
}

async function idbSet(k, v) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction(DB_STORE, 'readwrite').objectStore(DB_STORE).put(v, k);
    tx.onsuccess = () => res(true);
    tx.onerror = () => rej(tx.error);
  });
}

async function deriveKek(passphrase, salt, iterations) {
  const enc = new TextEncoder();
  const material = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );
}

async function newVaultKeys(passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const kek = await deriveKek(passphrase, salt, KDF_ITER);
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const kekIv = crypto.getRandomValues(new Uint8Array(12));
  const wrappedKey = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: kekIv }, kek, raw);
  const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  return { vault: { salt, iterations: KDF_ITER, kekIv, wrappedKey }, key, raw };
}

async function encryptState(obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, dataKey, bytes);
  return { v: SCHEMA, iv, ct, kdf: { salt: vault.salt, iterations: vault.iterations, kekIv: vault.kekIv, wrappedKey: vault.wrappedKey } };
}

async function decryptState(rec, passphrase) {
  const kek = await deriveKek(passphrase, rec.kdf.salt, rec.kdf.iterations);
  const raw = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.kdf.kekIv }, kek, rec.kdf.wrappedKey));
  const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv }, key, rec.ct);
  return { key, raw, vault: { salt: rec.kdf.salt, iterations: rec.kdf.iterations, kekIv: rec.kdf.kekIv, wrappedKey: rec.kdf.wrappedKey }, data: JSON.parse(new TextDecoder().decode(bytes)) };
}

let activePass = null;

function validateState(obj) {
  if (!obj || typeof obj !== 'object') throw new Error('not an object');
  if (!Array.isArray(obj.keys)) obj.keys = [];
  if (!obj.models || typeof obj.models !== 'object') obj.models = {};
  if (!obj.chats || typeof obj.chats !== 'object') obj.chats = {};
  obj.relay = typeof obj.relay === 'string' ? obj.relay : '';
  obj.keys = obj.keys.filter(k => k && typeof k.id === 'string' && typeof k.name === 'string' && typeof k.key === 'string' && PROVIDERS[k.provider]);
  Object.keys(obj.chats).forEach(id => {
    const c = obj.chats[id];
    if (!c || !Array.isArray(c.messages)) { delete obj.chats[id]; return; }
    c.messages = c.messages.filter(m => m && typeof m.text === 'string' && (m.role === 'user' || m.role === 'assistant'));
    c.messages.forEach(m => { if (!m.id) m.id = uid(); });
  });
  obj.v = SCHEMA;
  return obj;
}

async function save() {
  if (locked || !dataKey) return false;
  clearTimeout(saveTimer);
  return new Promise(resolve => {
    saveTimer = setTimeout(async () => {
      try {
        const rec = await encryptState(state);
        await idbSet(DB_KEY, rec);
        resolve(true);
      } catch (e) {
        toast('Could not save: ' + (e.message || e), 5000);
        resolve(false);
      }
    }, 220);
  });
}

async function saveNow() {
  if (locked || !dataKey) return false;
  try { await idbSet(DB_KEY, await encryptState(state)); return true; }
  catch (e) { toast('Could not save: ' + (e.message || e), 5000); return false; }
}

/* ---------------- destination validation ---------------- */

function privateHost(host) {
  const h = host.toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local')) return true;
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true;
  return false;
}

function validateBase(raw, provider) {
  const text = String(raw || '').trim();
  if (!text) throw new Error('A base URL is required');
  let u;
  try { u = new URL(text); } catch (e) { throw new Error('That is not a full address. It must start with https://'); }
  if (!u.protocol || !u.host) throw new Error('That is not a full address');
  if (u.username || u.password) throw new Error('The address carries a username or password. Remove it and put the key in the key field.');
  if (u.search) throw new Error('The address carries a query string. Give the plain base URL only.');
  if (u.hash) throw new Error('The address carries a fragment. Give the plain base URL only.');
  const warnings = [];
  const priv = privateHost(u.hostname);
  if (u.protocol !== 'https:' && !priv) throw new Error('Use the https address. On http your key would travel in clear text.');
  if (u.protocol === 'http:') warnings.push('This is http, not https: the key and your messages travel unencrypted.');
  if (priv) warnings.push('This is a local or private network address.');
  const known = (KNOWN_HOSTS[provider] || []).includes(u.hostname.toLowerCase());
  if (!known && provider !== 'custom' && provider !== 'openai') {
    warnings.push('The address ' + u.hostname + ' is not a host this app knows for ' + (PROVIDERS[provider] ? PROVIDERS[provider].label : provider) + '.');
  }
  return { url: u.origin + u.pathname.replace(/\/+$/, ''), origin: u.origin, host: u.host, warnings };
}

function baseOf(key) {
  const b = validateBase(key.base || (PROVIDERS[key.provider] && PROVIDERS[key.provider].base), key.provider);
  return b.url;
}

function sameOriginUrl(url, base) {
  let target, b;
  try { b = new URL(base); target = new URL(url, base); } catch (e) { throw new Error('Could not build the request address'); }
  if (target.origin !== b.origin) throw new Error('Stopped: that address is not the provider you configured (' + b.origin + '). Nothing was sent.');
  return target.toString();
}

function safeModelId(id) {
  const s = String(id == null ? '' : id);
  if (!s || s.length > 200) throw new Error('That model id is not usable');
  if (s.includes('..') || s.includes('//') || s.startsWith('/') || s.includes('\\')) throw new Error('That model id is not a plain id');
  if (!/^[A-Za-z0-9._:\/-]+$/.test(s)) throw new Error('That model id has characters the app will not send');
  return s.split('/').map(encodeURIComponent).join('/');
}

function safeTaskId(id) {
  const s = String(id == null ? '' : id);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(s)) throw new Error('The provider returned a task id the app will not use');
  return s;
}

/* ---------------- requests ---------------- */

function sleep(ms, signal) {
  return new Promise((res, rej) => {
    const t = setTimeout(res, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); rej(domAbort()); }, { once: true });
  });
}

function domAbort() { return new DOMException('Aborted', 'AbortError'); }

const RELAY_HEADERS = new Set(['authorization', 'x-api-key', 'x-goog-api-key', 'anthropic-version', 'anthropic-dangerous-direct-browser-access', 'content-type', 'accept']);

function validateRelay(raw) {
  const text = String(raw || '').trim();
  if (!text) throw new Error('A relay address is required');
  let u;
  try { u = new URL(text); } catch (e) { throw new Error('That is not a full relay address. It must start with https://'); }
  if (u.username || u.password) throw new Error('The relay address carries a username or password');
  if (u.search || u.hash) throw new Error('Give the plain relay address, without a query or fragment');
  if (u.protocol !== 'https:' && !privateHost(u.hostname)) throw new Error('Use the https relay address');
  return { url: u.origin + u.pathname.replace(/\/+$/, ''), host: u.host };
}

async function apiFetch(url, opts, base, cfg) {
  const safe = sameOriginUrl(url, base);
  const common = { redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' };
  let target = safe;
  let o = Object.assign({}, opts, common);

  if (state.relay) {
    const relay = validateRelay(state.relay);
    const headers = {};
    Object.entries(opts.headers || {}).forEach(([k, v]) => {
      if (RELAY_HEADERS.has(String(k).toLowerCase()) && typeof v === 'string') headers[k] = v;
    });
    o = Object.assign({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        url: safe,
        method: String(opts.method || 'GET').toUpperCase(),
        headers,
        body: typeof opts.body === 'string' ? opts.body : null
      })
    }, common);
    target = relay.url + '/relay';
  }
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  if (cfg && cfg.signal) {
    if (cfg.signal.aborted) throw domAbort();
    cfg.signal.addEventListener('abort', onAbort, { once: true });
  }
  const connectMs = (cfg && cfg.connectMs) || CONNECT_TIMEOUT_MS;
  let timer = setTimeout(() => ac.abort(new DOMException('Timed out connecting', 'TimeoutError')), connectMs);
  try {
    const res = await fetch(target, Object.assign({}, o, { signal: ac.signal }));
    clearTimeout(timer); timer = null;
    return res;
  } catch (e) {
    if (e && e.name === 'TypeError') {
      const err = new Error(state.relay
        ? 'Could not reach the relay at ' + validateRelay(state.relay).host + '. Check the relay address and that the worker is deployed.'
        : 'Could not reach ' + originOf(safe) + '. The address may be wrong, the network may be down, or this provider may refuse calls from a browser.');
      if (!state.relay) err.corsHint = true;
      throw err;
    }
    if (e && e.name === 'TimeoutError') throw new Error('The provider did not answer within ' + Math.round(connectMs / 1000) + ' seconds.');
    throw e;
  } finally {
    clearTimeout(timer);
    if (cfg && cfg.signal) cfg.signal.removeEventListener('abort', onAbort);
  }
}

async function readTextCapped(res, cap) {
  const buf = await res.arrayBuffer();
  if (buf.byteLength > cap) throw new Error('The provider sent more data than the app will read in one response.');
  return new TextDecoder().decode(buf);
}

async function readJson(res, cap) {
  const text = await readTextCapped(res, cap || MAX_JSON_BODY);
  if (!text) return null;
  try { return JSON.parse(text); } catch (e) { throw new Error('The provider sent something that is not JSON.'); }
}

function errorFrom(body, status, fallback) {
  if (body && body.error) {
    const e = body.error;
    if (typeof e === 'string') return e;
    if (e.message) return String(e.message);
  }
  if (body && body.message) return String(body.message);
  return fallback || ('HTTP ' + status);
}

async function jfetch(url, opts, base, cfg) {
  const res = await apiFetch(url, opts, base, cfg);
  const body = await readJson(res);
  if (!res.ok) throw new Error(errorFrom(body, res.status));
  return body;
}

async function getWithRetry(url, opts, base, cfg) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await apiFetch(url, opts, base, cfg);
      if (res.status === 429 || res.status >= 500) {
        last = new Error('The provider answered HTTP ' + res.status + '.');
        if (i < 2) { await sleep(600 * Math.pow(2, i) + Math.random() * 300, cfg && cfg.signal); continue; }
        throw last;
      }
      const body = await readJson(res);
      if (!res.ok) throw new Error(errorFrom(body, res.status));
      return body;
    } catch (e) {
      last = e;
      if (e.name === 'AbortError') throw e;
      if (i < 2) { await sleep(600 * Math.pow(2, i) + Math.random() * 300, cfg && cfg.signal); continue; }
      throw e;
    }
  }
  throw last;
}

/* ---------------- SSE ---------------- */

async function sseStream(res, onEvent, cfg) {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('application/json')) {
    const body = await readJson(res);
    onEvent({ __whole: body });
    return;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const idleMs = (cfg && cfg.idleMs) || IDLE_TIMEOUT_MS;
  const signal = cfg && cfg.signal;

  const readWithIdle = () => new Promise((resolve, reject) => {
    let done = false;
    const t = setTimeout(() => {
      if (done) return;
      done = true;
      try { reader.cancel(); } catch (e) {}
      reject(new Error('The stream went quiet for ' + Math.round(idleMs / 1000) + ' seconds and was stopped.'));
    }, idleMs);
    const onAb = () => {
      if (done) return;
      done = true; clearTimeout(t);
      try { reader.cancel(); } catch (e) {}
      reject(domAbort());
    };
    if (signal) signal.addEventListener('abort', onAb, { once: true });
    reader.read().then(r => {
      if (done) return;
      done = true; clearTimeout(t);
      if (signal) signal.removeEventListener('abort', onAb);
      resolve(r);
    }, e => { if (done) return; done = true; clearTimeout(t); reject(e); });
  });

  const dispatch = chunk => {
    for (const line of chunk.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try { onEvent(JSON.parse(data)); } catch (e) { /* keep-alive or partial frame */ }
    }
  };

  while (true) {
    const r = await readWithIdle();
    if (r.done) break;
    buf += dec.decode(r.value, { stream: true }).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      dispatch(buf.slice(0, idx));
      buf = buf.slice(idx + 2);
    }
  }
  buf += dec.decode();
  if (buf.trim()) dispatch(buf.replace(/\r\n/g, '\n'));
}

/* ---------------- discovery ---------------- */

function guessKind(id) {
  const s = String(id).toLowerCase();
  if (/(sora|veo|kling|seedance|hunyuan-video|wan-?2|wan2|pika|luma|video|t2v|i2v|omni-1)/.test(s)) return 'video';
  if (/(dall-e|dalle|flux|sdxl|sd3|stable-diffusion|imagen|nano-banana|image|midjourney|ideogram|recraft|z-image|photo)/.test(s)) return 'image';
  return 'chat';
}

function normModels(rows, mapper) {
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    if (out.length >= MAX_MODELS_PER_KEY) break;
    let m;
    try { m = mapper(row); } catch (e) { continue; }
    if (!m || !m.id || typeof m.id !== 'string') continue;
    const id = m.id.slice(0, 200);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: String(m.name || id).slice(0, 120), kind: safeKind(m.kind) });
  }
  return out;
}

async function discoverOpenAI(key, cfg) {
  const base = baseOf(key);
  const body = await getWithRetry(base + '/models', { headers: { Authorization: 'Bearer ' + key.key } }, base, cfg);
  const list = Array.isArray(body) ? body : (body && (body.data || body.models)) || [];
  return normModels(Array.isArray(list) ? list : [], m => {
    const id = m.id || m.name;
    let kind = guessKind(id);
    const arch = m.architecture;
    if (arch && Array.isArray(arch.output_modalities) && arch.output_modalities.length) {
      const out = arch.output_modalities;
      kind = out.includes('video') ? 'video' : out.includes('image') ? 'image' : out.includes('audio') ? 'audio' : 'chat';
    }
    return { id, name: m.name && m.name !== id ? m.name : id, kind };
  });
}

async function discoverGemini(key, cfg) {
  const base = baseOf(key);
  const rows = [];
  let page = '';
  for (let i = 0; i < 4; i++) {
    const url = base + '/models?pageSize=200' + (page ? '&pageToken=' + encodeURIComponent(page) : '');
    const body = await getWithRetry(url, { headers: { 'x-goog-api-key': key.key } }, base, cfg);
    (Array.isArray(body && body.models) ? body.models : []).forEach(m => rows.push(m));
    page = body && body.nextPageToken;
    if (!page || rows.length >= MAX_MODELS_PER_KEY) break;
  }
  return normModels(rows, m => {
    const id = String(m.name || '').replace(/^models\//, '');
    const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
    let kind = 'chat';
    if (methods.includes('predictLongRunning') || /veo|omni-1|video/.test(id)) kind = 'video';
    else if (/-image|imagen|image-preview/.test(id)) kind = 'image';
    else if (!methods.includes('generateContent')) kind = 'other';
    return { id, name: m.displayName || id, kind };
  });
}

async function discoverAnthropic(key, cfg) {
  const base = baseOf(key);
  const body = await getWithRetry(base + '/v1/models?limit=100', {
    headers: {
      'x-api-key': key.key,
      'anthropic-version': '2026-10-21',
      'anthropic-dangerous-direct-browser-access': 'true'
    }
  }, base, cfg);
  return normModels(Array.isArray(body && body.data) ? body.data : [], m => ({ id: m.id, name: m.display_name || m.id, kind: 'chat' }));
}

async function discoverByteplus(key, cfg) {
  const base = baseOf(key);
  const body = await getWithRetry(base + '/models', { headers: { Authorization: 'Bearer ' + key.key } }, base, cfg);
  return normModels(Array.isArray(body && body.data) ? body.data : [], m => {
    const d = String(m.domain || '').toLowerCase();
    const kind = d.includes('video') ? 'video' : d.includes('image') ? 'image' : d.includes('audio') ? 'audio'
      : (d.includes('embedding') || d.includes('3d')) ? 'other' : 'chat';
    return { id: m.id || m.name, name: m.name || m.id, kind };
  });
}

async function discoverWaveSpeed(key, cfg) {
  const base = baseOf(key);
  const body = await getWithRetry(base + '/models', { headers: { Authorization: 'Bearer ' + key.key } }, base, cfg);
  return normModels(Array.isArray(body && body.data) ? body.data : [], m => {
    const t = String(m.type || '').toLowerCase();
    const kind = t.includes('video') ? 'video' : t.includes('image') ? 'image' : t.includes('audio') ? 'audio' : 'chat';
    return { id: m.model_id || m.name, name: m.model_id || m.name, kind };
  });
}

async function discoverRunware(key, cfg) {
  const base = baseOf(key);
  const res = await apiFetch(base, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
    body: JSON.stringify([{ taskType: 'modelSearch', taskUUID: uuid(), limit: 100, offset: 0 }])
  }, base, cfg);
  const body = await readJson(res);
  if (!res.ok) throw new Error(errorFrom(body, res.status));
  const rows = Array.isArray(body && body.data) ? body.data : [];
  return normModels(rows, m => {
    const id = m.air || m.model || m.id;
    const cat = String(m.category || m.type || '').toLowerCase();
    const kind = cat.includes('video') ? 'video' : (cat.includes('text') || cat.includes('llm')) ? 'chat' : 'image';
    return { id, name: m.name || id, kind };
  });
}

async function discoverNone() { return []; }

async function loadModels(key, quiet) {
  key.status = 'loading';
  key.error = '';
  renderKeys();
  try {
    const list = await PROVIDERS[key.provider].discover(key, {});
    state.models[key.id] = { ts: Date.now(), list };
    key.status = 'live';
    key.count = list.length;
  } catch (e) {
    key.status = 'error';
    key.hint = (e.corsHint && !state.relay) ? 'relay' : '';
    key.error = ((e.message || String(e)) + (key.hint ? ' This provider blocks browser calls: set the relay.' : '')).slice(0, 240);
    state.models[key.id] = state.models[key.id] || { ts: 0, list: [] };
  }
  await save();
  renderKeys();
  renderModels();
  if (!quiet && key.status === 'live') toast(key.count + ' models from ' + key.name);
  if (!quiet && key.status === 'error') {
    toast(key.hint ? key.name + ' blocks browser calls. Set the relay to reach it.' : 'Could not list: ' + key.error, 5200);
  }
}

/* ---------------- chat ---------------- */

function buildOpenAIContent(m) {
  const atts = m.atts || [];
  const imgs = atts.filter(a => a.kind === 'image');
  if (!imgs.length) return m.text || '';
  const parts = [];
  if (m.text) parts.push({ type: 'text', text: m.text });
  imgs.forEach(a => parts.push({ type: 'image_url', image_url: { url: a.dataUrl } }));
  return parts;
}

function geminiParts(m) {
  const parts = [];
  if (m.text) parts.push({ text: m.text });
  (m.atts || []).forEach(a => {
    if (a.kind === 'image' || a.kind === 'audio') parts.push({ inline_data: { mime_type: a.mime, data: a.b64 } });
    else if (a.kind === 'text') parts.push({ text: '\n\n[file ' + a.name + ']\n' + a.text });
  });
  return parts.length ? parts : [{ text: '' }];
}

function contentText(content) {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(p => (typeof p === 'string' ? p : (p && p.text) || '')).join('');
  return '';
}

function openaiDelta(ev) {
  if (ev.__whole) {
    const ch = ev.__whole.choices && ev.__whole.choices[0];
    const content = ch && ((ch.message && ch.message.content) || ch.text);
    return contentText(content);
  }
  const ch = ev.choices && ev.choices[0];
  if (!ch) return '';
  const d = ch.delta || ch.message;
  return contentText(d && d.content);
}

async function chatOpenAI(key, model, msgs, onDelta, signal) {
  const base = baseOf(key);
  const body = { model, stream: true, messages: msgs.map(m => ({ role: m.role, content: buildOpenAIContent(m) })) };
  const res = await apiFetch(base + '/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal
  }, base, { signal });
  if (!res.ok) throw new Error(errorFrom(await readJson(res).catch(() => null), res.status));
  await sseStream(res, ev => { const t = openaiDelta(ev); if (t) onDelta(t); }, { signal });
}

async function chatGemini(key, model, msgs, onDelta, signal) {
  const base = baseOf(key);
  const body = { contents: msgs.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: geminiParts(m) })) };
  const res = await apiFetch(base + '/models/' + safeModelId(model) + ':streamGenerateContent?alt=sse', {
    method: 'POST',
    headers: { 'x-goog-api-key': key.key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal
  }, base, { signal });
  if (!res.ok) throw new Error(errorFrom(await readJson(res).catch(() => null), res.status));
  let blocked = '';
  await sseStream(res, ev => {
    if (ev.__whole) {
      const w = ev.__whole;
      if (w.promptFeedback && w.promptFeedback.blockReason) blocked = 'Gemini blocked this prompt: ' + w.promptFeedback.blockReason;
      const c = w.candidates && w.candidates[0];
      if (c) {
        if (c.finishReason && c.finishReason !== 'STOP' && c.finishReason !== 'MAX_TOKENS' && !c.content) blocked = 'Gemini stopped: ' + c.finishReason;
        (c.content && c.content.parts || []).forEach(p => { if (p.text) onDelta(p.text); });
      }
      return;
    }
    if (ev.promptFeedback && ev.promptFeedback.blockReason) { blocked = 'Gemini blocked this prompt: ' + ev.promptFeedback.blockReason; return; }
    const c = ev.candidates && ev.candidates[0];
    if (!c) return;
    (c.content && c.content.parts || []).forEach(p => { if (p.text) onDelta(p.text); });
  }, { signal });
  if (blocked) throw new Error(blocked);
}

async function chatAnthropic(key, model, msgs, onDelta, signal) {
  const base = baseOf(key);
  const body = {
    model, max_tokens: 4096, stream: true,
    messages: msgs.map(m => {
      const imgs = (m.atts || []).filter(a => a.kind === 'image');
      if (!imgs.length) return { role: m.role === 'assistant' ? 'assistant' : 'user', content: m.text || '' };
      return {
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: [{ type: 'text', text: m.text || '' }].concat(imgs.map(a => ({
          type: 'image', source: { type: 'base64', media_type: a.mime, data: a.b64 }
        })))
      };
    })
  };
  const res = await apiFetch(base + '/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': key.key,
      'anthropic-version': '2026-10-21',
      'anthropic-dangerous-direct-browser-access': 'true',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body),
    signal
  }, base, { signal });
  if (!res.ok) throw new Error(errorFrom(await readJson(res).catch(() => null), res.status));
  let midError = '';
  await sseStream(res, ev => {
    if (ev.__whole) {
      (ev.__whole.content || []).forEach(b => { if (b.type === 'text' && b.text) onDelta(b.text); });
      return;
    }
    if (ev.type === 'error') { midError = (ev.error && ev.error.message) || 'the stream reported an error'; return; }
    if (ev.type === 'content_block_delta' && ev.delta && typeof ev.delta.text === 'string') onDelta(ev.delta.text);
  }, { signal });
  if (midError) throw new Error('Anthropic stopped mid-reply: ' + midError);
}

/* ---------------- image and video jobs ---------------- */

function setMediaJob(job) { state.mediaJob = job; save(); }

async function pollUntil(fetchStep, signal, onStatus, label) {
  for (let i = 0; i < 140; i++) {
    await sleep(3000, signal);
    onStatus && onStatus('working... ' + Math.round((i + 1) * 3) + 's');
    const r = await fetchStep(signal);
    if (r && r.done) return r.value;
    if (r && r.failed) throw new Error(label + ' ' + r.failed);
  }
  throw new Error('Timed out waiting for ' + label);
}

async function chatTask(key, model, msgs, onDelta, signal, onStatus, kind) {
  const last = msgs[msgs.length - 1];
  const prompt = (last && last.text) || '';
  kind = kind || 'video';
  const base = baseOf(key);

  if (key.provider === 'wavespeed') {
    const sub = await jfetch(base + '/' + safeModelId(model), {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, size: kind === 'video' ? '720*1280' : '1024*1024' })
    }, base, { signal });
    const id = safeTaskId(sub && sub.data && (sub.data.id || sub.data.taskId));
    setMediaJob({ convId: state.active.convId, keyId: key.id, provider: 'wavespeed', model, kind, taskId: id, origin: originOf(base), startedAt: Date.now() });
    const url = base + '/predictions/' + encodeURIComponent(id) + '/result';
    const out = await pollUntil(async s => {
      const r = await getWithRetry(url, { headers: { Authorization: 'Bearer ' + key.key } }, base, { signal: s });
      const d = (r && r.data) || {};
      if (d.status === 'completed') return { done: true, value: (d.outputs || [])[0] };
      if (['failed', 'cancelled', 'timeout', 'deleted'].includes(d.status)) return { failed: d.status + (d.error ? ': ' + d.error : '') };
      return {};
    }, signal, onStatus, 'the task');
    setMediaJob(null);
    if (!out) throw new Error('Finished with no output');
    onDelta(String(out));
    return;
  }

  if (key.provider === 'runware') {
    const task = {
      taskType: kind === 'video' ? 'videoInference' : 'imageInference',
      taskUUID: uuid(),
      model: safeModelId(model),
      positivePrompt: prompt,
      numberResults: 1,
      outputFormat: kind === 'video' ? 'MP4' : 'WEBP',
      width: 1024,
      height: kind === 'video' ? 576 : 1024
    };
    onStatus && onStatus('working...');
    const r = await jfetch(base, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify([task])
    }, base, { signal });
    const d = (r && r.data && r.data[0]) || {};
    const out = d.videoURL || d.imageURL || (d.imageURLs && d.imageURLs[0]) || (d.videoURLs && d.videoURLs[0]);
    if (!out) throw new Error('No output URL in the response');
    onDelta(String(out));
    return;
  }

  if (key.provider === 'gemini') {
    const sub = await jfetch(base + '/models/' + safeModelId(model) + ':predictLongRunning', {
      method: 'POST',
      headers: { 'x-goog-api-key': key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ instances: [{ prompt }], parameters: { aspectRatio: '9:16', sampleCount: 1 } })
    }, base, { signal });
    const name = safeModelId(sub && sub.name);
    setMediaJob({ convId: state.active.convId, keyId: key.id, provider: 'gemini', model, kind, taskId: name, origin: originOf(base), startedAt: Date.now() });
    const out = await pollUntil(async s => {
      const r = await getWithRetry(base + '/' + name, { headers: { 'x-goog-api-key': key.key } }, base, { signal: s });
      if (r && r.done) {
        const resp = r.response || {};
        const sample = ((resp.generateVideoResponse || {}).generatedSamples || resp.predictions || [])[0] || {};
        return { done: true, value: (sample.video && sample.video.uri) || sample.videoUri || sample.uri };
      }
      return {};
    }, signal, onStatus, 'the video');
    setMediaJob(null);
    if (!out) throw new Error('Finished with no video link');
    onDelta(String(out));
    return;
  }

  if (key.provider === 'byteplus') {
    const sub = await jfetch(base + '/contents/generations/tasks', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: safeModelId(model), content: [{ type: 'text', text: prompt }] })
    }, base, { signal });
    const id = safeTaskId(sub && sub.id);
    setMediaJob({ convId: state.active.convId, keyId: key.id, provider: 'byteplus', model, kind, taskId: id, origin: originOf(base), startedAt: Date.now() });
    const out = await pollUntil(async s => {
      const r = await getWithRetry(base + '/contents/generations/tasks/' + encodeURIComponent(id), { headers: { Authorization: 'Bearer ' + key.key } }, base, { signal: s });
      if (r && r.status === 'succeeded') return { done: true, value: r.content && r.content.video_url };
      if (r && r.status === 'failed') return { failed: (r.error && (r.error.message || r.error)) || 'with an error' };
      return {};
    }, signal, onStatus, 'the video');
    setMediaJob(null);
    if (!out) throw new Error('Finished with no video link');
    onDelta(String(out));
    return;
  }

  throw new Error('This provider needs a model id typed by hand before it can generate');
}

async function resumeJob(conv, replyMsg) {
  const job = state.mediaJob;
  if (!job || job.convId !== state.active.convId) return false;
  const key = keyById(job.keyId);
  if (!key) { setMediaJob(null); return false; }
  const base = baseOf(key);
  if (originOf(base) !== job.origin) { setMediaJob(null); throw new Error('The base URL for this key changed, so the old job cannot be collected.'); }
  replyMsg.status = 'resuming the job started at ' + new Date(job.startedAt).toLocaleTimeString();
  renderChat();
  const onStatus = s => { replyMsg.status = s; renderChat(); };
  let out;
  if (job.provider === 'wavespeed') {
    const url = base + '/predictions/' + encodeURIComponent(safeTaskId(job.taskId)) + '/result';
    out = await pollUntil(async s => {
      const r = await getWithRetry(url, { headers: { Authorization: 'Bearer ' + key.key } }, base, { signal: s });
      const d = (r && r.data) || {};
      if (d.status === 'completed') return { done: true, value: (d.outputs || [])[0] };
      if (['failed', 'cancelled', 'timeout', 'deleted'].includes(d.status)) return { failed: d.status };
      return {};
    }, null, onStatus, 'the task');
  } else if (job.provider === 'gemini') {
    const name = safeModelId(job.taskId);
    out = await pollUntil(async s => {
      const r = await getWithRetry(base + '/' + name, { headers: { 'x-goog-api-key': key.key } }, base, { signal: s });
      if (r && r.done) {
        const resp = r.response || {};
        const sample = ((resp.generateVideoResponse || {}).generatedSamples || resp.predictions || [])[0] || {};
        return { done: true, value: (sample.video && sample.video.uri) || sample.uri };
      }
      return {};
    }, null, onStatus, 'the video');
  } else if (job.provider === 'byteplus') {
    out = await pollUntil(async s => {
      const r = await getWithRetry(base + '/contents/generations/tasks/' + encodeURIComponent(safeTaskId(job.taskId)), { headers: { Authorization: 'Bearer ' + key.key } }, base, { signal: s });
      if (r && r.status === 'succeeded') return { done: true, value: r.content && r.content.video_url };
      if (r && r.status === 'failed') return { failed: 'failed' };
      return {};
    }, null, onStatus, 'the video');
  } else {
    setMediaJob(null);
    return false;
  }
  setMediaJob(null);
  replyMsg.status = '';
  replyMsg.text = out ? String(out) : 'Finished with no output';
  await save();
  renderChat();
  return true;
}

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
  if (text != null) n.textContent = text;
  return n;
}

function renderKeys() {
  const list = $('#keyList');
  list.textContent = '';
  $('#keysEmpty').hidden = state.keys.length > 0;
  $('#tbSub').textContent = state.keys.length ? state.keys.length + (state.keys.length === 1 ? ' key' : ' keys') : '';

  state.keys.forEach(k => {
    const h = hueOf(k.name + k.provider);
    const models = (state.models[k.id] && state.models[k.id].list) || [];
    const status = k.status === 'live' ? models.length + ' models'
      : k.status === 'loading' ? 'loading models...'
      : k.status === 'error' ? 'could not load' : 'not loaded';

    const card = el('div', 'keycard');
    const dot = el('div', 'kc-dot', initials(k.name));
    dot.style.background = 'linear-gradient(135deg,hsl(' + h + ' 78% 63%),hsl(' + ((h + 38) % 360) + ' 72% 47%))';
    const body = el('div', 'kc-body');
    body.appendChild(el('div', 'kc-name', k.name));
    body.appendChild(el('div', 'kc-meta', status + ' \u00b7 ' + shortLabel(k)));
    const edit = el('button', 'kc-act');
    edit.setAttribute('aria-label', 'Edit');
    edit.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 20h4l10-10-4-4L4 16v4z"/></svg>';
    const del = el('button', 'kc-act');
    del.setAttribute('aria-label', 'Delete');
    del.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/></svg>';
    card.append(dot, body, edit, del);
    card.addEventListener('click', ev => {
      if (ev.target.closest('button') === edit) { openSheet(k.id); return; }
      if (ev.target.closest('button') === del) { deleteKey(k.id); return; }
      setTab('models');
    });
    list.appendChild(card);
  });
}

function renderModels() {
  const wrap = $('#modelGroups');
  const q = ($('#modelSearch').value || '').trim().toLowerCase();
  const frag = document.createDocumentFragment();
  let total = 0;

  state.keys.forEach(k => {
    const entry = state.models[k.id] || { list: [] };
    const models = entry.list.filter(m => !q || m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q));
    if (q && !models.length) return;
    total += models.length;

    const group = el('div', 'mgroup');
    const head = el('div', 'mgroup-head');
    const dot = el('span', 'mgroup-dot');
    dot.style.background = 'hsl(' + hueOf(k.name + k.provider) + ' 75% 60%)';
    head.appendChild(dot);
    head.appendChild(el('span', 'mgroup-name', k.name));
    head.appendChild(el('span', 'mgroup-count', models.length ? String(models.length) : ''));
    const addBtn = el('button', 'mgroup-add', '+');
    addBtn.setAttribute('aria-label', 'Add a model by hand');
    addBtn.addEventListener('click', () => addManualModel(k.id));
    head.appendChild(addBtn);
    group.appendChild(head);

    if (!models.length && k.status === 'loading') {
      const p = el('div', 'mgroup-err');
      p.innerHTML = '<span class="spin"></span> Asking the provider what this key reaches...';
      group.appendChild(p);
      frag.appendChild(group);
      return;
    }
    if (!models.length && k.status === 'error') {
      const errBox = el('div', 'mgroup-err');
      errBox.appendChild(el('div', null, k.error || 'No models returned'));
      if (k.hint === 'relay') {
        const b = el('button', 'hint-btn', 'Use the relay');
        b.style.marginTop = '8px';
        b.addEventListener('click', openRelaySheet);
        errBox.appendChild(b);
      }
      group.appendChild(errBox);
    }

    const grid = el('div', 'grid');
    const cap = showAll[k.id] ? models.length : Math.min(models.length, TILES_PER_GROUP);
    for (let i = 0; i < cap; i++) {
      const m = models[i];
      const tile = el('button', 'tile');
      const icon = el('span', 'tile-icon');
      icon.innerHTML = iconSVG(m.id, m.name);
      tile.appendChild(icon);
      tile.appendChild(el('span', 'tile-name', m.name));
      const tags = el('span', 'tile-tags');
      tags.appendChild(el('span', 'tag ' + safeKind(m.kind), safeKind(m.kind)));
      tile.appendChild(tags);
      tile.addEventListener('click', () => openChat(k.id, m));
      grid.appendChild(tile);
    }
    if (models.length > cap) {
      const more = el('button', 'tile tile-add');
      more.appendChild(el('span', 'tile-name', 'Show ' + (models.length - cap) + ' more'));
      more.addEventListener('click', () => { showAll[k.id] = true; renderModels(); });
      grid.appendChild(more);
    }
    if (!models.length) {
      const add = el('button', 'tile tile-add');
      add.innerHTML = '<span class="tile-icon tile-icon-add"><svg viewBox="0 0 44 44"><path d="M22 14v16M14 22h16"/></svg></span>';
      add.appendChild(el('span', 'tile-name', 'Add a model by hand'));
      const tg = el('span', 'tile-tags');
      tg.appendChild(el('span', 'tag', 'fallback'));
      add.appendChild(tg);
      add.addEventListener('click', () => addManualModel(k.id));
      grid.appendChild(add);
    }
    group.appendChild(grid);
    frag.appendChild(group);
  });

  wrap.textContent = '';
  wrap.appendChild(frag);
  $('#modelsEmpty').hidden = total > 0 || state.keys.length > 0;
}

function safeAttSrc(a) {
  const u = String(a.dataUrl || '');
  if (a.kind === 'image' && /^data:image\/(png|jpeg|webp|gif);base64,/.test(u)) return u;
  if (a.kind === 'audio' && /^(data:audio\/[a-z0-9.+-]+;base64,|blob:)/.test(u)) return u;
  return '';
}

function bubble(m) {
  const cls = m.role === 'user' ? 'msg user' : m.error ? 'msg err' : 'msg bot';
  const node = el('div', cls);
  node.dataset.mid = m.id || '';

  if (m.error) {
    node.appendChild(el('strong', null, 'Could not reach the model.'));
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

  if (m.hint === 'relay') {
    const box = el('div', 'hintbox');
    box.appendChild(el('div', 'hint-text', 'This provider refuses calls straight from a browser. A relay fixes it, and takes one line to set up.'));
    const b = el('button', 'hint-btn', 'Use the relay');
    b.addEventListener('click', openRelaySheet);
    box.appendChild(b);
    node.appendChild(box);
  }
  if (m.status) node.appendChild(el('div', 'msg-status', m.status));
  if (m.streaming) node.classList.add('caret');

  if (m.role === 'assistant' && !m.streaming && m.text) {
    node.addEventListener('click', ev => {
      if (ev.target.closest('a')) return;               // tapping a link opens it, no copy
      if (window.getSelection && String(window.getSelection()).length) return;
      navigator.clipboard.writeText(m.text).then(() => toast('Copied'), () => toast('Could not copy'));
    });
  }
  return node;
}

function renderChatTop() {
  const conv = currentConv();
  if (conv) {
    $('#tbTitle').textContent = conv.modelName;
    const k = keyById(conv.keyId);
    $('#tbSub').textContent = k ? k.name : '';
  } else {
    $('#tbTitle').textContent = 'Chat';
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
  if (!conv) {
    $('#chatEmptyTitle').textContent = 'Pick a model';
    $('#chatEmptyText').textContent = 'Choose one on the Models screen to start a conversation.';
    $('#input').placeholder = 'Message';
    return;
  }
  const isMedia = conv.kind === 'video' || conv.kind === 'image';
  $('#chatEmptyTitle').textContent = isMedia ? 'Describe what to make' : 'Say something';
  $('#chatEmptyText').textContent = isMedia
    ? 'This model returns a file, not a conversation. A video clip can be several MB of data.'
    : 'Messages are stored only on this device. Tap a reply to copy it.';
  $('#input').placeholder = isMedia ? (conv.kind === 'video' ? 'Describe the video' : 'Describe the image') : 'Message';

  const frag = document.createDocumentFragment();
  conv.messages.forEach(m => frag.appendChild(bubble(m)));
  box.appendChild(frag);
  if (atBottom) scrollChat();
}

function updateBubble(m) {
  const old = document.querySelector('.msg[data-mid="' + m.id + '"]');
  if (!old) { renderChat(); return; }
  const atBottom = isAtBottom();
  const fresh = bubble(m);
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

function setTab(tab) {
  state.tab = tab;
  ['keys', 'models', 'chat'].forEach(t => { $('#screen-' + t).hidden = t !== tab; });
  $$('.tab').forEach(b => b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'));
  $('#backBtn').hidden = true;
  $('#refreshBtn').hidden = tab !== 'models';
  if (tab === 'keys') { $('#tbTitle').textContent = 'API'; }
  if (tab === 'models') { $('#tbTitle').textContent = 'Models'; $('#tbSub').textContent = ''; renderModels(); }
  if (tab === 'chat') { renderChat(); renderChatTop(); }
  window.scrollTo(0, 0);
}

/* ---------------- key sheet ---------------- */

function providerHost(provider) {
  const b = PROVIDERS[provider] && PROVIDERS[provider].base;
  return b ? originOf(b).replace(/^https?:\/\//, '') : '';
}

function updateDestination() {
  const provider = $('#fProvider').value;
  const raw = $('#fBase').value.trim() || PROVIDERS[provider].base;
  const box = $('#destBox');
  box.textContent = '';
  let info;
  try { info = validateBase(raw, provider); }
  catch (e) {
    box.className = 'dest bad';
    box.textContent = e.message;
    return;
  }
  box.className = 'dest' + (info.warnings.length ? ' warn' : '');
  const line = el('div', 'dest-host');
  line.appendChild(el('span', 'dest-label', 'Sends your key only to '));
  line.appendChild(el('strong', null, info.host));
  box.appendChild(line);
  if (state.relay) {
    let relayHost = state.relay;
    try { relayHost = validateRelay(state.relay).host; } catch (e) {}
    box.appendChild(el('div', 'dest-warn', 'It travels through your relay at ' + relayHost + ', which forwards it and stores nothing.'));
  }
  info.warnings.forEach(w => box.appendChild(el('div', 'dest-warn', w)));
}

function openSheet(keyId) {
  editingKeyId = keyId || null;
  const k = keyId ? keyById(keyId) : null;
  $('#sheetTitle').textContent = k ? 'Edit key' : 'Add a key';
  $('#fName').value = k ? k.name : '';
  $('#fProvider').value = k ? k.provider : 'openai';
  $('#fBase').value = k ? k.base : PROVIDERS.openai.base;
  $('#fKey').value = k ? k.key : '';
  $('#fKey').type = 'password';
  $('#revealBtn').textContent = 'show';
  $('#providerHint').textContent = PROVIDERS[$('#fProvider').value].hint;
  updateDestination();
  $('#sheetBackdrop').hidden = false;
  $('#keySheet').hidden = false;
  setTimeout(() => $('#fName').focus(), 60);
}

function openRelaySheet() {
  $('#fRelay').value = state.relay || '';
  updateRelayDest();
  $('#relayBackdrop').hidden = false;
  $('#relaySheet').hidden = false;
  setTimeout(() => $('#fRelay').focus(), 60);
}

function closeRelaySheet() {
  $('#relayBackdrop').hidden = true;
  $('#relaySheet').hidden = true;
}

function updateRelayDest() {
  const box = $('#relayDest');
  box.textContent = '';
  const raw = $('#fRelay').value.trim();
  if (!raw) { box.className = 'dest'; return; }
  try {
    const r = validateRelay(raw);
    box.className = 'dest';
    const line = el('div', 'dest-host');
    line.appendChild(el('span', 'dest-label', 'Requests will pass through '));
    line.appendChild(el('strong', null, r.host));
    box.appendChild(line);
    box.appendChild(el('div', 'dest-warn', 'The relay forwards the request and your key to the provider, and stores neither.'));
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
    toast('Relay off: requests go straight to each provider');
    return;
  }
  const raw = $('#fRelay').value.trim();
  if (!raw) { toast('Paste the relay address, or press Turn off'); return; }
  let r;
  try { r = validateRelay(raw); } catch (e) { toast(e.message, 5000); return; }
  state.relay = r.url;
  await saveNow();
  closeRelaySheet();
  renderKeys();
  toast('Relay on: ' + r.host);
}

function closeSheet() {
  $('#sheetBackdrop').hidden = true;
  $('#keySheet').hidden = true;
  editingKeyId = null;
}

async function saveKey() {
  const name = $('#fName').value.trim();
  const provider = $('#fProvider').value;
  const keyText = $('#fKey').value.trim();
  if (!name) { toast('Give the key a name'); return; }
  if (!keyText) { toast('Paste the key'); return; }

  let info;
  try { info = validateBase($('#fBase').value.trim() || PROVIDERS[provider].base, provider); }
  catch (e) { toast(e.message, 5000); return; }

  if (info.warnings.length) {
    const ok = confirm('Check the destination:\n\n' + info.host + '\n\n' + info.warnings.join('\n') + '\n\nSend your key there?');
    if (!ok) { toast('Not saved'); return; }
  }

  if (editingKeyId) {
    const k = keyById(editingKeyId);
    const originChanged = originOf(k.base) !== info.origin;
    Object.assign(k, { name, provider, base: info.url, key: keyText, status: '' });
    closeSheet();
    await save(); renderKeys();
    if (originChanged) toast('Base changed: earlier conversations stay with the old address', 4200);
    await loadModels(k);
    return;
  }
  const k = { id: uid(), name, provider, base: info.url, key: keyText, ts: Date.now(), status: '' };
  state.keys.push(k);
  await save(); renderKeys(); closeSheet();
  setTab('models');
  await loadModels(k);
}

async function deleteKey(id) {
  const k = keyById(id);
  if (!k) return;
  if (!confirm('Delete "' + k.name + '" and its conversations? This cannot be undone.')) return;
  state.keys = state.keys.filter(x => x.id !== id);
  delete state.models[id];
  Object.keys(state.chats).forEach(cid => { if (state.chats[cid].keyId === id) delete state.chats[cid]; });
  if (state.active && state.active.keyId === id) state.active = null;
  if (state.mediaJob && state.mediaJob.keyId === id) state.mediaJob = null;
  await save(); renderKeys(); renderModels(); renderChat();
}

function addManualModel(keyId) {
  const id = prompt('Model id from the provider (add :image or :video at the end to tag it)');
  if (!id || !id.trim()) return;
  let name = id.trim(), kind = '';
  const m = name.match(/^(.*):(chat|image|video|audio)$/i);
  if (m) { name = m[1]; kind = m[2].toLowerCase(); }
  if (name.length > 200) { toast('That id is too long'); return; }
  const entry = state.models[keyId] || (state.models[keyId] = { ts: Date.now(), list: [] });
  if (entry.list.some(x => x.id === name)) { toast('That model is already there'); return; }
  entry.list.push({ id: name, name, kind: safeKind(kind || guessKind(name)) });
  const k = keyById(keyId);
  if (k) { k.status = 'live'; k.count = entry.list.length; }
  save(); renderKeys(); renderModels();
}

function openChat(keyId, model) {
  const key = keyById(keyId);
  if (!key) return;
  const convId = convIdFor(key, model.id);
  if (!state.chats[convId]) {
    state.chats[convId] = {
      keyId, modelId: model.id, modelName: model.name, kind: safeKind(model.kind),
      origin: originOf(key.base), provider: key.provider, messages: [], ts: Date.now()
    };
  }
  state.active = { keyId, convId, modelId: model.id };
  save();
  setTab('chat');
  $('#backBtn').hidden = false;
  $('#tbTitle').textContent = model.name;
  $('#tbSub').textContent = key.name;
  renderChat();
  $('#input').focus();
}

/* ---------------- send ---------------- */

function implFor(key, conv) {
  const kind = conv.kind || 'chat';
  if ((kind === 'video' || kind === 'image') && ['wavespeed', 'runware', 'gemini', 'byteplus'].includes(key.provider)) return chatTask;
  return PROVIDERS[key.provider].chat;
}

async function send() {
  const conv = currentConv();
  if (!conv) { toast('Pick a model first'); return; }
  if (controller) return;
  const input = $('#input');
  const text = input.value.trim();
  if (!text && !pendingAtts.length) return;

  const key = keyById(conv.keyId);
  if (!key) { toast('That key was deleted'); return; }
  if (originOf(key.base) !== conv.origin) {
    toast('This key now points somewhere else, so this conversation stays with the old address. Open the model again to start a new one.', 6000);
    return;
  }

  const userMsg = { id: uid(), role: 'user', text, atts: pendingAtts.slice(), ts: Date.now() };
  conv.messages.push(userMsg);
  const history = conv.messages.map(m => ({ role: m.role, text: m.text, atts: m.atts }));
  const reply = { id: uid(), role: 'assistant', text: '', status: '', ts: Date.now(), streaming: true };
  conv.messages.push(reply);
  pendingAtts = [];
  renderAttachStrip();
  renderChat();
  await save();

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
    if (!firstByte) { firstByte = true; input.value = ''; autoGrow(input); reply.status = ''; }
    reply.text += d;
    dirty = true;
    const node = document.querySelector('.msg[data-mid="' + reply.id + '"]');
    if (node) {
      const t = node.querySelector('.msg-text');
      if (t) t.textContent = reply.text; else updateBubble(reply);
      if (isAtBottom()) scrollChat();
    } else updateBubble(reply);
  };
  const onStatus = s => { reply.status = s; updateBubble(reply); };

  try {
    const impl = implFor(key, conv);
    await impl(key, conv.modelId, history, onDelta, signal, onStatus, conv.kind);
    reply.streaming = false;
    reply.status = '';
    if (!reply.text) {
      reply.error = true;
      reply.text = 'The provider finished without sending any text. That usually means the model id is not available to this key, or the provider wants a different request shape.';
    }
  } catch (e) {
    reply.streaming = false;
    reply.status = '';
    if (e.name === 'AbortError') {
      if (!reply.text) { reply.text = '(stopped)'; }
    } else {
      reply.error = true;
      reply.text = (e.message || String(e)) + '\n\nNothing was resent automatically.';
      if (e.corsHint) reply.hint = 'relay';
      if (!firstByte) { input.value = text; autoGrow(input); }
    }
  }
  clearInterval(persistTimer);
  controller = null;
  $('#sendBtn').hidden = false;
  $('#stopBtn').hidden = true;
  conv.ts = Date.now();
  await saveNow();
  updateBubble(reply);
}

function stop() { if (controller) controller.abort(); }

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

async function startRec() {
  if (!navigator.mediaDevices || !window.MediaRecorder) { toast('This browser cannot record audio'); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recChunks = [];
    const mime = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '';
    recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    recorder.ondataavailable = e => { if (e.data.size) recChunks.push(e.data); };
    recorder.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      const blob = new Blob(recChunks, { type: recorder.mimeType || 'audio/webm' });
      if (blob.size > 6 * 1024 * 1024) { toast('That recording is too large'); return; }
      const dataUrl = await blobToDataUrl(blob);
      pendingAtts.push({ kind: 'audio', name: 'voice note', mime: blob.type, dataUrl, b64: dataUrl.split(',')[1] });
      renderAttachStrip();
    };
    recorder.start();
    recStart = Date.now();
    $('#recStrip').hidden = false;
    $('#micBtn').classList.add('rec');
    recTimer = setInterval(() => {
      const s = Math.floor((Date.now() - recStart) / 1000);
      $('#recTime').textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
      if (s >= 60) stopRec();
    }, 500);
  } catch (e) { toast('Microphone blocked'); }
}

function stopRec() {
  if (!recorder) return;
  clearInterval(recTimer);
  $('#recStrip').hidden = true;
  $('#micBtn').classList.remove('rec');
  if (recorder.state !== 'inactive') recorder.stop();
  recorder = null;
}

function cancelRec() {
  if (!recorder) return;
  clearInterval(recTimer);
  recorder.onstop = null;
  if (recorder.state !== 'inactive') recorder.stop();
  if (recorder.stream) recorder.stream.getTracks().forEach(t => t.stop());
  recorder = null;
  $('#recStrip').hidden = true;
  $('#micBtn').classList.remove('rec');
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

let lockMode = 'unlock';

function showLock(mode, message) {
  lockMode = mode;
  locked = true;
  $('#lockScreen').hidden = false;
  $('#appShell').hidden = true;
  $('#lockTitle').textContent = mode === 'create' ? 'Set a passphrase' : 'Unlock';
  $('#lockText').textContent = mode === 'create'
    ? 'Your keys are encrypted on this device with a passphrase you choose. There is no recovery: if you forget it, you paste your keys in again.'
    : 'Enter your passphrase to open your keys.';
  $('#lockConfirm').hidden = mode !== 'create';
  $('#lockPass').value = '';
  $('#lockConfirm').value = '';
  $('#lockError').textContent = message || '';
  $('#lockBtn').textContent = mode === 'create' ? 'Create and open' : 'Unlock';
  setTimeout(() => $('#lockPass').focus(), 80);
}

function hideLock() {
  locked = false;
  $('#lockScreen').hidden = true;
  $('#appShell').hidden = false;
  bumpIdle();
}

async function doLockAction() {
  const pass = $('#lockPass').value;
  const confirmText = $('#lockConfirm').value;
  $('#lockError').textContent = '';
  if (pass.length < 8) { $('#lockError').textContent = 'Use at least 8 characters.'; return; }
  if (lockMode === 'create') {
    if (pass !== confirmText) { $('#lockError').textContent = 'The two passphrases do not match.'; return; }
    try {
      const made = await newVaultKeys(pass);
      vault = made.vault; dataKey = made.key; dataKeyRaw = made.raw; activePass = pass;
      const legacy = readLegacy();
      state = legacy || { v: SCHEMA, keys: [], models: {}, chats: {}, active: null, tab: 'keys' };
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
        $('#lockError').textContent = 'This browser would not store the encrypted data. Private mode or blocked storage usually causes it.';
        return;
      }
      if (legacy) { try { localStorage.removeItem(LS_LEGACY); } catch (e) {} }
      hideLock();
      start();
      if (legacy) toast('Moved your saved keys into the encrypted store');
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
      $('#lockError').textContent = 'That passphrase does not open this store.';
      return;
    }
    dataKey = opened.key; dataKeyRaw = opened.raw; vault = opened.vault; activePass = pass;
    try {
      state = validateState(opened.data);
    } catch (e) {
      await quarantine(rec);
      state = { v: SCHEMA, keys: [], models: {}, chats: {}, active: null, tab: 'keys' };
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
  const next = prompt('New passphrase for this device (at least 8 characters)');
  if (!next) return;
  if (next.length < 8) { toast('Use at least 8 characters'); return; }
  if (next !== prompt('Type it again')) { toast('The two do not match'); return; }
  try {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const kek = await deriveKek(next, salt, KDF_ITER);
    const kekIv = crypto.getRandomValues(new Uint8Array(12));
    const wrappedKey = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: kekIv }, kek, dataKeyRaw);
    vault = { salt, iterations: KDF_ITER, kekIv, wrappedKey };
    activePass = next;
    await saveNow();
    toast('Passphrase changed');
  } catch (e) { toast('Could not change it: ' + (e.message || e)); }
}

function lockNow() {
  locked = true;
  dataKey = null;
  try { if (dataKeyRaw) new Uint8Array(dataKeyRaw).fill(0); } catch (e) {}
  dataKeyRaw = null;
  activePass = null;
  controller = null;
  state = { v: SCHEMA, keys: [], models: {}, chats: {}, active: null, tab: 'keys' };
  if (recorder) cancelRec();
  $('#messages').textContent = '';
  $('#modelGroups').textContent = '';
  $('#keyList').textContent = '';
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
  const answer = prompt('Stored on this device: ' + r.keys + ' keys, ' + r.chats + ' conversations, about ' +
    Math.round(r.bytes / 1024) + ' KB.\n\nType a number of the oldest conversations to delete, or leave empty to cancel.');
  if (!answer) return;
  const n = parseInt(answer, 10);
  if (!n || n < 1) return;
  const removed = pruneOldestChats(n);
  await saveNow();
  renderChat();
  toast('Deleted ' + removed + ' old conversation' + (removed === 1 ? '' : 's'));
}

/* ---------------- wiring and boot ---------------- */

function wire() {
  const sel = $('#fProvider');
  if (!sel.options.length) {
    Object.entries(PROVIDERS).forEach(([id, p]) => {
      const o = document.createElement('option');
      o.value = id; o.textContent = p.label;
      sel.appendChild(o);
    });
  }
  sel.addEventListener('change', () => {
    const p = PROVIDERS[sel.value];
    $('#fBase').value = p.base;
    $('#providerHint').textContent = p.hint;
    updateDestination();
  });
  ['#fBase', '#fName'].forEach(s => $(s).addEventListener('input', updateDestination));

  $$('.tab').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
  $('#addKeyBtn').addEventListener('click', () => openSheet(null));
  $('#sheetCancel').addEventListener('click', closeSheet);
  $('#sheetBackdrop').addEventListener('click', closeSheet);
  $('#sheetSave').addEventListener('click', saveKey);
  $('#revealBtn').addEventListener('click', () => {
    const f = $('#fKey');
    f.type = f.type === 'password' ? 'text' : 'password';
    $('#revealBtn').textContent = f.type === 'password' ? 'show' : 'hide';
  });
  $('#refreshBtn').addEventListener('click', async () => {
    if (!state.keys.length) { toast('Add a key first'); return; }
    toast('Refreshing ' + state.keys.length + ' keys');
    for (const k of state.keys) await loadModels(k, true);
    toast('Models refreshed');
  });
  $('#modelSearch').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => scheduleRender(renderModels), 160);
  });
  $('#backBtn').addEventListener('click', () => setTab('models'));
  $('#sendBtn').addEventListener('click', send);
  $('#stopBtn').addEventListener('click', stop);
  $('#attachBtn').addEventListener('click', () => $('#filePicker').click());
  $('#filePicker').addEventListener('change', e => { handleFile(e.target.files[0]); e.target.value = ''; });
  $('#micBtn').addEventListener('click', () => { recorder ? stopRec() : startRec(); });
  $('#recStop').addEventListener('click', stopRec);
  $('#recCancel').addEventListener('click', cancelRec);
  $('#manageStorage').addEventListener('click', manageStorage);
  $('#relayBtn').addEventListener('click', openRelaySheet);
  $('#relayBackdrop').addEventListener('click', closeRelaySheet);
  $('#relaySave').addEventListener('click', () => saveRelay(false));
  $('#relayClear').addEventListener('click', () => saveRelay(true));
  $('#fRelay').addEventListener('input', updateRelayDest);
  $('#lockBtn').addEventListener('click', doLockAction);
  $('#lockPass').addEventListener('keydown', e => { if (e.key === 'Enter') doLockAction(); });
  $('#lockConfirm').addEventListener('keydown', e => { if (e.key === 'Enter') doLockAction(); });
  $('#lockBtn2').addEventListener('click', () => {
    if (!confirm('Lock now? You will need your passphrase to get back in.')) return;
    lockNow();
  });
  const input = $('#input');
  input.addEventListener('input', () => autoGrow(input));
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && window.innerWidth > 620) { e.preventDefault(); send(); }
  });
}

function start() {
  setTab(state.tab || 'keys');
  renderKeys();
  renderModels();
  renderChat();
  const stale = state.keys.filter(k => {
    const m = state.models[k.id];
    return !m || !m.ts || Date.now() - m.ts > 12 * 3600 * 1000;
  });
  stale.forEach(k => loadModels(k, true));
  if (state.mediaJob) {
    const conv = state.chats[state.mediaJob.convId];
    if (conv) {
      const last = conv.messages[conv.messages.length - 1];
      if (last && last.role === 'assistant' && last.streaming) {
        state.active = { keyId: conv.keyId, convId: state.mediaJob.convId, modelId: conv.modelId };
        setTab('chat');
        resumeJob(conv, last).catch(e => { last.streaming = false; last.error = true; last.text = e.message || String(e); renderChat(); });
      }
    } else {
      state.mediaJob = null;
    }
  }
}

async function boot() {
  wire();
  wireLockTimers();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  let rec = null;
  try { rec = await idbGet(DB_KEY); } catch (e) { /* IDB blocked */ }
  if (!rec) {
    const legacy = readLegacy();
    showLock('create', legacy ? 'Your saved keys were found in plain storage. Set a passphrase and they move into the encrypted store.' : '');
  } else {
    showLock('unlock');
  }
}

document.addEventListener('DOMContentLoaded', boot);
