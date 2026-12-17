/**
 * DRAMA BOX — 앱 화면.
 * 보관함 · 북마크 · 재생목록 · 드라이브 네 탭 + 전체 재생 화면 + 미니 플레이어.
 */

import { Store } from './store.js';
import {
  DriveHub, NeedsAuth, DriveError, BASE,
  isAudio, isFolder, isImage, extractFolderId, DEFAULT_CLIENT_ID,
} from './drive.js';
import { Player } from './player.js';
import * as U from './ui.js';

const {
  $, $$, esc, icon, fmtTime, fmtStamp, fmtClock, nat, prettyName, initialOf,
  gradientFor, toast, openSheet, closeSheet, confirmSheet, setBusy, download, pickFile, safeUrl,
} = U;

const APP_VERSION = '1.0.3';

const store = new Store();
const drive = new DriveHub(store);
const playerEl = $('#player');

let player = null;
let view = 'library';
let workOpen = null;
let filterSource = 'all';
let query = '';
const bmOpen = new Set();
let bmSeeded = false;
let scanning = new Set();
const workPromises = new Map();
let seeking = false;
let closingUI = false;

/* =========================================================
   초기화
   ========================================================= */
function boot() {
  // 저장에 실패하면(용량 초과·사생활 보호 모드 등) 조용히 넘어가지 않고 알린다
  store.onSaveError = () => toast('기록을 저장하지 못했어요. 저장 공간을 확인해 주세요.', { error: true, ms: 4000 });
  applyTheme();
  document.documentElement.classList.toggle('no-art', !!store.settings.artHidden);
  document.body.classList.toggle('no-art', !!store.settings.artHidden);
  setupPlayer();
  bindGlobal();
  setView('library');
  registerSW();
  drive.restoreTokens().then(() => { if (store.sources.length) renderView({ refresh: true }); });
  handleQuery();
  setTimeout(autoSync, 500);
}

function applyTheme() {
  const theme = store.settings.theme || 'system';
  document.documentElement.dataset.theme = theme;
  const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  const meta = $('#themeColor');
  if (meta) meta.setAttribute('content', dark ? '#12141c' : '#f6f7fb');
}
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);

async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  try {
    // updateViaCache:'none' — iOS Safari가 캐시한 sw.js를 쓰지 않고 항상 새로 받게 한다
    const reg = await navigator.serviceWorker.register(BASE + 'sw.js', { scope: BASE, updateViaCache: 'none' });
    drive.swReady();
    reg.update?.().catch(() => {});
  } catch (e) { console.warn('sw', e); }
}

let saveTimer = 0;
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => store.save(), 900);
}
window.addEventListener('pagehide', () => { try { store.save(); } catch {} });

function autoSync() {
  const SIX_H = 6 * 3600 * 1000;
  for (const source of store.sources) {
    const works = store.worksOf(source.id);
    if (!works.length || Date.now() - (source.lastSync || 0) > SIX_H) {
      scanSource(source).catch(() => {});
    } else {
      scanWorksInBackground(works).catch(() => {});
    }
  }
}

/* =========================================================
   라우팅
   ========================================================= */
const TABS = ['library', 'bookmarks', 'queue', 'drive'];

function setView(next) {
  if (!TABS.includes(next)) next = 'library';
  if (workOpen) closeWorkScreen();
  view = next;
  $$('.view').forEach((el) => { el.hidden = el.dataset.view !== next; });
  $$('.tab').forEach((b) => {
    const on = b.dataset.tab === next;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  });
  $('#main').scrollTop = 0;
  renderView();
}

function renderView({ refresh = false } = {}) {
  const scroller = $('#main');
  const top = scroller.scrollTop;
  const active = document.activeElement;
  const focusId = active && active.id;
  const caret = active && active.selectionStart;
  renderTopbar();
  if (view === 'library') renderLibrary();
  else if (view === 'bookmarks') renderBookmarks();
  else if (view === 'queue') renderQueue();
  else if (view === 'drive') renderDrive();
  if (refresh) {
    scroller.scrollTop = top;
    if (focusId === 'q') {
      const q = $('#q');
      if (q) { q.focus({ preventScroll: true }); try { q.setSelectionRange(caret, caret); } catch {} }
    }
  }
  updateMini();
}

let refreshTimer = 0;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    if (workOpen) renderWorkScreen(true);
    else renderView({ refresh: true });
  }, 400);
}

function renderTopbar() {
  const counts = {
    library: () => {
      const n = store.works.length;
      const s = store.sources.length;
      return s ? `작품 ${n} · 드라이브 ${s}` : '오디오 드라마 보관함';
    },
    bookmarks: () => `${store.data.segments.length}개 구간`,
    queue: () => (player && player.current ? '재생 중' : '대기열이 비어 있어요'),
    drive: () => `${store.sources.length}개 연결`,
  };
  const titles = { library: '보관함', bookmarks: '북마크', queue: '재생목록', drive: '드라이브' };
  const busy = view === 'library' && scanning.size > 0;
  $('#topbar').innerHTML = `
    <div>
      <p class="kicker">DRAMA BOX</p>
      <h1>${titles[view]}</h1>
      <p class="sub">${counts[view]()}</p>
    </div>
    <div class="topbar-actions">
      <button class="icon-btn" data-act="settings" aria-label="설정">${icon('settings')}</button>
    </div>`;
  void busy;
}

/* =========================================================
   보관함
   ========================================================= */
function filteredWorks() {
  let list = store.works;
  if (filterSource !== 'all') list = list.filter((w) => w.sourceId === filterSource);
  const q = query.trim().toLowerCase();
  if (q) {
    list = list.filter((w) => String(w.name || '').toLowerCase().includes(q)
      || (w.tracks || []).some((t) => String(t.name || '').toLowerCase().includes(q)));
  }
  return list.sort((a, b) => (a.order || 0) - (b.order || 0) || nat(a.name, b.name));
}

function renderLibrary() {
  const el = $('#view-library');
  if (filterSource !== 'all' && !store.source(filterSource)) filterSource = 'all';
  if (!store.sources.length) {
    el.innerHTML = `
      <div class="empty centered">
        <div class="emoji">${icon('headphone')}</div>
        <h3>아직 드라이브가 없어요</h3>
        <p>오디오 드라마가 담긴 구글 드라이브 폴더를<br>연결하면 여기에 작품이 쌓여요.<br>계정 로그인 없이 공개 폴더도 돼요.</p>
        <button class="btn primary" data-act="go-drive">${icon('drive')} 드라이브 연결하기</button>
      </div>`;
    return;
  }

  const recent = recentItems();
  const chips = [
    `<button class="chip ${filterSource === 'all' ? 'on' : ''}" data-act="filter" data-id="all"><span>전체</span><span class="n">${store.works.length}</span></button>`,
    ...store.sources.map((s) => `<button class="chip ${filterSource === s.id ? 'on' : ''}" data-act="filter" data-id="${s.id}"><span>${esc(s.label)}</span><span class="n">${store.worksOf(s.id).length}</span></button>`),
  ].join('');

  el.innerHTML = `
    ${recent.length ? `
      <div class="section-head"><h2>재생 중인 작품</h2><span class="count">이어 듣기</span></div>
      <div class="recent-rail">${recent.map(recentCard).join('')}</div>` : ''}
    <div class="searchbar">
      ${icon('search')}
      <input id="q" type="search" placeholder="작품·트랙 검색" autocomplete="off" enterkeyhint="search" value="${esc(query)}" />
      ${query ? `<button class="clear" data-act="clear-q" aria-label="검색어 지우기">${icon('close')}</button>` : ''}
    </div>
    <div class="chips">${chips}</div>
    ${scanning.size ? '<div class="loading-line"><i></i></div>' : ''}
    <div class="section-head"><h2>소장 작품</h2><span class="count" id="libCount"></span></div>
    <div class="worklist" id="libList"></div>`;
  renderWorkList();
}

function recentCard({ work, track }) {
  const pos = store.position(track.id);
  const dur = track.duration || pos?.d || 0;
  const pct = dur ? Math.min(100, Math.round((pos?.t || 0) / dur * 100)) : 0;
  return `
    <button class="recent-card" data-act="resume" data-wid="${work.id}" data-tid="${track.id}">
      ${coverHTML(work)}
      <div class="rc-track">${esc(track.name)}</div>
      <div class="rc-work">${esc(work.name)}</div>
      <div class="rc-bar"><i style="width:${pct}%"></i></div>
      <div class="rc-time">${fmtTime(pos?.t || 0)}${dur ? ' / ' + fmtTime(dur) : ''}</div>
    </button>`;
}

