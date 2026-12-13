/**
 * DRAMA BOX — 로컬 저장소.
 * 모든 기록(북마크·구간·재생 위치·설정·드라이브 연결)은 이 기기의 localStorage에만 남는다.
 * 서버로 나가는 것은 없다.
 */

export const KEY = 'dramabox.v1';

export const DEFAULTS = () => ({
  version: 1,
  settings: {
    theme: 'system',      // system | light | dark
    skipSec: 15,          // 10 | 15 | 30 | 60
    artHidden: false,     // 일코용 — 앨범아트 숨김
  },
  sources: [],
  works: {},
  positions: {},
  recent: [],
  segments: [],
});

const clone = (v) => JSON.parse(JSON.stringify(v));

export function uid(prefix = 's') {
  try {
    if (crypto && crypto.randomUUID) return prefix + '_' + crypto.randomUUID().slice(0, 8);
  } catch {}
  return prefix + '_' + Math.random().toString(36).slice(2, 10);
}

export const now = () => Date.now();

export class Store {
  constructor() {
    this.data = this._read();
  }

  _read() {
    let raw = null;
    try { raw = localStorage.getItem(KEY); } catch {}
    const base = DEFAULTS();
    if (!raw) return base;
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch { return base; }
    if (!parsed || typeof parsed !== 'object') return base;
    const out = Object.assign(base, parsed);
    out.settings = Object.assign(DEFAULTS().settings, parsed.settings || {});
    if (!Array.isArray(out.sources)) out.sources = [];
    if (!out.works || typeof out.works !== 'object') out.works = {};
    if (!out.positions || typeof out.positions !== 'object') out.positions = {};
    if (!Array.isArray(out.recent)) out.recent = [];
    if (!Array.isArray(out.segments)) out.segments = [];
    return out;
  }

