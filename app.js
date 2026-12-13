'use strict';

/* ============================================================
   API — one client for every model key you own
   Static, no framework, no network calls except to the
   provider you configured. Keys never leave this device.
   ============================================================ */

const LS_KEY = 'api.v1.state';
const MAX_MSGS = 200;
const IMG_MAX = 900;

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
    hint: 'A key from Google AI Studio. Lists chat, image and video models, and reads them from the key itself.',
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
    hint: 'WaveSpeed key. Lists 1,000+ image and video models with their prices.',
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
    hint: 'For a provider with no list endpoint: give the base URL and type the model id yourself.',
    discover: discoverNone,
    chat: chatOpenAI
  }
};

/* ---------------- state ---------------- */

let state = { keys: [], models: {}, chats: {}, active: null, tab: 'keys' };
let controller = null;
let pendingAtts = [];
let recorder = null, recTimer = null, recStart = 0, recChunks = [];
let editingKeyId = null;

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

function load() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) state = Object.assign(state, JSON.parse(raw));
  } catch (e) { /* corrupt state, start clean */ }
  if (!Array.isArray(state.keys)) state.keys = [];
  if (!state.models) state.models = {};
  if (!state.chats) state.chats = {};
}

function save() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(state));
  } catch (e) {
    // quota: drop the oldest conversations and try once more
    const ids = Object.keys(state.chats);
    ids.slice(0, Math.ceil(ids.length / 2)).forEach(id => delete state.chats[id]);
    try { localStorage.setItem(LS_KEY, JSON.stringify(state)); }
    catch (e2) { toast('Storage is full. Delete a conversation or a key.'); }
  }
}

/* ---------------- small helpers ---------------- */

function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 3 | 8)).toString(16);
  });
}

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return Math.abs(h);
}

function hueOf(str) { return hash(str) % 360; }

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function toast(msg, ms = 2400) {
  const t = $('#toast');
  t.textContent = msg;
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
  const first = tokens[0][0];
  const last = tokens[tokens.length - 1][0];
  if (first !== last) return (first + last).toUpperCase();
  return (first + tokens[1][0]).toUpperCase();
}

let iconSeq = 0;
function iconSVG(seed, name) {
  const h = hueOf(seed);
  const h2 = (h + 44) % 360;
  const id = 'g' + (++iconSeq);
  const letters = initials(name);
  const fs = letters.length > 1 ? 15.5 : 19;
  const variant = hash(seed) % 4;
  let deco = '';
  if (variant === 0) {
    deco = `<circle cx="35" cy="9" r="15" fill="#fff" opacity=".14"/>`;
  } else if (variant === 1) {
    deco = `<path d="M-6 32 L22 46 L50 28 L50 50 L-6 50 Z" fill="#000" opacity=".13"/>`;
  } else if (variant === 2) {
    deco = `<rect x="27" y="-7" width="24" height="24" rx="7" fill="#fff" opacity=".13" transform="rotate(20 39 5)"/>`;
  } else {
    deco = `<circle cx="8" cy="40" r="17" fill="#000" opacity=".10"/>`;
  }
  return `<svg viewBox="0 0 44 44" aria-hidden="true">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${h} 78% 63%)"/>
      <stop offset="1" stop-color="hsl(${h2} 72% 47%)"/>
    </linearGradient></defs>
    <rect width="44" height="44" rx="13" fill="url(#${id})"/>
    ${deco}
    <text x="22" y="22" text-anchor="middle" dominant-baseline="central"
      font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif"
      font-size="${fs}" font-weight="800" fill="#0b0d12" opacity=".92">${esc(letters)}</text>
  </svg>`;
}

function keyById(id) { return state.keys.find(k => k.id === id); }

function shortLabel(k) {
  const map = {
    openai: 'OpenAI-compatible', gemini: 'Gemini', anthropic: 'Claude', byteplus: 'BytePlus',
    wavespeed: 'WaveSpeed', wavespeed_llm: 'WaveSpeed LLM', runware: 'Runware', custom: 'Custom'
  };
  return map[k.provider] || k.provider;
}

function convId(keyId, modelId) { return keyId + '::' + modelId; }

function currentConv() {
  if (!state.active) return null;
  return state.chats[convId(state.active.keyId, state.active.modelId)] || null;
}

/* ---------------- network helpers ---------------- */