function renderWorkList() {
  const box = $('#libList');
  if (!box) return;
  const list = filteredWorks();
  const count = $('#libCount');
  if (count) count.textContent = list.length ? `${list.length}개` : '';
  if (!list.length) {
    box.innerHTML = `
      <div class="empty" style="padding-top:26px">
        <div class="emoji">${icon('search')}</div>
        <h3>${query ? '검색 결과가 없어요' : '작품이 아직 없어요'}</h3>
        <p>${query ? '다른 이름으로 찾아보세요.' : '드라이브 폴더 안의 작품 폴더를 읽어 오는 중이거나, 폴더가 비어 있어요.'}</p>
      </div>`;
    return;
  }
  box.innerHTML = list.map(workRow).join('');
  wireImgFallbacks(box);
}

function workRow(work) {
  const source = store.source(work.sourceId);
  const n = (work.tracks || []).length;
  const pct = Math.round(store.workProgress(work) * 100);
  const scanningWork = !work.scannedAt;
  return `
    <button class="workitem" data-act="open-work" data-id="${work.id}">
      ${coverHTML(work)}
      <span class="wi-main">
        <span class="wi-title">${esc(work.name)}</span>
        <span class="wi-meta">
          ${source ? `<span class="src-tag"><span class="d"></span>${esc(source.label)}</span>` : ''}
          <span>${scanningWork ? '트랙 확인 중…' : n ? `트랙 ${n}` : '트랙 없음'}</span>
          ${pct > 0 ? `<span class="wi-pct">${pct}%</span>` : ''}
        </span>
        ${pct > 0 ? `<span class="wi-progress"><i style="width:${pct}%"></i></span>` : ''}
      </span>
      <span class="chev r">${icon('chev-left')}</span>
    </button>`;
}

function recentItems() {
  const out = [];
  for (const r of store.data.recent) {
    const work = store.work(r.workId);
    if (!work) continue;
    const track = (work.tracks || []).find((t) => t.id === r.trackId) || { id: r.trackId, name: '트랙' };
    out.push({ work, track });
    if (out.length >= 10) break;
  }
  return out;
}

/* ---------- cover ---------- */
function coverSrc(work) {
  if (!work || !work.coverId) return '';
  const source = store.source(work.sourceId);
  if (!source) return '';
  try { return safeUrl(drive.imageUrl(source, work.coverId)); } catch { return ''; }
}

