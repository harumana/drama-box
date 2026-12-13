/**
 * DRAMA BOX — 화면 공통 조각.
 */

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function icon(name, cls = '') {
  return `<svg class="${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

export function fmtTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export function fmtStamp(seg) {
  if (!seg) return '';
  const a = fmtTime(seg.a);
  return seg.b != null && seg.b > seg.a ? `${a} ~ ${fmtTime(seg.b)}` : a;
}

export function fmtClock(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });
export const nat = (a, b) => collator.compare(a || '', b || '');

export function prettyName(name) {
  return String(name || '')
    .replace(/\.(mp3|m4a|m4b|aac|flac|wav|ogg|oga|opus|wma|aiff?)$/i, '')
    .replace(/_+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function initialOf(name) {
  const clean = String(name || '').replace(/^[\s\[\(【「『"'`~*·・\-–—_:|#]+/, '');
  const first = Array.from(clean)[0] || '?';
  return /[a-zA-Z0-9]/.test(first) ? first.toUpperCase() : first;
}

const GRADS = [
  ['#7f9cff', '#a78bfa'],
  ['#f5b26b', '#f472b6'],
  ['#5ecfb1', '#4f8ef7'],
  ['#f2c14e', '#ef7a5f'],
  ['#9d7bff', '#f472b6'],
  ['#5ba8f5', '#7bd5c0'],
  ['#e08a5f', '#c56cf0'],
  ['#3d9be9', '#8b5cf6'],
  ['#84cc16', '#22b8cf'],
  ['#f43f5e', '#fb923c'],
];

export function gradientFor(key) {
  const s = String(key || '');
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) % 9973;
  return GRADS[h % GRADS.length];
}

/* ---------- toast ---------- */
let toastTimer = 0;
export function toast(msg, { error = false, ms = 2400 } = {}) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.className = 'toast show' + (error ? ' err' : '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.className = 'toast' + (error ? ' err' : '');
    setTimeout(() => { el.hidden = true; }, 250);
  }, ms);
}

/* ---------- sheet ---------- */
const layer = () => document.getElementById('modalLayer');
const sheetEl = () => document.getElementById('sheet');
let sheetStack = 0;

export function closeSheet() {
  const l = layer();
  if (!l) return;
  l.hidden = true;
  const s = sheetEl();
  if (s) s.innerHTML = '';
  sheetStack = 0;
  document.body.style.overflow = '';
  window.removeEventListener('keydown', onKey);
}
function onKey(e) { if (e.key === 'Escape') closeSheet(); }

export function openSheet({ title = '', desc = '', body = '', foot = '', onMount, dismissible = true }) {
  const l = layer();
  const s = sheetEl();
  if (!l || !s) return { close: closeSheet, el: s };
  s.innerHTML = `
    <div class="grab"></div>
    <div class="sheet-body">
      ${title ? `<h2>${esc(title)}</h2>` : ''}
      ${desc ? `<p class="desc">${desc}</p>` : ''}
      ${body}
    </div>
    ${foot ? `<div class="sheet-foot">${foot}</div>` : ''}
  `;
  l.hidden = false;
  sheetStack += 1;
  const scrim = document.getElementById('modalScrim');
  if (scrim) scrim.onclick = dismissible ? closeSheet : null;
  window.addEventListener('keydown', onKey);
  if (onMount) onMount(s);
  return { close: closeSheet, el: s };
}

export function confirmSheet({ title, message = '', ok = '확인', cancel = '취소', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; closeSheet(); resolve(v); };
    const { el } = openSheet({
      title,
      desc: message,
      body: '',
      foot: `
        <button class="btn ghost" data-x="cancel">${esc(cancel)}</button>
        <button class="btn ${danger ? 'danger' : 'primary'}" data-x="ok">${esc(ok)}</button>`,
      dismissible: true,
    });
    el.querySelector('[data-x="cancel"]').onclick = () => finish(false);
    el.querySelector('[data-x="ok"]').onclick = () => finish(true);
    // 스크림/ESC로 닫히면 취소
    const scrim = document.getElementById('modalScrim');
    const prev = scrim.onclick;
    if (scrim) scrim.onclick = () => { if (prev) prev(); finish(false); };
  });
}

export function promptSheet({ title, desc = '', label = '', value = '', placeholder = '', multiline = false, ok = '저장' }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; closeSheet(); resolve(v); };
    const input = multiline
      ? `<textarea class="input" id="promptInput" placeholder="${esc(placeholder)}">${esc(value)}</textarea>`
      : `<input class="input" id="promptInput" value="${esc(value)}" placeholder="${esc(placeholder)}" />`;
    const { el } = openSheet({
      title,
      desc,
      body: `<div class="field">${label ? `<label for="promptInput">${esc(label)}</label>` : ''}${input}</div>`,
      foot: `<button class="btn ghost" data-x="cancel">취소</button><button class="btn primary" data-x="ok">${esc(ok)}</button>`,
    });
    const field = el.querySelector('#promptInput');
    setTimeout(() => field && field.focus(), 60);
    el.querySelector('[data-x="cancel"]').onclick = () => finish(null);
    el.querySelector('[data-x="ok"]').onclick = () => finish(field.value.trim());
    const scrim = document.getElementById('modalScrim');
    if (scrim) scrim.onclick = () => finish(null);
  });
}

export function setBusy(button, busy, text) {
  if (!button) return;
  if (busy) {
    button.dataset.prev = button.innerHTML;
    button.innerHTML = `<svg class="spin"><use href="#i-refresh"/></svg>${text || '처리 중…'}`;
    button.disabled = true;
  } else {
    if (button.dataset.prev) button.innerHTML = button.dataset.prev;
    button.disabled = false;
  }
}

export function download(name, text, type = 'application/json') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function pickFile(accept = 'application/json') {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files && input.files[0] ? input.files[0] : null);
    input.click();
  });
}