async function jfetch(url, opts) {
  const res = await fetch(url, opts);
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch (e) { body = { raw: text }; }
  if (!res.ok) {
    const msg = (body && (body.error && (body.error.message || body.error)) ) || body.message || ('HTTP ' + res.status);
    const err = new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
    err.status = res.status;
    throw err;
  }
  return body;
}

async function sseStream(res, onEvent) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      for (const line of chunk.split('\n')) {
        if (line.startsWith('data:')) {
          const data = line.slice(5).trim();
          if (data && data !== '[DONE]') {
            try { onEvent(JSON.parse(data)); } catch (e) { /* keep-alive or partial */ }
          }
        }
      }
    }
  }
}

/* ---------------- discovery ---------------- */

function guessKind(id) {
  const s = String(id).toLowerCase();
  if (/(sora|veo|kling|seedance|hunyuan-video|wan-?2|wan2|pika|luma|video|t2v|i2v|omni-1)/.test(s)) return 'video';
  if (/(dall-e|dalle|flux|sdxl|sd3|stable-diffusion|imagen|nano-banana|image|midjourney|ideogram|recraft|z-image|photo)/.test(s)) return 'image';
  return 'chat';
}

async function discoverOpenAI(key) {
  const base = (key.base || PROVIDERS.openai.base).replace(/\/+$/, '');
  const body = await jfetch(base + '/models', { headers: { Authorization: 'Bearer ' + key.key } });
  const list = (body.data || body.models || body || []);
  return list.filter(m => m && (m.id || m.name)).map(m => {
    const id = m.id || m.name;
    let kind = guessKind(id);
    if (m.architecture && m.architecture.output_modalities && m.architecture.output_modalities.length) {
      const out = m.architecture.output_modalities;
      if (out.includes('video')) kind = 'video';
      else if (out.includes('image')) kind = 'image';
      else kind = 'chat';
    }
    return { id, name: m.name && m.name !== id ? m.name : id, kind };
  });
}

async function discoverGemini(key) {
  const base = (key.base || PROVIDERS.gemini.base).replace(/\/+$/, '');
  let out = [], page = '';
  for (let i = 0; i < 4; i++) {
    const url = base + '/models?pageSize=200' + (page ? '&pageToken=' + encodeURIComponent(page) : '');
    const body = await jfetch(url, { headers: { 'x-goog-api-key': key.key } });
    (body.models || []).forEach(m => {
      const id = String(m.name || '').replace(/^models\//, '');
      const methods = m.supportedGenerationMethods || [];
      let kind = 'chat';
      if (methods.includes('predictLongRunning') || /veo|omni-1|video/.test(id)) kind = 'video';
      else if (/-image|imagen|image-preview/.test(id)) kind = 'image';
      else if (!methods.includes('generateContent')) kind = 'other';
      out.push({ id, name: m.displayName || id, kind });
    });
    page = body.nextPageToken || '';
    if (!page) break;
  }
  return out;
}

async function discoverAnthropic(key) {
  const base = (key.base || PROVIDERS.anthropic.base).replace(/\/+$/, '');
  const body = await jfetch(base + '/v1/models?limit=100', {
    headers: {
      'x-api-key': key.key,
      'anthropic-version': '2026-10-21',
      'anthropic-dangerous-direct-browser-access': 'true'
    }
  });
  return (body.data || []).map(m => ({ id: m.id, name: m.display_name || m.id, kind: 'chat' }));
}

async function discoverByteplus(key) {
  const base = (key.base || PROVIDERS.byteplus.base).replace(/\/+$/, '');
  const body = await jfetch(base + '/models', { headers: { Authorization: 'Bearer ' + key.key } });
  return (body.data || []).map(m => {
    const d = String(m.domain || '').toLowerCase();
    let kind = 'chat';
    if (d.includes('video')) kind = 'video';
    else if (d.includes('image')) kind = 'image';
    else if (d.includes('audio')) kind = 'audio';
    else if (d.includes('embedding') || d.includes('3d')) kind = 'other';
    return { id: m.id || m.name, name: m.name || m.id, kind };
  });
}

async function discoverWaveSpeed(key) {
  const base = (key.base || PROVIDERS.wavespeed.base).replace(/\/+$/, '');
  const body = await jfetch(base + '/models', { headers: { Authorization: 'Bearer ' + key.key } });
  return (body.data || []).map(m => {
    const t = String(m.type || '').toLowerCase();
    let kind = 'chat';
    if (t.includes('video')) kind = 'video';
    else if (t.includes('image')) kind = 'image';
    else if (t.includes('audio')) kind = 'audio';
    return { id: m.model_id || m.name, name: m.model_id || m.name, kind, price: m.base_price };
  });
}

async function discoverRunware(key) {
  const base = (key.base || PROVIDERS.runware.base).replace(/\/+$/, '');
  const body = await jfetch(base, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
    body: JSON.stringify([{ taskType: 'modelSearch', taskUUID: uuid(), limit: 100, offset: 0 }])
  });
  const rows = body.data || body.results || [];
  return rows.map(m => {
    const id = m.air || m.model || m.id;
    const cat = String(m.category || m.type || '').toLowerCase();
    let kind = 'image';
    if (cat.includes('video')) kind = 'video';
    else if (cat.includes('text') || cat.includes('llm')) kind = 'chat';
    return { id, name: m.name || id, kind };
  }).filter(m => m.id);
}