  save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.data));
      return true;
    } catch (e) {
      return false;
    }
  }

  get settings() { return this.data.settings; }
  setSetting(key, value) { this.data.settings[key] = value; this.save(); }

  /* ---------- sources ---------- */
  get sources() { return this.data.sources; }
  source(id) { return this.data.sources.find((s) => s.id === id) || null; }
  addSource(src) {
    const item = Object.assign({
      id: uid('src'),
      label: '내 드라이브',
      kind: 'oauth',
      folderId: '',
      apiKey: '',
      email: '',
      name: '',
      token: '',
      expiresAt: 0,
      addedAt: now(),
      lastSync: 0,
    }, src);
    this.data.sources.push(item);
    this.save();
    return item;
  }
  updateSource(id, patch) {
    const s = this.source(id);
    if (!s) return null;
    Object.assign(s, patch);
    this.save();
    return s;
  }
  removeSource(id) {
    this.data.sources = this.data.sources.filter((s) => s.id !== id);
    const gone = new Set(Object.values(this.data.works).filter((w) => w.sourceId === id).map((w) => w.id));
    for (const wid of gone) delete this.data.works[wid];
    this.data.segments = this.data.segments.filter((g) => !gone.has(g.workId));
    this.data.recent = this.data.recent.filter((r) => !gone.has(r.workId));
    this.save();
  }

  /* ---------- works ---------- */
  get works() { return Object.values(this.data.works); }
  work(id) { return this.data.works[id] || null; }
  worksOf(sourceId) { return this.works.filter((w) => w.sourceId === sourceId); }
  upsertWork(work) {
    const prev = this.data.works[work.id];
    this.data.works[work.id] = Object.assign({}, prev, work);
    return this.data.works[work.id];
  }
  updateWork(id, patch) {
    const w = this.data.works[id];
    if (!w) return null;
    Object.assign(w, patch);
    return w;
  }

  /* 지금 소스에 없는 작품 정리 — 기록(북마크)은 지우지 않고 이름만 남긴다 */
  pruneWorks(sourceId, keepIds) {
    let removed = 0;
    for (const w of this.works) {
      if (w.sourceId !== sourceId) continue;
      if (!keepIds.has(w.id)) { delete this.data.works[w.id]; removed += 1; }
    }
    if (removed) this.save();
    return removed;
  }

  /* ---------- positions ---------- */
  position(trackId) { return this.data.positions[trackId] || null; }
  setPosition(trackId, t, d) {
    if (!trackId) return;
    const prev = this.data.positions[trackId] || {};
    this.data.positions[trackId] = {
      t: Math.max(0, Number(t) || 0),
      d: Number(d) || prev.d || 0,
      at: now(),
    };
  }
  clearPosition(trackId) { delete this.data.positions[trackId]; }

  workProgress(work) {
    if (!work || !work.tracks || !work.tracks.length) return 0;
    let sum = 0;
    for (const tr of work.tracks) {
      const p = this.data.positions[tr.id];
      const dur = tr.duration || p?.d || 0;
      if (!p || !dur) continue;
      sum += Math.min(1, p.t / dur);
    }
    return sum / work.tracks.length;
  }

  trackListened(track, duration) {
    const p = this.data.positions[track.id];
    const dur = duration || track.duration || p?.d || 0;
    if (!p || !dur) return 0;
    return Math.min(1, p.t / dur);
  }

  /* ---------- recent ---------- */
  bumpRecent(workId, trackId) {
    const list = this.data.recent.filter((r) => !(r.workId === workId && r.trackId === trackId));
    list.unshift({ workId, trackId, at: now() });
    this.data.recent = list.slice(0, 20);
    this.save();
  }
  clearRecent() { this.data.recent = []; this.save(); }

  /* ---------- segments ---------- */
  segments() { return this.data.segments.slice().sort((a, b) => (b.at || 0) - (a.at || 0)); }
  segmentsForTrack(trackId) {
    return this.segments().filter((g) => g.trackId === trackId).sort((a, b) => a.a - b.a);
  }
  segmentsForWork(workId) {
    return this.segments().filter((g) => g.workId === workId);
  }
  addSegment(seg) {
    const item = Object.assign({ id: uid('seg'), at: now(), memo: '', b: null }, seg);
    this.data.segments.push(item);
    this.save();
    return item;
  }
  updateSegment(id, patch) {
    const g = this.data.segments.find((x) => x.id === id);
    if (!g) return null;
    Object.assign(g, patch);
    this.save();
    return g;
  }
  removeSegment(id) {
    this.data.segments = this.data.segments.filter((g) => g.id !== id);
    this.save();
  }

  /* ---------- backup ---------- */
  exportObject() {
    const copy = clone(this.data);
    // 토큰은 백업 파일에 담지 않는다 — 다시 연결하면 된다
    copy.sources = copy.sources.map(({ token, expiresAt, ...rest }) => rest);
    copy.exportedAt = new Date().toISOString();
    copy.app = 'DRAMA BOX';
    return copy;
  }

  importObject(obj, { merge = false } = {}) {
    if (!obj || typeof obj !== 'object') throw new Error('백업 파일을 읽을 수 없어요.');
    const incoming = {
      settings: obj.settings || {},
      sources: Array.isArray(obj.sources) ? obj.sources : [],
      works: obj.works && typeof obj.works === 'object' ? obj.works : {},
      positions: obj.positions && typeof obj.positions === 'object' ? obj.positions : {},
      recent: Array.isArray(obj.recent) ? obj.recent : [],
      segments: Array.isArray(obj.segments) ? obj.segments : [],
    };
    if (!incoming.sources.length && !incoming.works && !incoming.segments && !obj.settings) {
      throw new Error('DRAMA BOX 백업 파일이 아니에요.');
    }
    if (merge) {
      const have = new Set(this.data.sources.map((s) => s.id));
      for (const s of incoming.sources) {
        if (!have.has(s.id)) this.data.sources.push(Object.assign({ token: '', expiresAt: 0 }, s));
      }
      Object.assign(this.data.works, incoming.works);
      Object.assign(this.data.positions, incoming.positions);
      const segIds = new Set(this.data.segments.map((g) => g.id));
      for (const g of incoming.segments) if (!segIds.has(g.id)) this.data.segments.push(g);
      const keys = new Set(this.data.recent.map((r) => r.workId + '|' + r.trackId));
      for (const r of incoming.recent) if (!keys.has(r.workId + '|' + r.trackId)) this.data.recent.push(r);
      this.data.recent.sort((a, b) => (b.at || 0) - (a.at || 0));
    } else {
      this.data = Object.assign(DEFAULTS(), {
        version: 1,
        settings: Object.assign(DEFAULTS().settings, incoming.settings),
        sources: incoming.sources.map((s) => Object.assign({}, s, { token: '', expiresAt: 0 })),
        works: incoming.works,
        positions: incoming.positions,
        recent: incoming.recent,
        segments: incoming.segments,
      });
    }
    this.save();
  }

  reset() {
    this.data = DEFAULTS();
    this.save();
  }

  usageBytes() {
    try { return new Blob([localStorage.getItem(KEY) || '']).size; } catch { return 0; }
  }
}