function coverHTML(work, extra = '') {
  const [c1, c2] = gradientFor(work?.name || '');
  const src = coverSrc(work);
  const show = src && !store.settings.artHidden;
  return `<span class="cover ${extra}" style="--c1:${c1};--c2:${c2}">
    ${show ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" />` : ''}
    <span class="initial">${esc(initialOf(work?.name))}</span>
  </span>`;
}

function wireImgFallbacks(root) {
  $$('img', root).forEach((img) => {
    if (img.dataset.wired) return;
    img.dataset.wired = '1';
    img.addEventListener('error', () => { img.remove(); }, { once: true });
  });
}

/* =========================================================
   작품 상세
   ========================================================= */
function openWorkScreen(id) {
  const work = store.work(id);
  if (!work) return;
  workOpen = id;
  $('#workScreen').hidden = false;
  try { history.pushState({ dramabox: 'work', id }, ''); } catch {}
  renderWorkScreen();
  if (!work.scannedAt) ensureWorkTracks(work).then(() => renderWorkScreen(true)).catch(handleDriveError);
}

function closeWorkScreen(fromHistory = false) {
  workOpen = null;
  $('#workScreen').hidden = true;
  $('#workScreen').innerHTML = '';
  if (!fromHistory && history.state?.dramabox) {
    closingUI = true;
    try { history.back(); } catch {}
  }
}

function groupTracks(work) {
  const map = new Map();
  for (const t of work.tracks || []) {
    const key = t.sub || '';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(t);
  }
  return Array.from(map.entries()).map(([sub, tracks]) => ({ sub, tracks }));
}

function workMeta(work) {
  const n = (work.tracks || []).length;
  const total = (work.tracks || []).reduce((a, t) => a + (t.duration || 0), 0);
  const pct = Math.round(store.workProgress(work) * 100);
  const bits = [];
  bits.push(n ? `트랙 ${n}` : '트랙 확인 중');
  if (total) bits.push(fmtTime(total));
  if (pct) bits.push(`${pct}% 들음`);
  return bits.join(' · ');
}

function renderWorkScreen(keepScroll = false) {
  const el = $('#workScreen');
  const work = store.work(workOpen);
  if (!work) { el.hidden = true; return; }
  const source = store.source(work.sourceId);
  const scroller = el.querySelector('.ws-scroll');
  const top = keepScroll && scroller ? scroller.scrollTop : 0;
  const groups = groupTracks(work);
  let index = 0;
  const nowId = player?.current?.track?.id;

  const tracksHTML = groups.length ? groups.map((g) => {
    const rows = g.tracks.map((t) => {
      const i = index++;
      const pos = store.position(t.id);
      const dur = t.duration || pos?.d || 0;
      const ratio = dur ? Math.min(1, (pos?.t || 0) / dur) : 0;
      const done = ratio >= 0.95;
      return `
        <button class="track-row ${t.id === nowId ? 'now' : ''}" data-act="play-track" data-index="${i}">
          <span class="ti">${i + 1}</span>
          <span class="tn">
            <b>${esc(t.name)}</b>
            ${pos && pos.t > 5 && !done ? `<small>${fmtTime(pos.t)} 지점에서 멈춤</small>` : ''}
          </span>
          ${ratio > 0 && !done ? `<span class="pos"><i style="width:${ratio * 100}%"></i></span>` : ''}
          ${done ? `<span class="dur done">${icon('check')}</span>` : `<span class="dur">${dur ? fmtTime(dur) : ''}</span>`}
        </button>`;
    }).join('');
    return `
      <div class="trackgroup">
        <div class="trackgroup-head">
          <h3>${esc(g.sub || (groups.length > 1 ? '본편' : '트랙'))}</h3>
          <span class="ln"></span>
          <span class="n">${g.tracks.length}</span>
        </div>
        <div class="tracklist">${rows}</div>
      </div>`;
  }).join('') : `<div class="empty" style="padding:30px 10px">
      <div class="emoji">${icon('headphone')}</div>
      <h3>${work.scannedAt ? '오디오 파일이 없어요' : '트랙을 읽는 중…'}</h3>
      <p>${work.scannedAt ? '이 폴더에 mp3·m4a 파일이 있는지 확인해 주세요.' : '잠시만 기다려 주세요.'}</p>
    </div>`;

  const hasResume = (work.tracks || []).some((t) => {
    const p = store.position(t.id);
    const d = t.duration || p?.d || 0;
    return p && d && p.t > 5 && p.t < d - 5;
  });

  el.innerHTML = `
    <div class="ws-head">
      <button class="icon-btn" data-act="close-work" aria-label="뒤로">${icon('chev-left')}</button>
      <span class="grow"></span>
      <button class="icon-btn" data-act="work-more" aria-label="작품 메뉴">${icon('settings')}</button>
    </div>
    <div class="ws-scroll">
      <div class="ws-hero">
        ${coverHTML(work)}
        <div class="info">
          ${source ? `<span class="src-tag accent"><span class="d"></span>${esc(source.label)}</span>` : ''}
          <h1>${esc(work.name)}</h1>
          <p class="meta">${workMeta(work)}</p>
        </div>
      </div>
      <div class="ws-actions">
        <button class="btn primary" data-act="play-work">${icon('play')} 전체 재생</button>
        ${hasResume ? `<button class="btn soft" data-act="resume-work">${icon('headphone')} 이어 듣기</button>` : ''}
      </div>
      ${tracksHTML}
    </div>`;
  if (keepScroll && scroller) {
    const next = el.querySelector('.ws-scroll');
    if (next) next.scrollTop = top;
  }
  wireImgFallbacks(el);
}

/* =========================================================
   재생
   ========================================================= */
function setupPlayer() {
  player = new Player({
    audio: $('#audio'),
    resolver: {
      url: (source, track) => drive.streamUrl(source, track.id),
      blob: (source, track) => drive.blob(source, track.id),
    },
    onPosition(track, t, d) {
      store.setPosition(track.id, t, d);
      if (d && Math.abs((track.duration || 0) - d) > 0.6) track.duration = d;
      saveSoon();
    },
    onDuration(track, d) { track.duration = d; saveSoon(); },
    onNotice(msg) { toast(msg, { ms: 2800 }); },
    onRecent(item) { store.bumpRecent(item.work.id, item.track.id); if (view === 'queue') scheduleRefresh(); },
  });
  player.addEventListener('state', () => { updatePlayerUI(); updateMini(); });
  player.addEventListener('time', () => { paintTime(); });
  player.addEventListener('tick', () => { updateSleepLabel(); });
  player.addEventListener('track', () => { updatePlayerUI(); updateMini(); saveSoon(); });
  player.addEventListener('finished', () => { updatePlayerUI(); updateMini(); });
  bindPlayerControls();
}

function settingsSkip() { return Number(store.settings.skipSec) || 15; }

async function playWork(work, index = 0, { seekTo = null, ab = null, autoplay = true } = {}) {
  if (!work) return;
  if (!work.scannedAt || !(work.tracks || []).length) {
    try { await ensureWorkTracks(work); } catch (e) { handleDriveError(e); return; }
  }
  if (!(work.tracks || []).length) { toast('재생할 트랙이 없어요.', { error: true }); return; }
  const source = store.source(work.sourceId);
  if (!source) { toast('드라이브 연결을 찾을 수 없어요.', { error: true }); return; }
  const items = work.tracks.map((t) => ({ track: t, work, source, resumeAt: 0 }));
  const i = Math.max(0, Math.min(index, items.length - 1));
  if (seekTo == null) {
    const p = store.position(items[i].track.id);
    const d = items[i].track.duration || p?.d || 0;
    if (p && d && p.t > 5 && p.t < d - 5) items[i].resumeAt = p.t;
  }
  const startAt = seekTo != null ? seekTo : items[i].resumeAt;
  player.loadQueue(items, i, { autoplay, seekTo: startAt });
  if (ab) player.setAB(ab.a, ab.b);
  else player.clearAB();
  updatePlayerUI();
  openPlayer();
}

function resumeWork(work) {
  if (!work) return;
  const idx = (work.tracks || []).findIndex((t) => {
    const p = store.position(t.id);
    const d = t.duration || p?.d || 0;
    return p && d && p.t > 5 && p.t < d - 5;
  });
  playWork(work, idx >= 0 ? idx : 0);
}

function playTrackAt(work, index, opts = {}) {
  playWork(work, index, opts);
}

/* ---------- player overlay ---------- */
function playerIsOpen() { return playerEl && playerEl.classList.contains('open'); }

function openPlayer() {
  if (!playerEl || playerIsOpen()) { updateMini(); return; }
  playerEl.hidden = false;
  requestAnimationFrame(() => playerEl.classList.add('open'));
  try { history.pushState({ dramabox: 'player' }, ''); } catch {}
  updatePlayerUI();
  updateMini();
}

function closePlayer(fromHistory = false) {
  if (!playerIsOpen()) return;
  playerEl.classList.remove('open');
  setTimeout(() => { if (!playerIsOpen()) playerEl.hidden = true; }, 280);
  updateMini();
  if (!fromHistory && history.state?.dramabox === 'player') {
    closingUI = true;
    try { history.back(); } catch {}
  }
}

window.addEventListener('popstate', () => {
  if (closingUI) { closingUI = false; return; }
  if (playerIsOpen()) { closePlayer(true); return; }
  if (workOpen) { closeWorkScreen(true); }
});

function updatePlayerUI() {
  const item = player?.current;
  const sleepLabel = $('#sleepLabel');
  const repeatLabel = $('#repeatLabel');
  const speedLabel = $('#speedLabel');
  const abLabel = $('#abLabel');

  $('#backLabel').textContent = String(settingsSkip());
  $('#fwdLabel').textContent = String(settingsSkip());

  if (!item) {
    $('#npWork').textContent = '작품을 선택해 주세요';
    $('#npTrack').textContent = '—';
    $('#npSub').textContent = '';
    return;
  }
  const { work, track, source } = item;
  $('#npWork').textContent = work.name;
  $('#npTrack').textContent = track.name;
  $('#npSub').textContent = [track.sub, source?.label].filter(Boolean).join(' · ');
  $('#playerEyebrow').textContent = player.playing ? '재생 중' : '일시정지';

  /* art */
  const art = $('#art');
  const [c1, c2] = gradientFor(work.name);
  art.style.setProperty('--c1', c1);
  art.style.setProperty('--c2', c2);
  const hidden = !!store.settings.artHidden;
  const src = coverSrc(work);
  art.classList.toggle('off', hidden);
  if (src && !hidden) {
    if (art.dataset.src !== src) {
      art.innerHTML = `<img src="${esc(src)}" alt="" />`;
      art.dataset.src = src;
      wireImgFallbacks(art);
    }
  } else {
    art.innerHTML = `<span class="initial">${esc(initialOf(work.name))}</span>`;
    art.dataset.src = '';
  }
  $('#btnArt').setAttribute('aria-pressed', String(!hidden));
  $('#artLabel').textContent = hidden ? '앨범아트 OFF' : '앨범아트 ON';

  /* play button */
  $('#btnPlay').innerHTML = icon(player.playing ? 'pause' : 'play');
  $('#btnPlay').setAttribute('aria-label', player.playing ? '일시정지' : '재생');

  /* repeat */
  const repeatMap = { off: ['끔', 'repeat', false], all: ['전체', 'repeat', true], one: ['한 곡', 'repeat-one', true] };
  const [rl, ri, ron] = repeatMap[player.repeat] || repeatMap.off;
  repeatLabel.textContent = rl;
  $('#btnRepeat').classList.toggle('on', ron);
  $('#btnRepeat').querySelector('use').setAttribute('href', '#i-' + ri);

  /* speed */
  speedLabel.textContent = player.rate.toFixed(1) + 'x';

  /* ab */
  const { a, b, active } = player.ab;
  $('#aTime').textContent = a != null ? fmtTime(a) : '--:--';
  $('#bTime').textContent = b != null ? fmtTime(b) : '--:--';
  $('#abA').classList.toggle('set', a != null);
  $('#abB').classList.toggle('set', b != null);
  $('#abLoop').classList.toggle('on', !!(active && b != null));
  $('#abLoop').textContent = active && b != null ? '반복 중' : '반복 ON';
  $('#abState').textContent = b != null ? (active ? 'A↔B 반복 중' : 'A-B 준비됨') : (a != null ? 'A 지점만 지정' : '대기');
  $('#abState').classList.toggle('loop', !!(active && b != null));
  if (abLabel) abLabel.textContent = b != null ? (active ? 'A-B 켜짐' : 'A-B') : 'AB';
  $('#btnAB').classList.toggle('on', !!(active && b != null));
  $('#abHint').textContent = b != null
    ? (active ? `${fmtTime(a)} ~ ${fmtTime(b)} 구간을 반복하고 있어요.` : 'B 끝을 잡았어요. 반복 ON을 누르면 그 구간만 돌아요.')
    : 'A와 B를 잡으면 그 구간만 반복해요.';
  $('#abHint').classList.toggle('warn', b == null && a != null);

  renderSegments();
  paintTime(true);
  updateSleepLabel();
}

function updateSleepLabel() {
  const label = $('#sleepLabel');
  const btn = $('#btnSleep');
  if (!label || !btn) return;
  if (player.sleep.mode === 'min') {
    label.textContent = fmtClock(player.sleepRemaining());
    btn.classList.add('on');
  } else if (player.sleep.mode === 'track') {
    label.textContent = '트랙 끝';
    btn.classList.add('on');
  } else {
    label.textContent = '타이머';
    btn.classList.remove('on');
  }
}

let lastPaint = 0;
function paintTime(force = false) {
  const nowMs = performance.now();
  if (!force && nowMs - lastPaint < 70) return;
  lastPaint = nowMs;
  const d = player.duration || 0;
  const t = player.time || 0;
  const ratio = d ? Math.min(1, t / d) : 0;
  $('#timeNow').textContent = fmtTime(t);
  $('#timeTotal').textContent = d ? fmtTime(d) : '--:--';
  if (!seeking) $('#seekRange').value = String(Math.round(ratio * 1000));
  $('#seekFill').style.width = `${ratio * 100}%`;
  $('#seekThumb').style.left = `${ratio * 100}%`;
  const { a, b } = player.ab;
  const abEl = $('#seekAB');
  if (a != null && b != null && d) {
    const left = Math.min(100, a / d * 100);
    const width = Math.max(0.8, Math.min(100 - left, (b - a) / d * 100));
    abEl.hidden = false;
    abEl.style.left = `${left}%`;
    abEl.style.width = `${width}%`;
  } else {
    abEl.hidden = true;
  }
  updateMiniProgress(ratio);
}

function updateMiniProgress(ratio) {
  const bar = $('#miniBar');
  if (!bar) return;
  bar.style.width = `${(ratio || 0) * 100}%`;
}

function renderSegments() {
  const list = $('#segList');
  if (!list) return;
  const item = player?.current;
  if (!item) { list.innerHTML = ''; return; }
  const segs = store.segmentsForTrack(item.track.id);
  if (!segs.length) {
    list.innerHTML = `<li class="abhint" style="padding:10px 2px 4px">저장한 구간이 없어요. A·B를 잡고 <b>+ 구간 저장</b>을 눌러 보세요.</li>`;
    return;
  }
  list.innerHTML = segs.map((g) => `
    <li class="seg" data-act="seg-play" data-id="${g.id}" role="button" tabindex="0">
      <span class="st">${esc(fmtStamp(g))}</span>
      <span class="sb"><b>${esc(g.memo || '메모 없음')}</b><p>${g.b != null ? 'A↔B 무한 반복' : '이 지점으로 이동'}</p></span>
      <button class="sdel" data-act="seg-del" data-id="${g.id}" aria-label="구간 삭제">${icon('trash')}</button>
    </li>`).join('');
}

/* ---------- player controls ---------- */
function bindPlayerControls() {
  $('#btnClosePlayer').onclick = () => closePlayer();
  $('#btnPlay').onclick = () => player.toggle();
  $('#btnPrev').onclick = () => player.prev();
  $('#btnNext').onclick = () => player.next({ manual: true });
  $('#btnBack').onclick = () => player.skip(-settingsSkip());
  $('#btnFwd').onclick = () => player.skip(settingsSkip());
  $('#btnRepeat').onclick = () => player.cycleRepeat();

  $('#btnSpeed').onclick = () => openSpeedSheet();
  $('#btnAB').onclick = () => {
    if (player.ab.a == null) { player.setABPoint('a'); toast(`A 지점 ${fmtTime(player.time)}`); }
    else if (player.ab.b == null) { player.setABPoint('b'); toast(player.ab.b != null ? `B 지점 ${fmtTime(player.ab.b)}` : 'B는 A보다 뒤에 있어야 해요.', { error: player.ab.b == null }); }
    else player.toggleAB();
  };
  $('#btnMark').onclick = () => saveSegmentSheet({ a: player.time, b: null });

  $('#btnSleep').onclick = () => openSleepSheet();
  $('#btnArt').onclick = () => toggleArt();

  const range = $('#seekRange');
  range.addEventListener('input', () => {
    seeking = true;
    const d = player.duration || 0;
    const t = d * (Number(range.value) / 1000);
    $('#timeNow').textContent = fmtTime(t);
    $('#seekFill').style.width = `${Number(range.value) / 10}%`;
    $('#seekThumb').style.left = `${Number(range.value) / 10}%`;
  });
  const applySeek = () => {
    if (!seeking) return;
    const d = player.duration || 0;
    const t = d * (Number(range.value) / 1000);
    seeking = false;
    player.seek(t);
  };
  range.addEventListener('change', applySeek);
  range.addEventListener('pointerup', applySeek);
  range.addEventListener('touchend', applySeek);

  $('#abA').onclick = () => { player.setABPoint('a'); };
  $('#abB').onclick = () => { player.setABPoint('b'); };
  $('#abLoop').onclick = () => player.toggleAB();
  $('#abSave').onclick = () => saveSegmentSheet({ a: player.ab.a, b: player.ab.b });

  $('#miniBody').onclick = () => openPlayer();
  $('#miniPlay').onclick = (e) => { e.stopPropagation(); player.toggle(); };
}

function toggleArt() {
  const next = !store.settings.artHidden;
  store.setSetting('artHidden', next);
  document.documentElement.classList.toggle('no-art', next);
  document.body.classList.toggle('no-art', next);
  updatePlayerUI();
  renderView({ refresh: true });
  if (workOpen) renderWorkScreen(true);
  toast(next ? '앨범아트를 숨겼어요 (일코 모드)' : '앨범아트를 다시 보여요');
}

function updateMini() {
  const mini = $('#mini');
  if (!mini) return;
  const item = player?.current;
  const open = playerIsOpen();
  if (!item || open) { mini.hidden = true; return; }
  mini.hidden = false;
  $('#miniTrack').textContent = item.track.name;
  $('#miniWork').textContent = item.work.name;
  $('#miniTime').textContent = fmtTime(player.time);
  $('#miniPlay').innerHTML = icon(player.playing ? 'pause' : 'play');
  const [c1, c2] = gradientFor(item.work.name);
  const artEl = $('#miniArt');
  artEl.style.setProperty('--c1', c1);
  artEl.style.setProperty('--c2', c2);
  const src = coverSrc(item.work);
  if (src && !store.settings.artHidden) {
    if (artEl.dataset.src !== src) {
      artEl.innerHTML = `<img src="${esc(src)}" alt="" />`;
      artEl.dataset.src = src;
      wireImgFallbacks(artEl);
    }
  } else if (artEl.dataset.src !== '') {
    artEl.innerHTML = `<span>${esc(initialOf(item.work.name))}</span>`;
    artEl.dataset.src = '';
  }
  const d = player.duration || 0;
  updateMiniProgress(d ? player.time / d : 0);
}

/* ---------- sheets ---------- */
function openSpeedSheet() {
  const speeds = [0.8, 0.9, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2.0];
  const { el } = openSheet({
    title: '재생 속도',
    desc: '목소리 높낮이는 그대로 두고 속도만 바꿔요.',
    body: `<div class="picker" id="speedPick">${speeds.map((s) => `<button data-s="${s}" class="${Math.abs(player.rate - s) < 0.01 ? 'on' : ''}">${s.toFixed(1)}x</button>`).join('')}</div>`,
  });
  el.querySelectorAll('[data-s]').forEach((b) => {
    b.onclick = () => { player.setRate(Number(b.dataset.s)); closeSheet(); };
  });
}

function openSleepSheet() {
  const cur = player.sleep;
  const opts = [
    { k: 15, t: '15분' },
    { k: 30, t: '30분' },
    { k: 60, t: '60분' },
    { k: 'track', t: '트랙 끝' },
    { k: 'off', t: '해제' },
  ];
  const { el } = openSheet({
    title: '수면 타이머',
    desc: '정한 시간이 지나면 재생을 멈춰요.',
    body: `<div class="optlist">${opts.map((o) => {
      const on = o.k === 'off' ? !cur.mode : (o.k === 'track' ? cur.mode === 'track' : cur.mode === 'min' && cur.minutes === o.k);
      return `<button class="opt ${on ? 'on' : ''}" data-k="${o.k}">${o.t}${on ? `<span class="tick">${icon('check')}</span>` : ''}</button>`;
    }).join('')}</div>`,
  });
  el.querySelectorAll('[data-k]').forEach((b) => {
    b.onclick = () => {
      const k = b.dataset.k;
      player.setSleep(k === 'off' ? 0 : (k === 'track' ? 'track' : Number(k)));
      closeSheet();
      toast(k === 'off' ? '수면 타이머를 해제했어요' : '수면 타이머를 걸었어요');
    };
  });
}

function saveSegmentSheet({ a, b }) {
  const item = player?.current;
  if (!item) return;
  if (a == null) { toast('저장할 지점이 없어요.'); return; }
  const stamp = fmtStamp({ a, b });
  const { el } = openSheet({
    title: b != null ? '구간 저장' : '타임스탬프 저장',
    desc: `${stamp}<br>${esc(item.work.name)} · ${esc(item.track.name)}`,
    body: `<div class="field"><label for="segMemo">대사 · 메모</label>
      <textarea class="input" id="segMemo" placeholder="기억하고 싶은 대사나 장면을 적어 두세요"></textarea>
      <p class="hint">${b != null ? '저장한 구간은 탭 한 번으로 A↔B 무한 반복돼요.' : '나중에 이 지점으로 바로 이동할 수 있어요.'}</p></div>`,
    foot: `<button class="btn ghost" data-x="cancel">취소</button><button class="btn primary" data-x="save">저장</button>`,
  });
  setTimeout(() => el.querySelector('#segMemo')?.focus(), 80);
  el.querySelector('[data-x="cancel"]').onclick = () => closeSheet();
  el.querySelector('[data-x="save"]').onclick = () => {
    const memo = el.querySelector('#segMemo').value.trim();
    store.addSegment({
      workId: item.work.id, workName: item.work.name, sourceId: item.source?.id || '',
      trackId: item.track.id, trackName: item.track.name,
      a: Math.max(0, a), b: b != null ? b : null, memo,
    });
    closeSheet();
    toast('저장했어요. 북마크 탭에서 볼 수 있어요.');
    updatePlayerUI();
    if (view === 'bookmarks') renderView({ refresh: true });
  };
}

/* =========================================================
   북마크
   ========================================================= */
function renderBookmarks() {
  const el = $('#view-bookmarks');
  const segs = store.segments();
  if (!segs.length) {
    el.innerHTML = `
      <div class="empty centered">
        <div class="emoji">${icon('bookmark')}</div>
        <h3>저장한 구간이 없어요</h3>
        <p>재생 화면에서 A와 B를 잡고<br><b>+ 구간 저장</b>을 누르면<br>좋아하는 장면이 여기에 모여요.</p>
        <button class="btn primary" data-act="go-library">${icon('library')} 보관함으로</button>
      </div>`;
    return;
  }

  const groups = new Map();
  for (const g of segs) {
    if (!groups.has(g.workId)) {
      groups.set(g.workId, {
        workId: g.workId,
        workName: g.workName || store.work(g.workId)?.name || '작품',
        items: [],
      });
    }
    groups.get(g.workId).items.push(g);
  }
  if (!bmSeeded) {
    for (const key of groups.keys()) bmOpen.add(key);
    bmSeeded = true;
  }

  el.innerHTML = `<div style="height:6px"></div>` + Array.from(groups.values()).map((grp) => {
    const open = bmOpen.has(grp.workId);
    const work = store.work(grp.workId) || { id: grp.workId, name: grp.workName };
    return `
      <div class="bm-group ${open ? 'open' : ''}">
        <button class="bm-head" data-act="bm-toggle" data-id="${grp.workId}">
          ${coverHTML(work)}
          <span class="bh-main">
            <b>${esc(grp.workName)}</b>
            <small>구간 ${grp.items.length}개</small>
          </span>
          <span class="chev">${icon('chev-down')}</span>
        </button>
        <div class="bm-list">
          ${grp.items.map((g) => `
            <div class="bm-item" data-act="seg-play" data-id="${g.id}" role="button" tabindex="0">
              <span class="bm-time">${esc(fmtStamp(g))}</span>
              <span class="bm-body">
                <b>${esc(g.trackName || '트랙')}</b>
                ${g.memo ? `<p>${esc(g.memo)}</p>` : ''}
              </span>
              <button class="bm-del" data-act="seg-del" data-id="${g.id}" aria-label="구간 삭제">${icon('trash')}</button>
            </div>`).join('')}
        </div>
      </div>`;
  }).join('');
  wireImgFallbacks(el);
}

function segmentById(id) { return store.data.segments.find((g) => g.id === id) || null; }

async function playSavedSegment(seg) {
  if (!seg) return;
  let work = store.work(seg.workId);
  if (!work) {
    for (const w of store.works) {
      if ((w.tracks || []).some((t) => t.id === seg.trackId)) { work = w; break; }
    }
  }
  if (!work) {
    toast('작품 정보를 찾을 수 없어요. 드라이브를 새로고침해 주세요.', { error: true });
    return;
  }
  try { await ensureWorkTracks(work); } catch (e) { handleDriveError(e); return; }
  const idx = (work.tracks || []).findIndex((t) => t.id === seg.trackId);
  if (idx < 0) { toast('트랙을 찾을 수 없어요.', { error: true }); return; }
  await playWork(work, idx, { seekTo: seg.a, ab: seg.b != null ? { a: seg.a, b: seg.b } : null });
  if (seg.b == null) player.setAB(seg.a, null);
}

async function deleteSegment(id) {
  const seg = segmentById(id);
  if (!seg) return;
  const ok = await confirmSheet({
    title: '구간을 삭제할까요?',
    message: `${fmtStamp(seg)}${seg.memo ? ' · ' + esc(seg.memo) : ''}`,
    ok: '삭제', danger: true,
  });
  if (!ok) return;
  store.removeSegment(id);
  toast('삭제했어요');
  updatePlayerUI();
  renderView({ refresh: true });
}

/* =========================================================
   재생목록
   ========================================================= */
function renderQueue() {
  const el = $('#view-queue');
  const cur = player?.current;
  const recent = recentItems();
  if (!cur && !recent.length) {
    el.innerHTML = `
      <div class="empty centered">
        <div class="emoji">${icon('list')}</div>
        <h3>재생목록이 비어 있어요</h3>
        <p>보관함에서 작품을 열고 트랙을 누르면<br>여기에 재생 순서가 쌓여요.</p>
        <button class="btn primary" data-act="go-library">${icon('library')} 보관함으로</button>
      </div>`;
    return;
  }

  const upNext = cur ? player.queue.slice(player.index + 1) : [];
  el.innerHTML = `
    ${cur ? `
      <div class="section-head"><h2>지금 재생</h2><span class="count">${player.index + 1} / ${player.queue.length}</span></div>
      <div class="section" style="padding:0 12px 6px">
        <div class="qrow now">
          ${coverHTML(cur.work, '')}
          <span class="qmain"><b>${esc(cur.track.name)}</b><small>${esc(cur.work.name)}</small></span>
          <button class="qplay" data-act="toggle-play" aria-label="재생/일시정지">${icon(player.playing ? 'pause' : 'play')}</button>
        </div>
      </div>` : ''}
    ${upNext.length ? `
      <div class="section-head"><h2>다음 순서</h2><span class="count">${upNext.length}곡</span></div>
      <div class="section" style="padding:0 12px">
        ${upNext.map((it, i) => `
          <button class="qrow" data-act="queue-jump" data-index="${player.index + 1 + i}">
            <span class="qidx">${player.index + 2 + i}</span>
            <span class="qmain"><b>${esc(it.track.name)}</b><small>${esc(it.work.name)}</small></span>
            <span class="qtime">${it.track.duration ? fmtTime(it.track.duration) : ''}</span>
          </button>`).join('')}
      </div>` : ''}
    ${recent.length ? `
      <div class="section-head"><h2>최근 들은 작품</h2><button class="count" data-act="rec-clear">기록 지우기</button></div>
      <div class="section" style="padding:0 12px 10px">
        ${recent.map(({ work, track }) => {
          const p = store.position(track.id);
          const d = track.duration || p?.d || 0;
          const pct = d ? Math.round((p?.t || 0) / d * 100) : 0;
          return `
            <button class="qrow" data-act="resume" data-wid="${work.id}" data-tid="${track.id}">
              <span class="qidx">${pct ? pct + '%' : '•'}</span>
              <span class="qmain"><b>${esc(track.name)}</b><small>${esc(work.name)}</small></span>
              <span class="qtime">${fmtTime(p?.t || 0)}${d ? ' / ' + fmtTime(d) : ''}</span>
            </button>`;
        }).join('')}
      </div>` : ''}
  `;
  wireImgFallbacks(el);
}

/* =========================================================
   드라이브
   ========================================================= */
function renderDrive() {
  const el = $('#view-drive');
  el.innerHTML = `
    <div class="drive-note">
      <b>작품이 든 폴더를 연결하세요.</b><br>
      내 구글 계정으로 여러 개를 동시에, 또는 <span class="mini-dot">공개 링크 + API 키</span>로 로그인 없이 연결할 수 있어요.
      읽기 전용 권한만 쓰고, 폴더 ID와 토큰은 이 기기에만 저장돼요.
    </div>
    <div id="srcList"></div>
    <div class="addrow">
      <button class="btn primary" data-act="add-oauth">${icon('plus')} 계정 연결</button>
      <button class="btn" data-act="add-public">${icon('link')} 공개 폴더</button>
    </div>
    <div style="height:10px"></div>`;

  const list = $('#srcList');
  if (!store.sources.length) {
    list.innerHTML = `<div class="empty" style="padding:26px 30px 30px">
      <div class="emoji">${icon('drive')}</div>
      <h3>연결된 드라이브가 없어요</h3>
      <p>폴더 링크를 붙여넣으면 작품 목록을 읽어 와요.</p>
    </div>`;
    return;
  }

  list.innerHTML = store.sources.map((s) => {
    const works = store.worksOf(s.id);
    const last = s.lastSync ? timeAgo(s.lastSync) : '아직 동기화 전';
    const expired = s.kind === 'oauth' && !(s.token && Date.now() < s.expiresAt);
    const needKey = s.kind === 'public' && !s.apiKey;
    const badge = s.kind === 'public'
      ? (needKey ? '<span class="badge warn">API 키 필요</span>' : '<span class="badge">공개 폴더</span>')
      : `<span class="badge acct">${esc(s.email || '계정')}</span>`;
    return `
      <div class="srcitem">
        <div class="top">
          <span class="src-ico">${icon('drive')}</span>
          <span class="s-main">
            <b>${esc(s.label)}</b>
            <small>${s.kind === 'public' ? 'API 키 연결' : esc(s.email || '구글 계정')} · ${esc((s.folderId || '').slice(0, 10))}…</small>
          </span>
          ${expired ? '<span class="badge warn">재연결 필요</span>' : ''}
        </div>
        <div class="row2">
          <span class="stat">${badge} <b>${works.length}</b>개 작품 · ${last}</span>
          <span class="acts">
            <button class="icon-btn" data-act="src-refresh" data-id="${s.id}" aria-label="새로고침">${icon('refresh')}</button>
            ${s.kind === 'oauth' ? `<button class="icon-btn" data-act="src-reconnect" data-id="${s.id}" aria-label="다시 연결">${icon('link')}</button>` : ''}
            ${needKey ? `<button class="icon-btn" data-act="src-key" data-id="${s.id}" aria-label="API 키 입력">${icon('link')}</button>` : ''}
            <button class="icon-btn" data-act="src-rename" data-id="${s.id}" aria-label="이름 변경">${icon('edit')}</button>
            <button class="icon-btn" data-act="src-remove" data-id="${s.id}" aria-label="연결 해제">${icon('trash')}</button>
          </span>
        </div>
      </div>`;
  }).join('');
}

function timeAgo(ts) {
  const diff = Date.now() - ts;
  if (diff < 60_000) return '방금 동기화';
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}분 전`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)}시간 전`;
  return `${Math.floor(diff / 86400_000)}일 전`;
}

/* ---------- connect ---------- */
function addSourceSheet(prefill = {}) {
  const hasKey = !!prefill.apiKey;
  const editId = prefill.editId || '';
  let kind = prefill.kind || (hasKey ? 'public' : 'oauth');
  const { el } = openSheet({
    title: editId ? 'API 키 입력' : '드라이브 연결',
    desc: editId
      ? '백업에서 복원한 공개 폴더예요. 읽으려면 Google API 키를 다시 넣어 주세요.'
      : '오디오 드라마가 든 폴더를 연결해요. 폴더 링크를 그대로 붙여넣어도 돼요.',
    body: `
      ${editId ? '' : `<div class="seg-tabs" id="kindTabs" style="margin-bottom:14px">
        <button data-kind="oauth" class="${kind === 'oauth' ? 'on' : ''}">내 Google 계정</button>
        <button data-kind="public" class="${kind === 'public' ? 'on' : ''}">공개 폴더 · API 키</button>
      </div>`}
      <div class="field">
        <label for="srcLabel">이름</label>
        <input class="input" id="srcLabel" placeholder="예: 유실 시리즈" value="${esc(prefill.label || '')}" />
      </div>
      <div class="field">
        <label for="srcFolder">폴더 링크 또는 ID</label>
        <input class="input" id="srcFolder" placeholder="https://drive.google.com/drive/folders/…" value="${esc(prefill.folderId || '')}" autocapitalize="off" spellcheck="false" ${editId ? 'readonly' : ''} />
      </div>
      <div class="field" id="keyField" ${kind === 'public' ? '' : 'hidden'}>
        <label for="srcKey">Google API 키</label>
        <input class="input" id="srcKey" placeholder="AIza…" value="${esc(prefill.apiKey || '')}" autocomplete="off" spellcheck="false" />
        <p class="hint">링크 공유된 폴더를 로그인 없이 읽을 때 써요. Google Cloud 콘솔에서 Drive API 키를 만들 수 있어요.</p>
      </div>
      <p class="hint" id="connHint">${kind === 'public' ? '공개 링크로 공유된 폴더만 읽을 수 있어요.' : '계정 연결은 읽기 전용(drive.readonly) 권한만 요청해요.'}</p>
    `,
    foot: `<button class="btn ghost" data-x="cancel">취소</button><button class="btn primary" data-x="add">${editId ? '저장' : '연결하기'}</button>`,
  });

  const labelEl = el.querySelector('#srcLabel');
  const folderEl = el.querySelector('#srcFolder');
  const keyEl = el.querySelector('#srcKey');
  const keyField = el.querySelector('#keyField');
  const hint = el.querySelector('#connHint');
  const tabs = el.querySelectorAll('[data-kind]');
  tabs.forEach((b) => {
    b.onclick = () => {
      kind = b.dataset.kind;
      tabs.forEach((x) => x.classList.toggle('on', x === b));
      keyField.hidden = kind !== 'public';
      hint.textContent = kind === 'public'
        ? '공개 링크로 공유된 폴더만 읽을 수 있어요.'
        : '계정 연결은 읽기 전용(drive.readonly) 권한만 요청해요.';
    };
  });

  const addBtn = el.querySelector('[data-x="add"]');
  el.querySelector('[data-x="cancel"]').onclick = () => closeSheet();
  addBtn.onclick = async () => {
    const folderId = extractFolderId(folderEl.value);
    const label = labelEl.value.trim();
    const apiKey = keyEl.value.trim();
    if (!folderId) { toast('폴더 링크나 ID를 확인해 주세요.', { error: true }); folderEl.focus(); return; }
    if (kind === 'public' && !apiKey) { toast('API 키를 입력해 주세요.', { error: true }); keyEl.focus(); return; }
    if (editId) {
      setBusy(addBtn, true, '키 확인 중…');
      const existing = store.source(editId);
      if (!existing) { setBusy(addBtn, false); toast('연결 정보를 찾지 못했어요.', { error: true }); return; }
      try {
        const probe = { id: editId, kind: 'public', apiKey, folderId: existing.folderId };
        await drive.listFolder(probe, existing.folderId);
        store.updateSource(editId, { apiKey, label: label || existing.label, error: '' });
        closeSheet();
        toast('키를 저장했어요. 작품을 읽어 오는 중…');
        scanSource(store.source(editId), { force: true });
      } catch (err) {
        handleDriveError(err);
        setBusy(addBtn, false);
      }
      return;
    }
    if (store.sources.some((s) => s.folderId === folderId)) {
      toast('이미 연결된 폴더예요.');
      closeSheet();
      return;
    }
    setBusy(addBtn, true, kind === 'oauth' ? '계정 확인 중…' : '폴더 확인 중…');
    try {
      await connectSource({ kind, label, folderId, apiKey });
      closeSheet();
      setView('drive');
      toast('연결했어요. 작품을 읽어 오는 중…');
    } catch (e) {
      handleDriveError(e);
      setBusy(addBtn, false);
    }
  };
  if (prefill.auto) setTimeout(() => { if (!folderEl.value) folderEl.focus(); }, 100);
}

async function connectSource({ kind, label, folderId, apiKey }) {
  if (kind === 'public') {
    const tmp = { id: 'tmp_' + Date.now(), kind: 'public', apiKey, folderId };
    const children = await drive.listFolder(tmp, folderId);
    if (!children.length) throw new DriveError('폴더가 비어 있어요. 폴더 ID를 확인해 주세요.');
    const source = store.addSource({ kind: 'public', label: label || '공개 폴더', folderId, apiKey });
    await scanSource(source);
    return source;
  }
  const acct = await drive.connectAccount();
  const source = store.addSource({
    kind: 'oauth', label: label || '내 드라이브', folderId,
    token: acct.token, expiresAt: acct.expiresAt, email: acct.email, name: acct.name,
  });
  try {
    const children = await drive.listFolder(source, folderId);
    if (!children.length) throw new DriveError('폴더가 비어 있어요. 폴더 ID를 확인해 주세요.');
  } catch (e) {
    store.removeSource(source.id);
    throw e;
  }
  drive.pushToken(source);
  await scanSource(source);
  return source;
}

/* =========================================================
   드라이브 읽기
   ========================================================= */
async function scanSource(source, { force = false } = {}) {
  if (!source || scanning.has(source.id)) return;
  scanning.add(source.id);
  if (view === 'library') renderTopbar();
  if (view === 'drive') renderDrive();
  try {
    const children = await drive.listFolder(source, source.folderId);
    const folders = children.filter(isFolder).sort((a, b) => nat(a.name, b.name));
    const keep = new Set();
    folders.forEach((f, i) => {
      const prev = store.work(f.id);
      store.upsertWork({
        id: f.id,
        sourceId: source.id,
        name: (f.name || '').trim(),
        folderId: f.id,
        order: i,
        coverId: prev?.coverId || null,
        tracks: prev?.tracks || [],
        scannedAt: force ? 0 : (prev?.scannedAt || 0),
      });
      keep.add(f.id);
    });
    store.pruneWorks(source.id, keep);
    store.updateSource(source.id, { lastSync: Date.now(), error: '' });
    store.save();
    scheduleRefresh();
    if (view === 'drive') scheduleRefresh();
    scanWorksInBackground(store.worksOf(source.id), { force }).catch(() => {});
  } catch (e) {
    store.updateSource(source.id, { error: e.message || '연결 오류' });
    store.save();
    handleDriveError(e);
    scheduleRefresh();
  } finally {
    scanning.delete(source.id);
    if (view === 'library') scheduleRefresh();
    if (view === 'drive') renderDrive();
  }
}

async function scanWorksInBackground(works, { force = false } = {}) {
  const todo = works.filter((w) => force || !w.scannedAt);
  let i = 0;
  let stop = false;
  const worker = async () => {
    while (i < todo.length && !stop) {
      const w = todo[i++];
      try {
        await ensureWorkTracks(w, { force });
        scheduleRefresh();
      } catch (e) {
        if (e instanceof NeedsAuth) { stop = true; handleDriveError(e); break; }
        console.warn('work scan failed', w?.name, e);
      }
    }
  };
  await Promise.all([worker(), worker()]);
  scheduleRefresh();
}

function ensureWorkTracks(work, { force = false } = {}) {
  if (!work) return Promise.resolve(null);
  if (work.scannedAt && !force) return Promise.resolve(work);
  if (workPromises.has(work.id)) return workPromises.get(work.id);
  const p = scanWork(work, { force }).finally(() => workPromises.delete(work.id));
  workPromises.set(work.id, p);
  return p;
}

async function scanWork(work, { force = false } = {}) {
  if (!work) return null;
  if (work.scannedAt && !force) return work;
  const source = store.source(work.sourceId);
  if (!source) throw new DriveError('드라이브 연결이 없어요.');
  const prevDur = new Map((work.tracks || []).map((t) => [t.id, t.duration]));
  const children = await drive.listFolder(source, work.folderId);
  const subs = children.filter(isFolder).sort((a, b) => nat(a.name, b.name));
  const direct = children.filter(isAudio).sort((a, b) => nat(a.name, b.name));
  let coverId = (children.find(isImage) || {}).id || null;

  const pick = (f, sub) => ({
    id: f.id,
    name: prettyName(f.name),
    sub,
    size: Number(f.size) || 0,
    duration: prevDur.get(f.id) || 0,
  });
  const tracks = direct.map((f) => pick(f, null));

  for (const sf of subs) {
    let kids = [];
    try { kids = await drive.listFolder(source, sf.id); } catch (e) { if (e instanceof NeedsAuth) throw e; }
    if (!coverId) {
      const im = kids.find(isImage);
      if (im) coverId = im.id;
    }
    kids.filter(isAudio).sort((a, b) => nat(a.name, b.name)).forEach((f) => tracks.push(pick(f, sf.name)));
  }

  store.updateWork(work.id, { tracks, scannedAt: Date.now(), folderCount: subs.length, coverId: coverId || null });
  store.save();
  return store.work(work.id);
}

function handleDriveError(e) {
  if (e instanceof NeedsAuth) { toast(e.message || '다시 연결해 주세요.', { error: true, ms: 3200 }); if (view === 'drive') renderDrive(); return; }
  if (e instanceof DriveError) { toast(e.message, { error: true, ms: 3200 }); return; }
  console.warn(e);
  toast('드라이브를 읽지 못했어요. 잠시 후 다시 시도해 주세요.', { error: true });
}

/* =========================================================
   설정
   ========================================================= */
/** 이 앱의 주소 — 해시(#/work/…)는 빼고 사이트 주소만 */
function appPageUrl() {
  return location.origin + location.pathname;
}

async function copyAppLink() {
  const url = appPageUrl();
  let ok = false;
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(url); ok = true; }
  } catch {}
  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = url;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, url.length);
      ok = document.execCommand('copy');
      ta.remove();
    } catch { ok = false; }
  }
  toast(ok ? '앱 링크를 복사했어요' : '복사하지 못했어요. 주소를 길게 눌러 복사해 주세요.', { error: !ok });
}

function openSettings() {
  const s = store.settings;
  const kb = Math.max(1, Math.round(store.usageBytes() / 1024));
  openSheet({
    title: '설정',
    body: `
      <div class="field">
        <label>화면 테마</label>
        <div class="seg-tabs" id="themeTabs">
          <button data-theme="system" class="${s.theme === 'system' ? 'on' : ''}">시스템 설정</button>
          <button data-theme="light" class="${s.theme === 'light' ? 'on' : ''}">라이트</button>
          <button data-theme="dark" class="${s.theme === 'dark' ? 'on' : ''}">다크</button>
        </div>
      </div>
      <div class="field">
        <label>건너뛰기 간격</label>
        <div class="picker" id="skipPicker">
          ${[10, 15, 30, 60].map((n) => `<button data-skip="${n}" class="${Number(s.skipSec) === n ? 'on' : ''}">${n}초</button>`).join('')}
        </div>
      </div>
      <div class="setrow">
        <div class="sl"><b>앨범아트</b><small>끄면 목록과 재생 화면에서 표지를 숨겨요</small></div>
        <div class="sr"><button class="switch ${s.artHidden ? '' : 'on'}" data-act="settings-art" aria-label="앨범아트 표시"></button></div>
      </div>
      <div class="setrow">
        <div class="sl"><b>외부 링크로 열기</b><small>사파리 같은 브라우저에서 새 창으로 열어요</small></div>
        <div class="sr"><a class="btn sm" href="${esc(safeUrl(appPageUrl()))}" target="_blank" rel="noopener noreferrer" style="text-decoration:none">열기</a></div>
      </div>
      <div class="setrow">
        <div class="sl"><b>앱 링크 복사</b><small>주소를 복사해 붙여넣어요</small></div>
        <div class="sr"><button class="btn sm" data-act="copy-link">복사</button></div>
      </div>
      <div class="setrow">
        <div class="sl"><b>백업 · 복원</b><small>북마크·구간·재생 위치를 JSON으로</small></div>
        <div class="sr" style="display:flex;gap:6px">
          <button class="btn sm" data-act="export">내보내기</button>
          <button class="btn sm" data-act="import">불러오기</button>
        </div>
      </div>
      <div class="setrow">
        <div class="sl"><b>저장 공간</b><small>이 기기에만 저장돼요 · ${kb}KB</small></div>
        <div class="sr"><button class="btn sm danger" data-act="reset">초기화</button></div>
      </div>
      <p class="hint" style="margin:14px 0 4px">DRAMA BOX ${APP_VERSION} · 기록은 서버로 보내지 않아요.<br>구글 드라이브는 읽기 전용으로만 접근해요.</p>
    `,
  });

  const el = $('#sheet');
  el.querySelectorAll('#themeTabs [data-theme]').forEach((b) => {
    b.onclick = () => {
      store.setSetting('theme', b.dataset.theme);
      el.querySelectorAll('#themeTabs [data-theme]').forEach((x) => x.classList.toggle('on', x === b));
      applyTheme();
    };
  });
  el.querySelectorAll('#skipPicker [data-skip]').forEach((b) => {
    b.onclick = () => {
      store.setSetting('skipSec', Number(b.dataset.skip));
      el.querySelectorAll('#skipPicker [data-skip]').forEach((x) => x.classList.toggle('on', x === b));
      updatePlayerUI();
      toast(`건너뛰기를 ${b.dataset.skip}초로 바꿨어요`);
    };
  });
}

async function exportBackup() {
  const data = store.exportObject();
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const text = JSON.stringify(data, null, 2);
  download(`dramabox-backup-${stamp}.json`, text);
  toast('백업 파일을 내려받았어요');
}

async function importBackup() {
  const file = await pickFile('application/json,.json');
  if (!file) return;
  let obj = null;
  try { obj = JSON.parse(await file.text()); } catch { toast('JSON 파일을 읽지 못했어요.', { error: true }); return; }
  const { el } = openSheet({
    title: '백업 불러오기',
    desc: `‘${esc(file.name)}’<br>기존 기록과 합치거나, 덮어쓸 수 있어요.`,
    body: `<div class="optlist">
        <button class="opt" data-mode="merge">합치기<span class="sub">지금 기록에 백업 내용을 더해요</span></button>
        <button class="opt" data-mode="replace">덮어쓰기<span class="sub">지금 기록을 지우고 백업으로 바꿔요</span></button>
      </div>`,
    foot: `<button class="btn ghost" data-x="cancel">취소</button>`,
  });
  el.querySelector('[data-x="cancel"]').onclick = () => closeSheet();
  el.querySelectorAll('[data-mode]').forEach((b) => {
    b.onclick = () => {
      try {
        const summary = store.importObject(obj, { merge: b.dataset.mode === 'merge' });
        applyTheme();
        document.documentElement.classList.toggle('no-art', !!store.settings.artHidden);
        document.body.classList.toggle('no-art', !!store.settings.artHidden);
        closeSheet();
        setView('library');
        toast(summary.dropped
          ? `백업을 불러왔어요 (손상된 항목 ${summary.dropped}개는 건넜어요). 드라이브를 다시 연결해 주세요.`
          : '백업을 불러왔어요. 드라이브를 다시 연결해 주세요.');
        drive.restoreTokens();
        autoSync();
      } catch (e) {
        toast(e.message || '불러오지 못했어요.', { error: true });
      }
    };
  });
}

async function resetAll() {
  const ok = await confirmSheet({
    title: '모든 기록을 지울까요?',
    message: '북마크·구간·재생 위치·드라이브 연결이 이 기기에서 사라져요. 되돌릴 수 없어요.',
    ok: '초기화', danger: true,
  });
  if (!ok) return;
  store.reset();
  closeSheet();
  applyTheme();
  setView('library');
  toast('초기화했어요');
  renderView();
}

/* =========================================================
   이벤트
   ========================================================= */
function bindGlobal() {
  $$('.tab').forEach((b) => { b.onclick = () => setView(b.dataset.tab); });

  document.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act;
    const id = t.dataset.id;

    if (act === 'seg-play') {
      if (e.target.closest('[data-act="seg-del"]')) return;
      const seg = segmentById(id);
      if (seg) playSavedSegment(seg);
      return;
    }

    if (act === 'copy-link') { copyAppLink(); return; }

    switch (act) {
      case 'settings': openSettings(); break;
      case 'go-drive': setView('drive'); break;
      case 'go-library': setView('library'); break;
      case 'open-work': openWorkScreen(id); break;
      case 'close-work': closeWorkScreen(); break;
      case 'clear-q': query = ''; renderLibrary(); $('#q')?.focus(); break;
      case 'filter': filterSource = id; renderLibrary(); break;
      case 'resume': {
        const work = store.work(t.dataset.wid);
        if (!work) break;
        const idx = (work.tracks || []).findIndex((x) => x.id === t.dataset.tid);
        playWork(work, idx >= 0 ? idx : 0);
        break;
      }
      case 'play-work': {
        const work = store.work(workOpen);
        playWork(work, 0);
        break;
      }
      case 'resume-work': {
        const work = store.work(workOpen);
        resumeWork(work);
        break;
      }
      case 'play-track': {
        const work = store.work(workOpen);
        playWork(work, Number(t.dataset.index) || 0);
        break;
      }
      case 'work-more': openWorkMenu(); break;
      case 'bm-toggle': {
        if (bmOpen.has(id)) bmOpen.delete(id); else bmOpen.add(id);
        renderView({ refresh: true });
        break;
      }
      case 'seg-del': {
        e.stopPropagation();
        deleteSegment(id);
        break;
      }
      case 'queue-jump': {
        const i = Number(t.dataset.index);
        if (player && player.queue[i]) {
          player.index = i;
          player.loadQueue(player.queue.slice(), i, { autoplay: true });
          updatePlayerUI(); openPlayer();
        }
        break;
      }
      case 'toggle-play': player.toggle(); renderView({ refresh: true }); break;
      case 'rec-clear': {
        const ok = await confirmSheet({ title: '최근 재생 기록을 지울까요?', message: '재생 위치는 그대로 남아 있어요.', ok: '지우기', danger: true });
        if (ok) { store.clearRecent(); renderView({ refresh: true }); }
        break;
      }
      case 'add-oauth': addSourceSheet({ kind: 'oauth' }); break;
      case 'add-public': addSourceSheet({ kind: 'public' }); break;
      case 'src-refresh': {
        const s = store.source(id);
        if (s) scanSource(s, { force: true });
        break;
      }
      case 'src-reconnect': {
        const s = store.source(id);
        if (!s) break;
        try {
          await drive.reconnect(s.id);
          toast('다시 연결했어요.');
          scanSource(s, { force: false });
        } catch (err) { handleDriveError(err); }
        break;
      }
      case 'src-key': {
        const s = store.source(id);
        if (s) addSourceSheet({ kind: 'public', label: s.label, folderId: s.folderId, editId: s.id });
        break;
      }
      case 'src-rename': {
        const s = store.source(id);
        if (!s) break;
        const name = await U.promptSheet({ title: '이름 변경', label: '드라이브 이름', value: s.label, ok: '저장' });
        if (name) { store.updateSource(id, { label: name }); renderView({ refresh: true }); }
        break;
      }
      case 'src-remove': {
        const s = store.source(id);
        if (!s) break;
        const ok = await confirmSheet({
          title: '연결을 해제할까요?',
          message: `‘${esc(s.label)}’의 작품 목록이 사라져요. 북마크는 남아요.`,
          ok: '해제', danger: true,
        });
        if (!ok) break;
        drive.disconnectAccount(id);
        store.removeSource(id);
        renderDrive();
        toast('연결을 해제했어요');
        break;
      }
      case 'settings-art':
        toggleArt();
        if ($('#sheet')) openSettings();
        break;
      case 'export': exportBackup(); break;
      case 'import': closeSheet(); importBackup(); break;
      case 'reset': resetAll(); break;
      default: break;
    }
  });

  document.addEventListener('input', (e) => {
    const el = e.target;
    if (el && el.id === 'q') {
      query = el.value;
      const clearBtn = el.parentElement.querySelector('.clear');
      if (query && !clearBtn) {
        el.insertAdjacentHTML('afterend', `<button class="clear" data-act="clear-q" aria-label="검색어 지우기">${icon('close')}</button>`);
      } else if (!query && clearBtn) {
        clearBtn.remove();
      }
      renderWorkList();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const row = document.activeElement?.closest('[data-act="seg-play"]');
    if (row) { e.preventDefault(); row.click(); }
  });

  window.addEventListener('hashchange', () => {});
}

function openWorkMenu() {
  const work = store.work(workOpen);
  if (!work) return;
  const source = store.source(work.sourceId);
  const { el } = openSheet({
    title: work.name,
    body: `<div class="optlist">
      <button class="opt" data-m="rescan">${icon('refresh')} 폴더 새로 읽기</button>
      ${source ? `<button class="opt" data-m="drive">${icon('drive')} 드라이브에서 열기</button>` : ''}
      <button class="opt" data-m="rename">${icon('edit')} 작품 이름 바꾸기</button>
    </div>`,
  });
  el.querySelector('[data-m="rescan"]').onclick = async () => {
    closeSheet();
    try { await scanWork(work, { force: true }); toast('새로 읽었어요'); }
    catch (e) { handleDriveError(e); }
    if (workOpen) renderWorkScreen();
    renderView({ refresh: true });
  };
  const driveBtn = el.querySelector('[data-m="drive"]');
  if (driveBtn) driveBtn.onclick = () => {
    closeSheet();
    if (!/^[A-Za-z0-9_-]{6,300}$/.test(String(work.folderId || ''))) { toast('폴더 주소를 찾지 못했어요.', { error: true }); return; }
    window.open(`https://drive.google.com/drive/folders/${encodeURIComponent(work.folderId)}`, '_blank', 'noopener');
  };
  el.querySelector('[data-m="rename"]').onclick = async () => {
    closeSheet();
    const name = await U.promptSheet({ title: '작품 이름', label: '이름', value: work.name, ok: '저장' });
    if (name) { store.updateWork(work.id, { name }); store.save(); renderWorkScreen(); renderView({ refresh: true }); }
  };
}

/* =========================================================
   ?add= 링크
   ========================================================= */
function handleQuery() {
  let p = null;
  try { p = new URLSearchParams(location.search); } catch { return; }
  const raw = p.get('add');
  if (!raw) return;
  const folderId = extractFolderId(raw);
  const label = p.get('name') || '';
  const apiKey = p.get('key') || '';
  if (folderId) {
    const existing = store.sources.find((s) => s.folderId === folderId);
    if (existing) {
      setView('drive');
      toast('이미 연결된 폴더예요.');
    } else {
      setView('drive');
      addSourceSheet({ folderId, label, apiKey, kind: apiKey ? 'public' : 'oauth', auto: true });
    }
  }
  try { history.replaceState(null, '', BASE); } catch {}
}

/* =========================================================
   시작
   ========================================================= */
boot();

window.DRAMA = {
  version: APP_VERSION,
  store, drive, player,
  openSettings, openWorkScreen, playWork, renderView, addSourceSheet,
  get view() { return view; },
  BASE, DEFAULT_CLIENT_ID,
};