async function discoverNone() { return []; }

async function loadModels(key, quiet) {
  key.status = 'loading';
  key.error = '';
  renderKeys();
  try {
    const list = await PROVIDERS[key.provider].discover(key);
    state.models[key.id] = { ts: Date.now(), list };
    key.status = 'live';
    key.count = list.length;
  } catch (e) {
    key.status = 'error';
    key.error = e.message || String(e);
    state.models[key.id] = state.models[key.id] || { ts: 0, list: [] };
  }
  save();
  renderKeys();
  renderModels();
  if (!quiet && key.status === 'live') toast(key.count + ' models from ' + key.name);
  if (!quiet && key.status === 'error') toast('Could not list: ' + key.error, 4200);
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
    if (a.kind === 'image') parts.push({ inline_data: { mime_type: a.mime, data: a.b64 } });
    else if (a.kind === 'audio') parts.push({ inline_data: { mime_type: a.mime, data: a.b64 } });
    else if (a.kind === 'text') parts.push({ text: '\n\n[file ' + a.name + ']\n' + a.text });
  });
  return parts.length ? parts : [{ text: '' }];
}

async function chatOpenAI(key, model, msgs, onDelta, signal) {
  const base = (key.base || PROVIDERS.openai.base).replace(/\/+$/, '');
  const body = {
    model,
    stream: true,
    messages: msgs.map(m => ({ role: m.role, content: buildOpenAIContent(m) }))
  };
  const res = await fetch(base + '/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal
  });
  if (!res.ok) {
    const t = await res.text();
    let msg = 'HTTP ' + res.status;
    try { const j = JSON.parse(t); msg = (j.error && (j.error.message || j.error)) || j.message || msg; } catch (e) { msg = t.slice(0, 300) || msg; }
    throw new Error(msg);
  }
  await sseStream(res, ev => {
    const ch = ev.choices && ev.choices[0];
    const d = ch && (ch.delta || ch.message);
    if (d && d.content) onDelta(typeof d.content === 'string' ? d.content : '');
    else if (ch && ch.text) onDelta(ch.text);
  });
}

async function chatGemini(key, model, msgs, onDelta, signal) {
  const base = (key.base || PROVIDERS.gemini.base).replace(/\/+$/, '');
  const body = {
    contents: msgs.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: geminiParts(m) }))
  };
  const res = await fetch(base + '/models/' + encodeURIComponent(model) + ':streamGenerateContent?alt=sse', {
    method: 'POST',
    headers: { 'x-goog-api-key': key.key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal
  });
  if (!res.ok) {
    const t = await res.text();
    let msg = 'HTTP ' + res.status;
    try { const j = JSON.parse(t); msg = (j.error && j.error.message) || msg; } catch (e) { msg = t.slice(0, 300) || msg; }
    throw new Error(msg);
  }
  await sseStream(res, ev => {
    const c = ev.candidates && ev.candidates[0];
    if (!c) return;
    (c.content && c.content.parts || []).forEach(p => { if (p.text) onDelta(p.text); });
  });
}

async function chatAnthropic(key, model, msgs, onDelta, signal) {
  const base = (key.base || PROVIDERS.anthropic.base).replace(/\/+$/, '');
  const body = {
    model,
    max_tokens: 4096,
    stream: true,
    messages: msgs.map(m => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: (m.atts || []).filter(a => a.kind === 'image').length
        ? [{ type: 'text', text: m.text || '' }].concat(
            (m.atts || []).filter(a => a.kind === 'image').map(a => ({
              type: 'image',
              source: { type: 'base64', media_type: a.mime, data: a.b64 }
            })))
        : (m.text || '')
    }))
  };
  const res = await fetch(base + '/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': key.key,
      'anthropic-version': '2026-10-21',
      'anthropic-dangerous-direct-browser-access': 'true',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body),
    signal
  });
  if (!res.ok) {
    const t = await res.text();
    let msg = 'HTTP ' + res.status;
    try { const j = JSON.parse(t); msg = (j.error && j.error.message) || msg; } catch (e) { msg = t.slice(0, 300) || msg; }
    throw new Error(msg);
  }
  await sseStream(res, ev => {
    if (ev.type === 'content_block_delta' && ev.delta && ev.delta.text) onDelta(ev.delta.text);
  });
}

/* image + video jobs: these return a link, not a chat reply */
async function chatTask(key, model, msgs, onDelta, signal, onStatus, kind) {
  const last = msgs[msgs.length - 1];
  const prompt = (last && last.text) || '';
  kind = kind || 'video';

  if (key.provider === 'wavespeed') {
    const base = (key.base || PROVIDERS.wavespeed.base).replace(/\/+$/, '');
    const sub = await jfetch(base + '/' + model, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, size: kind === 'video' ? '720*1280' : '1024*1024' }),
      signal
    });
    const id = sub.data && (sub.data.id || sub.data.taskId);
    if (!id) throw new Error('No task id in the response');
    const url = (sub.data.urls && sub.data.urls.get) || (base + '/predictions/' + id + '/result');
    for (let i = 0; i < 140; i++) {
      await wait(3000, signal);
      onStatus && onStatus('working… ' + Math.round((i + 1) * 3) + 's');
      const r = await jfetch(url, { headers: { Authorization: 'Bearer ' + key.key }, signal });
      const d = r.data || {};
      if (d.status === 'completed') {
        const out = (d.outputs || [])[0];
        if (!out) throw new Error('Finished with no output');
        onDelta(out);
        return;
      }
      if (['failed', 'cancelled', 'timeout', 'deleted'].includes(d.status)) {
        throw new Error('Task ' + d.status + (d.error ? ': ' + d.error : ''));
      }
    }
    throw new Error('Timed out waiting for the task');
  }

  if (key.provider === 'runware') {
    const base = (key.base || PROVIDERS.runware.base).replace(/\/+$/, '');
    const task = {
      taskType: kind === 'video' ? 'videoInference' : 'imageInference',
      taskUUID: uuid(),
      model,
      positivePrompt: prompt,
      numberResults: 1,
      outputFormat: kind === 'video' ? 'MP4' : 'WEBP',
      width: 1024,
      height: kind === 'video' ? 576 : 1024
    };
    onStatus && onStatus('working…');
    const r = await jfetch(base, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify([task]),
      signal
    });
    const d = (r.data && r.data[0]) || {};
    const out = d.videoURL || d.imageURL || d.imageURLs || (d.videoURLs && d.videoURLs[0]);
    if (!out) throw new Error('No output URL in the response');
    onDelta(String(out));
    return;
  }

  if (key.provider === 'gemini') {
    const base = (key.base || PROVIDERS.gemini.base).replace(/\/+$/, '');
    const sub = await jfetch(base + '/models/' + encodeURIComponent(model) + ':predictLongRunning', {
      method: 'POST',
      headers: { 'x-goog-api-key': key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ instances: [{ prompt }], parameters: { aspectRatio: '9:16', sampleCount: 1 } }),
      signal
    });
    const name = sub.name;
    if (!name) throw new Error('No operation name in the response');
    for (let i = 0; i < 140; i++) {
      await wait(4000, signal);
      onStatus && onStatus('working… ' + Math.round((i + 1) * 4) + 's');
      const r = await jfetch(base + '/' + name, { headers: { 'x-goog-api-key': key.key }, signal });
      if (r.done) {
        const resp = r.response || {};
        const sample = ((resp.generateVideoResponse || {}).generatedSamples || (resp.predictions || []))[0] || {};
        const uri = (sample.video && sample.video.uri) || sample.videoUri || sample.uri;
        if (!uri) throw new Error('Finished with no video link');
        onDelta(uri);
        return;
      }
    }
    throw new Error('Timed out waiting for the video');
  }

  if (key.provider === 'byteplus') {
    const base = (key.base || PROVIDERS.byteplus.base).replace(/\/+$/, '');
    const sub = await jfetch(base + '/contents/generations/tasks', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, content: [{ type: 'text', text: prompt }] }),
      signal
    });
    const id = sub.id;
    if (!id) throw new Error('No task id in the response');
    for (let i = 0; i < 140; i++) {
      await wait(4000, signal);
      onStatus && onStatus('working… ' + Math.round((i + 1) * 4) + 's');
      const r = await jfetch(base + '/contents/generations/tasks/' + id, { headers: { Authorization: 'Bearer ' + key.key }, signal });
      if (r.status === 'succeeded') {
        const url = r.content && r.content.video_url;
        if (!url) throw new Error('Finished with no video link');
        onDelta(url);
        return;
      }
      if (r.status === 'failed') throw new Error('Task failed' + (r.error ? ': ' + (r.error.message || r.error) : ''));
    }
    throw new Error('Timed out waiting for the video');
  }

  throw new Error('This provider needs a model id typed by hand before it can generate');
}

function wait(ms, signal) {
  return new Promise((res, rej) => {
    const t = setTimeout(res, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); rej(new DOMException('Aborted', 'AbortError')); }, { once: true });
  });
}

/* ---------------- rendering ---------------- */

function renderKeys() {
  const list = $('#keyList');
  const empty = $('#keysEmpty');
  list.innerHTML = '';
  empty.hidden = state.keys.length > 0;
  state.keys.forEach(k => {
    const h = hueOf(k.name + k.provider);
    const models = (state.models[k.id] && state.models[k.id].list) || [];
    const status = k.status === 'live'
      ? models.length + ' models'
      : k.status === 'loading'
        ? 'loading models...'
        : k.status === 'error'
          ? 'could not load'
          : 'not loaded';
    const el = document.createElement('div');
    el.className = 'keycard';
    el.innerHTML = `
      <div class="kc-dot" style="background:linear-gradient(135deg,hsl(${h} 78% 63%),hsl(${(h + 38) % 360} 72% 47%))">${esc(initials(k.name))}</div>
      <div class="kc-body">
        <div class="kc-name">${esc(k.name)}</div>
        <div class="kc-meta">${esc(status)} · ${esc(shortLabel(k))}</div>
      </div>
      <button class="kc-act" data-edit="${k.id}" aria-label="Edit">
        <svg viewBox="0 0 24 24"><path d="M4 20h4l10-10-4-4L4 16v4z"/></svg>
      </button>
      <button class="kc-act" data-del="${k.id}" aria-label="Delete">
        <svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/></svg>
      </button>`;
    el.addEventListener('click', ev => {
      if (ev.target.closest('[data-edit]')) { openSheet(k.id); return; }
      if (ev.target.closest('[data-del]')) { deleteKey(k.id); return; }
      setTab('models');
    });
    list.appendChild(el);
  });
}

function renderModels() {
  const wrap = $('#modelGroups');
  const q = ($('#modelSearch').value || '').trim().toLowerCase();
  wrap.innerHTML = '';
  let total = 0;

  state.keys.forEach(k => {
    const entry = state.models[k.id] || { list: [] };
    const models = entry.list.filter(m => !q || m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q));
    if (q && !models.length) return;

    total += models.length;
    const g = document.createElement('div');
    g.className = 'mgroup';

    const head = document.createElement('div');
    head.className = 'mgroup-head';
    head.innerHTML = `<span class="mgroup-dot" style="background:hsl(${hueOf(k.name + k.provider)} 75% 60%)"></span>
      <span class="mgroup-name">${esc(k.name)}</span>
      <span class="mgroup-count">${models.length || ''}</span>
      <button class="mgroup-add" aria-label="Add a model by hand">+</button>`;
    head.querySelector('.mgroup-add').addEventListener('click', () => addManualModel(k.id));
    g.appendChild(head);

    if (!models.length && k.status === 'loading') {
      const p = document.createElement('div');
      p.className = 'mgroup-err';
      p.innerHTML = '<span class="spin"></span> Asking the provider what this key reaches...';
      g.appendChild(p);
      wrap.appendChild(g);
      return;
    }
    if (!models.length && k.status === 'error') {
      const p = document.createElement('div');
      p.className = 'mgroup-err';
      p.textContent = k.error || 'No models returned';
      g.appendChild(p);
    }

    const grid = document.createElement('div');
    grid.className = 'grid';
    models.forEach(m => {
      const b = document.createElement('button');
      b.className = 'tile';
      b.innerHTML = `<span class="tile-icon">${iconSVG(m.id, m.name)}</span>
        <span class="tile-name">${esc(m.name)}</span>
        <span class="tile-tags"><span class="tag ${m.kind}">${esc(m.kind)}</span></span>`;
      b.addEventListener('click', () => openChat(k.id, m));
      grid.appendChild(b);
    });

    if (!models.length) {
      const add = document.createElement('button');
      add.className = 'tile tile-add';
      add.innerHTML = `<span class="tile-icon tile-icon-add">
          <svg viewBox="0 0 44 44" aria-hidden="true"><path d="M22 14v16M14 22h16"/></svg></span>
        <span class="tile-name">Add a model by hand</span>
        <span class="tile-tags"><span class="tag">fallback</span></span>`;
      add.addEventListener('click', () => addManualModel(k.id));
      grid.appendChild(add);
    }

    g.appendChild(grid);
    wrap.appendChild(g);
  });

  $('#modelsEmpty').hidden = total > 0 || state.keys.length > 0;
}

function renderChat() {
  const box = $('#messages');
  const conv = currentConv();
  box.innerHTML = '';
  $('#chatEmpty').hidden = !!(conv && conv.messages.length);
  if (!conv) {
    $('#tbTitle').textContent = 'Chat';
    $('#tbSub').textContent = '';
    $('#chatEmptyTitle').textContent = 'Pick a model';
    $('#chatEmptyText').textContent = 'Choose one on the Models screen to start a conversation.';
    $('#input').placeholder = 'Message';
    return;
  }
  const isMedia = conv.kind === 'video' || conv.kind === 'image';
  $('#chatEmptyTitle').textContent = isMedia ? 'Describe what to make' : 'Say something';
  $('#chatEmptyText').textContent = isMedia
    ? 'This model returns a file, not a conversation. A video clip can be several MB of data.'
    : 'Your messages stay on this device. Tap a reply to copy it.';
  $('#input').placeholder = isMedia ? (conv.kind === 'video' ? 'Describe the video' : 'Describe the image') : 'Message';
  $('#tbTitle').textContent = conv.modelName;
  const key = keyById(conv.keyId);
  $('#tbSub').textContent = key ? key.name : '';
  conv.messages.forEach((m, i) => box.appendChild(bubble(m, i)));
  scrollChat();
}

function bubble(m, idx) {
  const el = document.createElement('div');
  el.className = 'msg ' + (m.role === 'user' ? 'user' : m.error ? 'err' : 'bot') + (m.streaming ? ' caret' : '');
  el.dataset.idx = idx;
  let html = '';
  if (m.error) {
    html = '<strong>Could not reach the model.</strong><br>' + esc(m.text);
  } else {
    html = linkify(m.text || '');
  }
  (m.atts || []).forEach(a => {
    if (a.kind === 'image') html += `<span class="att"><img src="${a.dataUrl}" alt="${esc(a.name || 'image')}"></span>`;
    else if (a.kind === 'audio') html += `<span class="att"><audio controls src="${a.dataUrl}"></audio></span>`;
    else if (a.kind === 'text') html += `<span class="att"><span class="fileline">${esc(a.name || 'file')} · ${a.text ? a.text.length : 0} chars</span></span>`;
  });
  if (m.streaming && !m.text) html += '<span class="spin"></span>';
  el.innerHTML = html;
  if (m.role === 'assistant' && !m.streaming && m.text) {
    el.addEventListener('click', () => {
      navigator.clipboard.writeText(m.text).then(() => toast('Copied'), () => toast('Could not copy'));
    });
  }
  return el;
}

function linkify(text) {
  const safe = esc(text);
  return safe.replace(/(https?:\/\/[^\s<]+)/g, u => `<a href="${u}" target="_blank" rel="noopener" style="color:inherit;text-decoration:underline">${u}</a>`);
}

function scrollChat() {
  const sc = $('#chatScroll');
  requestAnimationFrame(() => { sc.scrollTop = sc.scrollHeight; });
}

function updateMsg(idx) {
  const conv = currentConv();
  if (!conv) return;
  const old = $(`.msg[data-idx="${idx}"]`);
  if (old) old.replaceWith(bubble(conv.messages[idx], idx));
  scrollChat();
}

/* ---------------- actions ---------------- */

function setTab(tab) {
  state.tab = tab;
  ['keys', 'models', 'chat'].forEach(t => { $('#screen-' + t).hidden = t !== tab; });
  $$('.tab').forEach(b => b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'));
  $('#backBtn').hidden = true;
  $('#refreshBtn').hidden = tab !== 'models';
  if (tab === 'keys') { $('#tbTitle').textContent = 'API'; $('#tbSub').textContent = state.keys.length ? state.keys.length + ' keys' : ''; }
  if (tab === 'models') { $('#tbTitle').textContent = 'Models'; $('#tbSub').textContent = ''; renderModels(); }
  if (tab === 'chat') renderChat();
  window.scrollTo(0, 0);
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
  $('#providerHint').textContent = PROVIDERS[$('#fProvider').value].hint;
  $('#sheetBackdrop').hidden = false;
  $('#keySheet').hidden = false;
  setTimeout(() => $('#fName').focus(), 60);
}

function closeSheet() {
  $('#sheetBackdrop').hidden = true;
  $('#keySheet').hidden = true;
  editingKeyId = null;
}

async function saveKey() {
  const name = $('#fName').value.trim();
  const provider = $('#fProvider').value;
  const base = $('#fBase').value.trim() || PROVIDERS[provider].base;
  const key = $('#fKey').value.trim();
  if (!name) { toast('Give the key a name'); return; }
  if (!key) { toast('Paste the key'); return; }

  if (editingKeyId) {
    const k = keyById(editingKeyId);
    Object.assign(k, { name, provider, base, key, status: '' });
    closeSheet();
    save(); renderKeys();
    await loadModels(k);
    return;
  }
  const k = { id: uid(), name, provider, base, key, ts: Date.now(), status: '' };
  state.keys.push(k);
  save(); renderKeys(); closeSheet();
  setTab('models');
  await loadModels(k);
}

function deleteKey(id) {
  const k = keyById(id);
  if (!k) return;
  if (!confirm('Delete "' + k.name + '" and its conversations?')) return;
  state.keys = state.keys.filter(x => x.id !== id);
  delete state.models[id];
  Object.keys(state.chats).forEach(cid => { if (state.chats[cid].keyId === id) delete state.chats[cid]; });
  if (state.active && state.active.keyId === id) state.active = null;
  save(); renderKeys(); renderModels(); renderChat();
}

function openChat(keyId, model) {
  const cid = convId(keyId, model.id);
  if (!state.chats[cid]) {
    state.chats[cid] = { keyId, modelId: model.id, modelName: model.name, kind: model.kind, messages: [], ts: Date.now() };
  }
  state.active = { keyId, modelId: model.id };
  save();
  setTab('chat');
  $('#backBtn').hidden = false;
  $('#tbTitle').textContent = model.name;
  const key = keyById(keyId);
  $('#tbSub').textContent = key ? key.name : '';
  renderChat();
  $('#input').focus();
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

  const msg = { role: 'user', text, atts: pendingAtts.slice(), ts: Date.now() };
  conv.messages.push(msg);
  const history = conv.messages.map(m => ({ role: m.role, text: m.text, atts: m.atts }));
  pendingAtts = [];
  input.value = '';
  autoGrow(input);
  renderAttachStrip();
  save();
  renderChat();

  const reply = { role: 'assistant', text: '', ts: Date.now(), streaming: true };
  conv.messages.push(reply);
  const idx = conv.messages.length - 1;
  renderChat();

  controller = new AbortController();
  $('#sendBtn').hidden = true;
  $('#stopBtn').hidden = false;

  const onDelta = d => {
    reply.text += d;
    reply.streaming = true;
    const el = $(`.msg[data-idx="${idx}"]`);
    if (el) { el.innerHTML = linkify(reply.text); el.classList.add('caret'); scrollChat(); }
  };
  const onStatus = s => {
    reply.text = s;
    const el = $(`.msg[data-idx="${idx}"]`);
    if (el) el.innerHTML = '<span class="spin"></span> ' + esc(s);
  };

  try {
    const impl = implFor(key, conv);
    await impl(key, conv.modelId, history, onDelta, controller.signal, onStatus, conv.kind);
    reply.streaming = false;
    if (!reply.text) reply.text = '(empty reply)';
  } catch (e) {
    reply.streaming = false;
    if (e.name === 'AbortError') {
      if (!reply.text) reply.text = '(stopped)';
    } else {
      reply.error = true;
      reply.text = (e.message || String(e)) + '\n\nNothing was resent. Check the key, the base URL, or the model id.';
    }
  }
  controller = null;
  $('#sendBtn').hidden = false;
  $('#stopBtn').hidden = true;
  conv.ts = Date.now();
  if (conv.messages.length > MAX_MSGS) conv.messages.splice(0, conv.messages.length - MAX_MSGS);
  save();
  updateMsg(idx);
}

function stop() { if (controller) controller.abort(); }

function implFor(key, conv) {
  const kind = conv.kind || 'chat';
  if (kind === 'video' || kind === 'image') {
    if (['wavespeed', 'runware', 'gemini', 'byteplus'].includes(key.provider)) return chatTask;
  }
  return PROVIDERS[key.provider].chat;
}

function addManualModel(keyId) {
  const id = prompt('Model id from the provider (add :image or :video at the end to tag it)');
  if (!id || !id.trim()) return;
  let name = id.trim(), kind = '';
  const m = name.match(/^(.*):(chat|image|video)$/i);
  if (m) { name = m[1]; kind = m[2].toLowerCase(); }
  const entry = state.models[keyId] || (state.models[keyId] = { ts: Date.now(), list: [] });
  if (entry.list.some(x => x.id === name)) { toast('That model is already there'); return; }
  entry.list.push({ id: name, name, kind: kind || guessKind(name) });
  const k = keyById(keyId);
  if (k) { k.status = 'live'; k.count = entry.list.length; }
  save(); renderKeys(); renderModels();
}

/* ---------------- attachments ---------------- */

function renderAttachStrip() {
  const strip = $('#attachStrip');
  strip.innerHTML = '';
  strip.hidden = pendingAtts.length === 0;
  pendingAtts.forEach((a, i) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.innerHTML = (a.kind === 'image' ? `<img src="${a.dataUrl}" alt="">` : '') +
      `<span>${esc(a.name || a.kind)}</span><button aria-label="Remove">×</button>`;
    chip.querySelector('button').addEventListener('click', () => { pendingAtts.splice(i, 1); renderAttachStrip(); });
    strip.appendChild(chip);
  });
}

function downscale(file) {
  return new Promise(resolve => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, IMG_MAX / Math.max(img.width, img.height));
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
  if (file.type.startsWith('image/')) {
    const small = await downscale(file);
    if (!small) { toast('Could not read that image'); return; }
    pendingAtts.push({ kind: 'image', name: file.name, mime: small.mime, dataUrl: small.dataUrl, b64: small.b64 });
    renderAttachStrip();
    return;
  }
  const text = await file.text();
  pendingAtts.push({ kind: 'text', name: file.name, text: text.slice(0, 20000) });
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
  recorder.stream && recorder.stream.getTracks().forEach(t => t.stop());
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

function autoGrow(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 132) + 'px';
}

/* ---------------- wiring ---------------- */

function wire() {
  const sel = $('#fProvider');
  Object.entries(PROVIDERS).forEach(([id, p]) => {
    const o = document.createElement('option');
    o.value = id; o.textContent = p.label;
    sel.appendChild(o);
  });
  sel.addEventListener('change', () => {
    const p = PROVIDERS[sel.value];
    $('#fBase').value = p.base;
    $('#providerHint').textContent = p.hint;
  });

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
    await Promise.all(state.keys.map(k => loadModels(k, true)));
    toast('Models refreshed');
  });
  $('#modelSearch').addEventListener('input', renderModels);
  $('#backBtn').addEventListener('click', () => { setTab('models'); });
  $('#sendBtn').addEventListener('click', send);
  $('#stopBtn').addEventListener('click', stop);
  $('#attachBtn').addEventListener('click', () => $('#filePicker').click());
  $('#filePicker').addEventListener('change', e => { handleFile(e.target.files[0]); e.target.value = ''; });
  $('#micBtn').addEventListener('click', () => { recorder ? stopRec() : startRec(); });
  $('#recStop').addEventListener('click', stopRec);
  $('#recCancel').addEventListener('click', cancelRec);
  const input = $('#input');
  input.addEventListener('input', () => autoGrow(input));
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && window.innerWidth > 620) { e.preventDefault(); send(); }
  });
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); window._bip = e; });
}

function boot() {
  load();
  wire();
  setTab(state.tab || 'keys');
  renderKeys();
  renderModels();
  renderChat();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  // refresh stale model lists quietly on open
  const stale = state.keys.filter(k => {
    const m = state.models[k.id];
    return !m || !m.ts || Date.now() - m.ts > 12 * 3600 * 1000;
  });
  stale.forEach(k => loadModels(k, true));
}

document.addEventListener('DOMContentLoaded', boot);
