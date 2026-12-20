/* WOS battle simulator web UI. All battle maths runs in worker.js (Python engine in Pyodide). */
'use strict';

const STORAGE_KEY = 'wos-sim-webui:v1';
const TYPES = ['inf', 'lanc', 'mark'];
const TYPE_LABEL = { inf: '보병', lanc: '창병', mark: '궁병' };
const STAT_LABEL = ['공격', '방어', '살상력', '생명력'];
const SIDES = ['attacker', 'defender'];
const SIDE_LABEL = { attacker: '공격측', defender: '방어측' };
const SIDE_ICON = { attacker: '⚔', defender: '🛡' };
const MAX_RUNS = 500;
const PROFILE_PREFIX = 'profile:';   // preset <select> value for a saved profile
const profiles = window.WosProfiles.createStore(window.WosProfiles.browserStorage());

// Own simple line icons (shield, spear, bow).
const ICON = {
  inf: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.6l7.4 2.8v5.8c0 4.8-3.1 8.5-7.4 10.2-4.3-1.7-7.4-5.4-7.4-10.2V5.4z" fill="currentColor" fill-opacity=".22" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M12 6.5v11M8 10.5h8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  lanc: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 19.5L15 9" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M13.6 5.2L20 4l-1.2 6.4-2.4.6-3.4-3.4z" fill="currentColor" fill-opacity=".85" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M6.8 14.2l3 3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  mark: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3c6.5 2.6 6.5 15.4 0 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M8 3v18" stroke="currentColor" stroke-width="1"/><path d="M3.5 12h15.5m-3-3 3 3-3 3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

const $ = (sel) => document.querySelector(sel);
const fmt = (n) => Math.round(n).toLocaleString('ko-KR');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = (x) => JSON.parse(JSON.stringify(x));

// ---------------------------------------------------------------------------
// Worker bridge
// ---------------------------------------------------------------------------

// index.html loads this file with the manifest it fetched; version the worker the same way.
const workerHash = window.WOS_MANIFEST?.web?.['worker.js'];
const worker = new Worker(workerHash ? `worker.js?v=${workerHash}` : 'worker.js', { type: 'module' });
const pending = new Map();
let nextId = 0;

function callEngine(request, onProgress) {
  return new Promise((resolve) => {
    const id = ++nextId;
    pending.set(id, { resolve, onProgress });
    worker.postMessage({ id, request });
  });
}

let loadPct = 2;
let loadTicker = null;

worker.onmessage = (event) => {
  const m = event.data;
  if (m.type === 'progress') setLoad(m.pct, m.text);
  else if (m.type === 'files') $('#load-text').dataset.files = `엔진 파일 ${m.done}/${m.total}`;
  else if (m.type === 'ready') onReady(m);
  else if (m.type === 'error') onLoadError(m.error);
  else if (m.type === 'run-progress') pending.get(m.id)?.onProgress?.(m.i, m.n);
  else if (m.type === 'result') {
    const p = pending.get(m.id);
    pending.delete(m.id);
    p?.resolve({ ...m.response, ms: m.ms });
  }
};
worker.onerror = (e) => onLoadError(e.message || 'worker error');

function setLoad(pct, text) {
  loadPct = Math.max(loadPct, pct);
  const bar = $('#load-bar');
  if (bar) bar.style.width = `${loadPct}%`;
  if (text && $('#load-text')) $('#load-text').textContent = text;
  setStatus('loading', `불러오는 중 ${Math.round(loadPct)}%`);
}

// Pyodide gives no download progress, so creep forward while the runtime downloads.
loadTicker = setInterval(() => { if (loadPct < 76) setLoad(loadPct + 0.6); }, 120);

function setStatus(kind, text) {
  const s = $('#status');
  s.className = `status ${kind}`;
  s.textContent = text;
}

function onLoadError(error) {
  clearInterval(loadTicker);
  setStatus('error', '로드 실패');
  $('#report').innerHTML = `<div class="error-card"><b>전투 엔진을 불러오지 못했습니다.</b><p>${esc(error)}</p><p class="muted">인터넷 연결(jsDelivr CDN)을 확인한 뒤 새로고침하세요.</p></div>`;
  console.error('[wos-sim] engine load failed:', error);
}

// ---------------------------------------------------------------------------
// Catalog and state
// ---------------------------------------------------------------------------

let C = null;                 // catalog from web_api.catalog()
const heroByName = {};
const heroesByType = { inf: [], lanc: [], mark: [] };
const troopById = {};
const troopIdByKey = {};
let state = null;
let lastResult = null;        // { kind: 'battle' | 'many', data, view }
let busy = false;

const tierValue = (t) => `${t.boss ? 'b' : ''}${t.tier}`;
const troopKey = (type, tier, fc) => `${type}|${tier}|${String(tier).startsWith('b') ? 0 : fc}`;

function indexCatalog() {
  for (const h of C.heroes) {
    heroByName[h.name] = h;
    heroesByType[h.type].push(h);
  }
  for (const type of TYPES) {
    for (const t of C.troops[type]) {
      troopById[t.id] = { ...t, type };
      troopIdByKey[troopKey(type, tierValue(t), t.fc)] = t.id;
    }
  }
}

function emptyHeroes() {
  return { inf: { hero: '', levels: {} }, lanc: { hero: '', levels: {} }, mark: { hero: '', levels: {} } };
}

function sideFromScenario(s) {
  const heroes = emptyHeroes();
  for (const [name, levels] of Object.entries(s.heroes || {})) {
    const h = heroByName[name];
    if (!h) continue;
    heroes[h.type] = { hero: name, levels: Object.fromEntries(h.skills.map((sk) => [sk.num, levels[`skill_${sk.num}`] ?? 5])) };
  }
  const joiners = [0, 1, 2, 3].map((i) => {
    const j = (s.joiner_heroes || [])[i];
    return j && heroByName[j.hero] ? { hero: j.hero, level: j.level ?? 5 } : { hero: '', level: 5 };
  });
  const troops = Object.entries(s.troops || {}).map(([id, count]) => {
    const t = troopById[id];
    return t && { type: t.type, tier: tierValue(t), fc: t.fc, count };
  }).filter(Boolean);
  return {
    name: s.name || '',
    fighter: s.fighter || '',
    profile: '',
    stats: clone(s.stats),
    addHeroStats: !!s.add_heroes_stats,
    heroes,
    joiners,
    troops,
  };
}

function scenarioFromSide(st) {
  const heroes = {};
  for (const type of TYPES) {
    const h = st.heroes[type];
    if (!h.hero) continue;
    heroes[h.hero] = Object.fromEntries(Object.entries(h.levels).map(([num, lv]) => [`skill_${num}`, lv]));
  }
  const troops = {};
  for (const row of st.troops) {
    const id = troopIdByKey[troopKey(row.type, row.tier, row.fc)];
    if (id) troops[id] = (troops[id] || 0) + (Number(row.count) || 0);
  }
  return {
    name: st.name,
    fighter: st.fighter || null,
    stats: st.stats,
    add_heroes_stats: st.addHeroStats && !!(C.fighters[st.fighter] || {}).heroes,
    heroes,
    joiner_heroes: st.joiners.filter((j) => j.hero).map((j) => ({ hero: j.hero, level: j.level })),
    troops,
  };
}

function scenario() {
  return { attacker: scenarioFromSide(state.attacker), defender: scenarioFromSide(state.defender) };
}

function defaultState() {
  return {
    attacker: sideFromScenario(C.default_scenario.attacker),
    defender: sideFromScenario(C.default_scenario.defender),
    runs: 20,
  };
}

// Restore the last setup, dropping anything the current catalog no longer knows.
function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (!saved || !saved.attacker || !saved.defender) return defaultState();
    return { attacker: sanitizeSide(saved.attacker), defender: sanitizeSide(saved.defender), runs: clampRuns(saved.runs) };
  } catch (err) {
    console.warn('[wos-sim] ignoring saved setup:', err);
    return defaultState();
  }
}

function sanitizeSide(st) {
  const clampInt = (v, lo, hi, dflt) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : dflt);
  const side = {
    name: String(st.name || '').slice(0, 24),
    fighter: C.fighters[st.fighter] ? st.fighter : '',
    profile: typeof st.profile === 'string' ? st.profile : '',
    addHeroStats: !!st.addHeroStats,
    stats: {},
    heroes: emptyHeroes(),
    joiners: [],
    troops: [],
  };
  for (const type of TYPES) {
    const values = Array.isArray(st.stats?.[type]) ? st.stats[type] : [];
    side.stats[type] = [0, 1, 2, 3].map((k) => (Number.isFinite(Number.parseFloat(values[k])) ? Number.parseFloat(values[k]) : 0));
    const h = st.heroes?.[type];
    const hero = heroByName[h?.hero];
    if (hero && hero.type === type) {
      side.heroes[type] = { hero: hero.name, levels: Object.fromEntries(hero.skills.map((sk) => [sk.num, clampInt(h.levels?.[sk.num], 0, 5, 5)])) };
    }
  }
  // the same hero may fill several joiner slots (each joiner brings its own first skill)
  for (let i = 0; i < 4; i += 1) {
    const j = (st.joiners || [])[i];
    const ok = j && heroByName[j.hero];
    side.joiners.push(ok ? { hero: j.hero, level: clampInt(j.level, 1, 5, 5) } : { hero: '', level: 5 });
  }
  for (const r of st.troops || []) {
    if (!r || !TYPES.includes(r.type)) continue;
    const row = { type: r.type, tier: String(r.tier), fc: r.fc, count: r.count };
    normalizeTroop(row);
    side.troops.push(row);
  }
  return side;
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (err) {
      console.warn('[wos-sim] could not keep the last setup:', err);
    }
  }, 250);
}

function clampRuns(v) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(MAX_RUNS, Math.max(1, n)) : 20;
}

// ---------------------------------------------------------------------------
// Side panels
// ---------------------------------------------------------------------------

function tierOptions(type) {
  const seen = new Map();
  for (const t of C.troops[type]) seen.set(tierValue(t), t.boss ? `보스 T${t.tier}` : `T${t.tier}`);
  return [...seen.entries()];
}

function fcOptions(type, tier) {
  return C.troops[type].filter((t) => tierValue(t) === String(tier)).map((t) => t.fc);
}

function normalizeTroop(row) {
  const tiers = tierOptions(row.type).map(([v]) => v);
  if (!tiers.includes(String(row.tier))) row.tier = tiers.includes('10') ? '10' : tiers[tiers.length - 1];
  row.tier = String(row.tier);
  const fcs = fcOptions(row.type, row.tier);
  if (!fcs.includes(Number(row.fc))) row.fc = fcs.includes(0) ? 0 : fcs[0];
  row.fc = Number(row.fc);
  row.count = Math.max(0, Math.round(Number(row.count) || 0));
}

function initials(name) {
  const parts = name.split(/[-\s]/).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : name.slice(0, 2)).toUpperCase();
}

function heroSlot(st, type) {
  const h = st.heroes[type];
  const hero = heroByName[h.hero];
  const options = ['<option value="">— 없음 —</option>']
    .concat(heroesByType[type].map((x) => `<option value="${esc(x.name)}"${x.name === h.hero ? ' selected' : ''}>${esc(x.name)}</option>`));
  const skills = hero
    ? hero.skills.map((sk) => `
        <label class="lvl" title="${esc(sk.name)}"><span>S${sk.num}</span>
          <select data-f="lvl" data-t="${type}" data-s="${sk.num}" aria-label="${esc(hero.name)} 스킬 ${sk.num} (${esc(sk.name)}) 레벨">
            ${[0, 1, 2, 3, 4, 5].map((n) => `<option${n === Number(h.levels[sk.num]) ? ' selected' : ''}>${n}</option>`).join('')}
          </select></label>`).join('')
    : '<span class="slot-empty">비어 있음</span>';
  return `
    <div class="hero-slot t-${type}${hero ? ' filled' : ''}">
      <div class="slot-top">
        <div class="portrait">${hero ? esc(initials(hero.name)) : ICON[type]}</div>
        <span class="slot-type">${TYPE_LABEL[type]}</span>
      </div>
      <select class="hero-select" data-f="hero" data-t="${type}" aria-label="${TYPE_LABEL[type]} 영웅">${options.join('')}</select>
      <div class="skills">${skills}</div>
    </div>`;
}

function troopRow(row, i) {
  const boss = String(row.tier).startsWith('b');
  return `
    <div class="troop t-${row.type}">
      <span class="t-ico">${ICON[row.type]}</span>
      <select data-f="tr-type" data-i="${i}" aria-label="병종">
        ${TYPES.map((t) => `<option value="${t}"${t === row.type ? ' selected' : ''}>${TYPE_LABEL[t]}</option>`).join('')}
      </select>
      <select data-f="tr-tier" data-i="${i}" aria-label="티어">
        ${tierOptions(row.type).map(([v, label]) => `<option value="${v}"${v === String(row.tier) ? ' selected' : ''}>${label}</option>`).join('')}
      </select>
      <select data-f="tr-fc" data-i="${i}" aria-label="FC 단계"${boss ? ' disabled' : ''}>
        ${fcOptions(row.type, row.tier).map((fc) => `<option value="${fc}"${fc === Number(row.fc) ? ' selected' : ''}>${boss ? '—' : `FC${fc}`}</option>`).join('')}
      </select>
      <input type="number" min="0" step="1000" inputmode="numeric" data-f="tr-count" data-i="${i}" value="${row.count}" aria-label="병력 수">
      <button type="button" class="x" data-act="del-troop" data-i="${i}" aria-label="이 병력 줄 삭제" title="삭제">×</button>
    </div>`;
}

function joinerRow(j, i) {
  const groups = TYPES.map((type) => `<optgroup label="${TYPE_LABEL[type]}">${heroesByType[type].map((h) =>
    `<option value="${esc(h.name)}"${h.name === j.hero ? ' selected' : ''}>${esc(h.name)}</option>`).join('')}</optgroup>`).join('');
  const hero = heroByName[j.hero];
  const skill1 = hero && hero.skills.find((s) => s.num === 1);
  return `
    <div class="joiner${hero ? ` t-${hero.type}` : ''}">
      <span class="jn-idx">${i + 1}</span>
      <select data-f="jn-hero" data-i="${i}" aria-label="집결 영웅 ${i + 1}"><option value="">— 없음 —</option>${groups}</select>
      <select data-f="jn-level" data-i="${i}" aria-label="집결 영웅 ${i + 1} 1번 스킬 레벨"${hero ? '' : ' disabled'}>
        ${[1, 2, 3, 4, 5].map((n) => `<option value="${n}"${n === Number(j.level) ? ' selected' : ''}>Lv${n}</option>`).join('')}
      </select>
      <span class="jn-skill" title="${esc(skill1?.name || '')}">${esc(skill1?.name || '')}</span>
    </div>`;
}

function renderSide(side) {
  const st = state[side];
  const el = $(`#panel-${side}`);
  const total = st.troops.reduce((a, r) => a + (Number(r.count) || 0), 0);
  const fighters = Object.keys(C.fighters);
  const mine = profiles.list();
  const savedHeroes = (C.fighters[st.fighter] || {}).heroes;
  const joinerCount = st.joiners.filter((j) => j.hero).length;
  const openKey = `${side}-joiners-open`;
  const joinersOpen = sessionStorage.getItem(openKey) ? sessionStorage.getItem(openKey) === '1' : joinerCount > 0;

  el.innerHTML = `
    <header class="side-head">
      <span class="side-badge">${SIDE_ICON[side]} ${SIDE_LABEL[side]}</span>
      <input class="side-name" data-f="name" value="${esc(st.name)}" maxlength="24" aria-label="${SIDE_LABEL[side]} 이름" placeholder="이름">
      <select class="preset" data-f="preset" aria-label="내 프로필 또는 저장된 파이터 불러오기" title="내 프로필(이 브라우저) 또는 fighters_data의 저장된 스탯 불러오기">
        <option value="">직접 입력</option>
        ${mine.length ? `<optgroup label="★ 내 프로필 (이 브라우저)">${mine.map((p) =>
          `<option value="${PROFILE_PREFIX}${esc(p.id)}"${p.id === st.profile ? ' selected' : ''}>★ ${esc(p.name)}</option>`).join('')}</optgroup>` : ''}
        <optgroup label="기본 파이터 (fighters_data)">
          ${fighters.map((f) => `<option value="${esc(f)}"${f === st.fighter && !st.profile ? ' selected' : ''}>${esc(f)}</option>`).join('')}
        </optgroup>
      </select>
      <button type="button" class="btn-ghost prof-btn" data-act="profiles" title="내 프로필 저장·불러오기" aria-label="${SIDE_LABEL[side]} 내 프로필 저장·불러오기">★</button>
    </header>
    <div class="side-body">
      <section class="block">
        <h3>영웅 <small>병종마다 1명 · 스킬 레벨 0–5</small></h3>
        <div class="hero-row">${TYPES.map((t) => heroSlot(st, t)).join('')}</div>
      </section>
      <section class="block">
        <h3>병력 <small>총 <b data-total>${fmt(total)}</b></small></h3>
        <div class="troops">${st.troops.map(troopRow).join('')}</div>
        <button type="button" class="btn-ghost small add" data-act="add-troop">+ 병력 줄 추가</button>
      </section>
      <section class="block">
        <h3>스탯 보너스 <small>%</small></h3>
        <table class="stats">
          <thead><tr><th></th>${TYPES.map((t) => `<th class="c-${t}">${ICON[t]}<span>${TYPE_LABEL[t]}</span></th>`).join('')}</tr></thead>
          <tbody>${STAT_LABEL.map((label, k) => `<tr><th>${label}</th>${TYPES.map((t) =>
            `<td><input type="number" step="0.01" inputmode="decimal" data-f="stat" data-t="${t}" data-k="${k}" value="${st.stats[t][k]}" aria-label="${TYPE_LABEL[t]} ${label} %"></td>`).join('')}</tr>`).join('')}
          </tbody>
        </table>
        ${savedHeroes ? `<label class="check"><input type="checkbox" data-f="addHeroStats"${st.addHeroStats ? ' checked' : ''}> ${esc(st.fighter)}의 저장된 영웅 스탯 더하기</label>` : ''}
      </section>
      <details class="block joiners" data-open-key="${openKey}"${joinersOpen ? ' open' : ''}>
        <summary><h3>집결 참여 영웅 <small>${joinerCount}/4 · 1번 스킬만 적용</small></h3></summary>
        ${st.joiners.map((j, i) => joinerRow(j, i)).join('')}
      </details>
    </div>`;
}

function renderSides() {
  SIDES.forEach(renderSide);
}

function onSideEvent(side, event) {
  const t = event.target;
  const f = t.dataset.f;
  if (!f) return;
  const st = state[side];
  const i = Number(t.dataset.i);
  let rerender = true;

  switch (f) {
    case 'name': st.name = t.value; rerender = false; break;
    case 'preset': {
      if (t.value.startsWith(PROFILE_PREFIX)) {
        applyProfile(side, t.value.slice(PROFILE_PREFIX.length));
        return;
      }
      st.profile = '';
      st.fighter = t.value;
      if (t.value) {
        st.stats = clone(C.fighters[t.value].stats);
        st.name = t.value;
      }
      st.addHeroStats = false;
      break;
    }
    case 'hero': {
      const type = t.dataset.t;
      const hero = heroByName[t.value];
      const saved = (((C.fighters[st.fighter] || {}).heroes) || {})[t.value];
      st.heroes[type] = hero
        ? { hero: hero.name, levels: Object.fromEntries(hero.skills.map((sk) => [sk.num, saved?.skill_levels?.[`skill_${sk.num}`] ?? 5])) }
        : { hero: '', levels: {} };
      break;
    }
    case 'lvl': st.heroes[t.dataset.t].levels[t.dataset.s] = Number(t.value); rerender = false; break;
    case 'tr-type': st.troops[i].type = t.value; normalizeTroop(st.troops[i]); break;
    case 'tr-tier': st.troops[i].tier = t.value; normalizeTroop(st.troops[i]); break;
    case 'tr-fc': st.troops[i].fc = Number(t.value); rerender = false; break;
    case 'tr-count': {
      st.troops[i].count = Math.max(0, Math.round(Number(t.value) || 0));
      $(`#panel-${side} [data-total]`).textContent = fmt(st.troops.reduce((a, r) => a + r.count, 0));
      rerender = false;
      break;
    }
    case 'stat': {
      const v = Number.parseFloat(t.value);
      st.stats[t.dataset.t][Number(t.dataset.k)] = Number.isFinite(v) ? v : 0;
      rerender = false;
      break;
    }
    case 'addHeroStats': st.addHeroStats = t.checked; rerender = false; break;
    case 'jn-hero': st.joiners[i].hero = t.value; break;
    case 'jn-level': st.joiners[i].level = Number(t.value); rerender = false; break;
    default: return;
  }
  if (rerender && event.type === 'change') renderSide(side);
  changed();
}

function onSideClick(side, event) {
  const btn = event.target.closest('[data-act]');
  if (!btn) return;
  const st = state[side];
  if (btn.dataset.act === 'profiles') {
    openProfiles(side);
    return;
  }
  if (btn.dataset.act === 'add-troop') {
    const used = new Set(st.troops.map((r) => r.type));
    const type = TYPES.find((x) => !used.has(x)) || 'inf';
    const row = { type, tier: '10', fc: 0, count: 0 };
    normalizeTroop(row);
    st.troops.push(row);
  } else if (btn.dataset.act === 'del-troop') {
    st.troops.splice(Number(btn.dataset.i), 1);
  }
  renderSide(side);
  changed();
}

function changed() {
  save();
  $('#report').classList.toggle('stale', !!lastResult);
}

// ---------------------------------------------------------------------------
// My profiles (web/profiles.js keeps them in this browser's localStorage only)
// ---------------------------------------------------------------------------

const dlg = { el: null, side: 'attacker', renaming: '', confirmDel: '', msg: null };

function profileData(st, withJoiners) {
  const heroes = {};
  for (const type of TYPES) if (st.heroes[type].hero) heroes[type] = clone(st.heroes[type]);
  const data = {
    stats: clone(st.stats),
    heroes,
    troops: st.troops.map((r) => ({ type: r.type, tier: String(r.tier), fc: Number(r.fc), count: Number(r.count) || 0 })),
  };
  if (withJoiners) data.joiners = st.joiners.filter((j) => j.hero).map((j) => ({ hero: j.hero, level: Number(j.level) }));
  return data;
}

// Replaces the side with the profile; a profile saved without joiners keeps the side's joiners.
function applyProfile(side, id) {
  const p = profiles.get(id);
  if (!p) return false;
  state[side] = sanitizeSide({
    name: p.name, fighter: '', profile: p.id, addHeroStats: false,
    stats: p.stats, heroes: p.heroes, troops: p.troops, joiners: p.joiners ?? state[side].joiners,
  });
  renderSide(side);
  changed();
  return true;
}

function profileSummary(p) {
  const heroes = TYPES.map((t) => p.heroes[t]?.hero).filter(Boolean);
  const total = p.troops.reduce((a, r) => a + r.count, 0);
  const parts = [heroes.length ? heroes.join('·') : '영웅 없음', `병력 ${fmt(total)}`];
  if (p.joiners) parts.push(`집결 ${p.joiners.length}`);
  if (p.savedAt) parts.push(new Date(p.savedAt).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' }));
  return parts.join(' · ');
}

function profileRow(p) {
  const inUse = SIDES.filter((s) => state[s].profile === p.id).map((s) => SIDE_ICON[s]).join('');
  const info = dlg.renaming === p.id
    ? `<div class="pf-info pf-edit">
        <input type="text" id="pf-rename" value="${esc(p.name)}" maxlength="${window.WosProfiles.LIMITS.name}" aria-label="새 이름">
        <button type="button" class="btn-ghost small" data-act="pf-rename-ok" data-id="${esc(p.id)}">확인</button>
        <button type="button" class="btn-ghost small" data-act="pf-rename-cancel">취소</button>
      </div>`
    : `<div class="pf-info"><b>★ ${esc(p.name)}${inUse ? ` <span class="pf-inuse" title="지금 불러온 쪽">${inUse}</span>` : ''}</b><small>${esc(profileSummary(p))}</small></div>`;
  const del = dlg.confirmDel === p.id;
  return `
    <li class="pf-row">
      ${info}
      <div class="pf-acts">
        <button type="button" class="pf-load att" data-act="pf-load" data-side="attacker" data-id="${esc(p.id)}" aria-label="${esc(p.name)} 공격측에 불러오기">⚔ 공격</button>
        <button type="button" class="pf-load def" data-act="pf-load" data-side="defender" data-id="${esc(p.id)}" aria-label="${esc(p.name)} 방어측에 불러오기">🛡 방어</button>
        <button type="button" class="btn-ghost small" data-act="pf-rename" data-id="${esc(p.id)}" title="이름 바꾸기" aria-label="${esc(p.name)} 이름 바꾸기">✎</button>
        <button type="button" class="btn-ghost small pf-del${del ? ' confirm' : ''}" data-act="pf-del" data-id="${esc(p.id)}" title="삭제" aria-label="${esc(p.name)} ${del ? '정말 삭제' : '삭제'}">${del ? '삭제?' : '🗑'}</button>
      </div>
    </li>`;
}

function renderProfiles() {
  const side = dlg.side;
  const st = state[side];
  const list = profiles.list();
  const loaded = st.profile && profiles.get(st.profile);
  const keepName = dlg.el.querySelector('#pf-name')?.value;
  const name = keepName ?? (loaded ? loaded.name : st.name);
  const heroCount = TYPES.filter((t) => st.heroes[t].hero).length;
  const joinerCount = st.joiners.filter((j) => j.hero).length;
  const warn = profiles.status === 'ok' ? '' : `<p class="dlg-warn">${esc(profiles.notice)}</p>`;
  const msg = dlg.msg ? `<p class="dlg-msg ${dlg.msg.kind}" role="status">${esc(dlg.msg.text)}</p>` : '<p class="dlg-msg" role="status"></p>';
  dlg.el.innerHTML = `<div class="dlg-body">
    <div class="dlg-head">
      <h2 id="dlg-title">★ 내 프로필</h2>
      <button type="button" class="x" data-act="pf-close" aria-label="닫기">×</button>
    </div>
    <p class="dlg-note">이 브라우저에만 저장됩니다. 서버나 레포로 보내지 않습니다. 다른 브라우저로 옮기려면 내보내기 파일을 쓰세요.</p>
    ${warn}
    <section class="dlg-sec ${side}">
      <h3>${SIDE_ICON[side]} 지금 ${SIDE_LABEL[side]} 설정 저장 <small>영웅 ${heroCount} · 병력 ${st.troops.length}줄 · 스탯 12개</small></h3>
      <div class="pf-save">
        <input type="text" id="pf-name" value="${esc(name)}" maxlength="${window.WosProfiles.LIMITS.name}" placeholder="프로필 이름 (예: 내 계정)" aria-label="프로필 이름">
        <button type="button" class="btn-primary small" data-act="pf-save" id="pf-save-btn">저장</button>
      </div>
      ${st.addHeroStats && (C.fighters[st.fighter] || {}).heroes ? `<p class="dlg-warn">${esc(st.fighter)}의 저장된 영웅 스탯 더하기는 프로필에 들어가지 않습니다. 필요하면 스탯 칸에 직접 더해 저장하세요.</p>` : ''}
      <label class="check"><input type="checkbox" id="pf-joiners"${joinerCount ? ' checked' : ''}> 집결 참여 영웅도 저장 (지금 ${joinerCount}명)</label>
    </section>
    <section class="dlg-sec">
      <h3>저장된 프로필 <small>${list.length}개 · 공격/방어를 누르면 바로 불러옵니다</small></h3>
      ${list.length ? `<ul class="pf-list">${list.map(profileRow).join('')}</ul>` : '<p class="muted none">아직 없습니다. 위에서 지금 설정을 저장하세요.</p>'}
    </section>
    <div class="dlg-foot">
      <button type="button" class="btn-ghost small" data-act="pf-export"${list.length ? '' : ' disabled'}>⬇ 파일로 내보내기</button>
      <button type="button" class="btn-ghost small" data-act="pf-import">⬆ 파일 가져오기</button>
    </div>
    ${msg}</div>`;
  updateSaveLabel();
  if (dlg.renaming) dlg.el.querySelector('#pf-rename')?.focus();
}

function updateSaveLabel() {
  const input = dlg.el.querySelector('#pf-name');
  const btn = dlg.el.querySelector('#pf-save-btn');
  if (!input || !btn) return;
  const clean = window.WosProfiles.cleanName(input.value);
  btn.textContent = clean && profiles.findByName(clean) ? '덮어쓰기' : '저장';
  btn.disabled = !clean;
}

function openProfiles(side) {
  dlg.side = side;
  dlg.renaming = '';
  dlg.confirmDel = '';
  dlg.msg = null;
  dlg.el.innerHTML = '';
  renderProfiles();
  if (!dlg.el.open) dlg.el.showModal();
  dlg.el.querySelector('#pf-name')?.select();
}

function persistedNote(r) {
  return r.persisted === false ? ' (브라우저 저장소에 쓰지 못해 이 탭에서만 유지됩니다)' : '';
}

function profilesChanged(msg) {
  dlg.msg = msg;
  renderProfiles();
  renderSides();   // preset dropdowns list the profiles
}

function onProfilesClick(event) {
  if (event.target === dlg.el) { dlg.el.close(); return; }   // backdrop
  const btn = event.target.closest('[data-act]');
  if (!btn || btn.disabled) return;
  const act = btn.dataset.act;
  const id = btn.dataset.id;
  if (act !== 'pf-del') dlg.confirmDel = '';
  switch (act) {
    case 'pf-close': dlg.el.close(); break;
    case 'pf-save': {
      const name = dlg.el.querySelector('#pf-name').value;
      const r = profiles.save(name, profileData(state[dlg.side], dlg.el.querySelector('#pf-joiners').checked));
      if (r.error) { profilesChanged({ kind: 'err', text: r.error }); break; }
      // the side now shows exactly what the profile holds (a fighters_data preset and its hero stats are not part of it)
      Object.assign(state[dlg.side], { profile: r.profile.id, fighter: '', addHeroStats: false, name: r.profile.name });
      changed();
      profilesChanged({ kind: 'ok', text: `"${r.profile.name}" ${r.overwritten ? '덮어씀' : '저장함'}${persistedNote(r)}` });
      break;
    }
    case 'pf-load':
      if (applyProfile(btn.dataset.side, id)) {
        dlg.el.close();
        showTab(btn.dataset.side);
      }
      break;
    case 'pf-rename': dlg.renaming = id; dlg.msg = null; renderProfiles(); break;
    case 'pf-rename-cancel': dlg.renaming = ''; renderProfiles(); break;
    case 'pf-rename-ok': {
      const r = profiles.rename(id, dlg.el.querySelector('#pf-rename').value);
      if (r.error) { dlg.msg = { kind: 'err', text: r.error }; renderProfiles(); break; }
      dlg.renaming = '';
      profilesChanged({ kind: 'ok', text: `이름을 "${r.profile.name}"(으)로 바꿈${persistedNote(r)}` });
      break;
    }
    case 'pf-del': {
      if (dlg.confirmDel !== id) {   // first tap arms, second tap deletes
        dlg.confirmDel = id;
        renderProfiles();
        break;
      }
      const name = profiles.get(id)?.name;
      const r = profiles.remove(id);
      dlg.confirmDel = '';
      for (const s of SIDES) if (state[s].profile === id) state[s].profile = '';
      save();
      profilesChanged({ kind: 'ok', text: `"${name}" 삭제함 (불러온 설정은 그대로 남습니다)${persistedNote(r)}` });
      break;
    }
    case 'pf-export': exportProfiles(); break;
    case 'pf-import': $('#profile-file').click(); break;
    default: break;
  }
}

function exportProfiles() {
  const blob = new Blob([profiles.exportJson()], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  a.href = url;
  a.download = `wos-sim-profiles-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  dlg.msg = { kind: 'ok', text: `프로필 ${profiles.list().length}개를 ${a.download} 파일로 내보냄` };
  renderProfiles();
}

async function importProfiles(file) {
  let r;
  if (file.size > window.WosProfiles.LIMITS.fileBytes) r = { error: '파일이 너무 큽니다 (1MB 이하)' };
  else {
    try {
      r = profiles.importJson(await file.text());
    } catch (err) {
      r = { error: `파일을 읽지 못했습니다: ${err.message || err}` };
    }
  }
  if (r.error) { profilesChanged({ kind: 'err', text: `가져오기 실패: ${r.error}` }); return; }
  const parts = [`새로 ${r.added}개`, `갱신 ${r.updated}개`];
  if (r.unchanged) parts.push(`같음 ${r.unchanged}개`);
  if (r.skipped.length) parts.push(`건너뜀 ${r.skipped.length}개 (${r.skipped.slice(0, 2).join('; ')}${r.skipped.length > 2 ? ' …' : ''})`);
  profilesChanged({ kind: r.skipped.length ? 'err' : 'ok', text: `가져옴: ${parts.join(' · ')}${persistedNote(r)}` });
}

// ---------------------------------------------------------------------------
// Battle report
// ---------------------------------------------------------------------------

function survivorCell(side, type, surv, init, range) {
  const pct = init ? Math.max(0, Math.min(100, (surv / init) * 100)) : 0;
  const loss = init - surv;
  return `
    <div class="cell ${side}">
      <div class="nums"><b>${fmt(surv)}</b><span class="of">/ ${fmt(init)}</span></div>
      <div class="hp"><i style="width:${pct.toFixed(1)}%"></i></div>
      <div class="loss">${range ? `범위 ${fmt(range.min)}–${fmt(range.max)}` : `손실 ${fmt(loss)}`}</div>
    </div>`;
}

function skillList(skills, many) {
  if (!skills.length) return '<p class="muted none">발동한 스킬 없음</p>';
  const rows = [...skills]
    .sort((a, b) => (many ? b.triggers.avg - a.triggers.avg : b.triggers - a.triggers) || (b.uses - a.uses))
    .map((s) => {
      const effectNo = s.effects_in_skill > 1 ? ` <span class="eff">#${esc(String(s.effect).split('/').pop())}</span>` : '';
      const src = s.hero
        ? `<span class="src hero">${esc(s.hero)}${s.joiner ? ` <small class="jn-tag" title="집결 참여 ${s.joiner}번">집결${s.joiner}</small>` : ''}</span>`
        : `<span class="src troop c-${s.troop_type}">${ICON[s.troop_type]}${TYPE_LABEL[s.troop_type]}</span>`;
      const count = s.permanent
        ? '<b class="cnt perm">상시</b>'
        : many
          ? `<b class="cnt">${s.triggers.avg}회</b><small>${s.triggers.min}–${s.triggers.max}</small>`
          : `<b class="cnt">${fmt(s.triggers)}회</b>`;
      const title = `${s.type} · 적용 ${s.uses}${s.extra_kills ? ` · 추가 처치 ${s.extra_kills}` : ''}`;
      return `<li title="${esc(title)}">${src}<span class="sk">${esc(s.skill)}${effectNo} <em>Lv${s.level}</em></span><span class="cnt-wrap">${count}</span></li>`;
    });
  return `<ul class="skill-list">${rows.join('')}</ul>`;
}

function reportHead(att, def) {
  return `
    <div class="vs-head">
      <div class="who attacker">${SIDE_ICON.attacker} ${esc(att.name)}</div>
      <div class="vs">VS</div>
      <div class="who defender">${esc(def.name)} ${SIDE_ICON.defender}</div>
    </div>`;
}

function renderBattle(r, opts = {}) {
  const att = r.attacker;
  const def = r.defender;
  const title = { attacker: '공격측 승리', defender: '방어측 승리', draw: '무승부' }[r.winner];
  const types = TYPES.filter((t) => att.initial[t] || def.initial[t]);
  return `
    ${opts.back ? '<button type="button" class="btn-ghost small back" data-act="summary">← 반복 요약으로</button>' : ''}
    <div class="banner ${r.winner}">
      <div class="banner-title">${title}</div>
      <div class="banner-sub">${fmt(r.rounds)} 라운드 · 시드 ${r.seed ?? '-'}${opts.ms != null ? ` · ${opts.ms}ms` : ''}</div>
    </div>
    ${reportHead(att, def)}
    <div class="troop-table">
      ${types.map((t) => `
        <div class="tr-row">
          ${survivorCell('attacker', t, att.survivors[t], att.initial[t])}
          <div class="mid c-${t}">${ICON[t]}<span>${TYPE_LABEL[t]}</span></div>
          ${survivorCell('defender', t, def.survivors[t], def.initial[t])}
        </div>`).join('')}
      <div class="tr-row total">
        ${survivorCell('attacker', 'all', att.total_survivors, att.total_initial)}
        <div class="mid">합계<span>생존</span></div>
        ${survivorCell('defender', 'all', def.total_survivors, def.total_initial)}
      </div>
    </div>
    <h4 class="skills-title">스킬 발동 <small>마우스를 올리면 적용 횟수</small></h4>
    <div class="skills-cols">
      <div class="col attacker">${skillList(att.skills, false)}</div>
      <div class="col defender">${skillList(def.skills, false)}</div>
    </div>`;
}

function renderMany(m) {
  const att = m.attacker;
  const def = m.defender;
  const rate = m.win_rate;
  const types = TYPES.filter((t) => att.initial[t] || def.initial[t]);
  const strip = m.runs.map(([a, d, rounds], k) => {
    const cls = a && d ? 'draw' : a ? 'attacker' : 'defender';
    return `<i class="${cls}" title="#${k + 1}: 공격 ${fmt(a)} / 방어 ${fmt(d)} · ${rounds}R"></i>`;
  }).join('');
  return `
    <div class="banner many ${rate >= 50 ? 'attacker' : 'defender'}">
      <div class="banner-title">공격측 승률 ${rate}%</div>
      <div class="banner-sub">${m.n}회 · 승 ${m.wins.attacker} · 패 ${m.wins.defender}${m.wins.draw ? ` · 무 ${m.wins.draw}` : ''} · 라운드 평균 ${m.rounds.avg} (${m.rounds.min}–${m.rounds.max}) · 시드 ${m.seed}</div>
      <div class="winbar"><i style="width:${rate}%"></i></div>
    </div>
    <div class="strip" aria-label="전투별 승패">${strip}</div>
    ${reportHead(att, def)}
    <div class="troop-table">
      ${types.map((t) => `
        <div class="tr-row">
          ${survivorCell('attacker', t, att.survivors[t].avg, att.initial[t], att.survivors[t])}
          <div class="mid c-${t}">${ICON[t]}<span>${TYPE_LABEL[t]}</span></div>
          ${survivorCell('defender', t, def.survivors[t].avg, def.initial[t], def.survivors[t])}
        </div>`).join('')}
      <div class="tr-row total">
        ${survivorCell('attacker', 'all', att.total_survivors.avg, att.total_initial, att.total_survivors)}
        <div class="mid">평균<span>생존</span></div>
        ${survivorCell('defender', 'all', def.total_survivors.avg, def.total_initial, def.total_survivors)}
      </div>
    </div>
    <h4 class="skills-title">평균 스킬 발동 <small>(최소–최대)</small></h4>
    <div class="skills-cols">
      <div class="col attacker">${skillList(att.skills, true)}</div>
      <div class="col defender">${skillList(def.skills, true)}</div>
    </div>
    <button type="button" class="btn-ghost small sample" data-act="sample">평균에 가까운 전투 1회 보기 →</button>`;
}

function showResult() {
  const el = $('#report');
  el.classList.remove('stale');
  if (!lastResult) return;
  if (lastResult.kind === 'battle') el.innerHTML = renderBattle(lastResult.data, { ms: lastResult.ms });
  else if (lastResult.view === 'sample') el.innerHTML = renderBattle(lastResult.data.sample, { back: true });
  else el.innerHTML = renderMany(lastResult.data);
  el.scrollTop = 0;
}

function showError(message) {
  $('#report').innerHTML = `<div class="error-card"><b>실행할 수 없습니다</b><p>${esc(message)}</p></div>`;
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

function setBusy(on, label) {
  busy = on;
  for (const id of ['#btn-battle', '#btn-many', '#btn-swap']) $(id).disabled = on;
  $('#btn-many').textContent = on && label ? label : '회 반복';
  if (on) setStatus('busy', '계산 중…');
  else setStatus('ready', readyText);
}

async function runBattle() {
  if (busy) return;
  setBusy(true);
  const res = await callEngine({ action: 'battle', scenario: scenario() });
  setBusy(false);
  if (!res.ok) return showError(res.error);
  lastResult = { kind: 'battle', data: res.result, ms: res.ms };
  showResult();
  showTab('report');
}

async function runMany() {
  if (busy) return;
  const n = clampRuns($('#runs').value);
  $('#runs').value = n;
  state.runs = n;
  save();
  setBusy(true, `0/${n}`);
  const res = await callEngine({ action: 'many', scenario: scenario(), n }, (i, total) => {
    $('#btn-many').textContent = `${i}/${total}`;
  });
  setBusy(false);
  if (!res.ok) return showError(res.error);
  lastResult = { kind: 'many', data: res.result, view: 'summary', ms: res.ms };
  showResult();
  showTab('report');
  console.info(`[wos-sim] ${n} battles in ${res.ms} ms`);
}

function swapSides() {
  [state.attacker, state.defender] = [state.defender, state.attacker];
  renderSides();
  changed();
}

function showTab(tab) {
  document.body.dataset.tab = tab;
  document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tab === tab)));
}

let readyText = '준비됨';

function onReady(m) {
  clearInterval(loadTicker);
  C = m.catalog;
  indexCatalog();
  state = loadState();
  $('#runs').value = state.runs;
  renderSides();
  const seconds = (performance.now() / 1000).toFixed(1);
  readyText = `준비됨 · ${seconds}초`;
  setStatus('ready', readyText);
  $('#report').innerHTML = `
    <div class="empty">
      <div class="empty-icon">⚔</div>
      <p><b>전투</b>를 누르면 전투 보고서가 여기 나옵니다.</p>
      <p class="muted">스킬은 확률로 발동하므로 <b>반복</b>으로 승률과 평균·최소·최대를 보세요.</p>
      <p class="muted tiny">Python ${esc(m.python)} · Pyodide ${esc(m.pyodide)} · 첫 로드 ${seconds}초</p>
    </div>`;
  for (const id of ['#btn-battle', '#btn-many', '#btn-swap']) $(id).disabled = false;
  console.info(`[wos-sim] engine ready: page load to ready ${Math.round(performance.now())} ms (worker ${m.workerMs} ms), Python ${m.python}, Pyodide ${m.pyodide}`);
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

for (const side of SIDES) {
  const el = $(`#panel-${side}`);
  el.addEventListener('input', (e) => { if (state) onSideEvent(side, e); });
  el.addEventListener('change', (e) => { if (state) onSideEvent(side, e); });
  el.addEventListener('click', (e) => { if (state) onSideClick(side, e); });
  el.addEventListener('toggle', (e) => {
    const key = e.target.dataset?.openKey;
    if (key) sessionStorage.setItem(key, e.target.open ? '1' : '0');
  }, true);
}

dlg.el = $('#profiles-dlg');
dlg.el.addEventListener('click', onProfilesClick);
dlg.el.addEventListener('input', (e) => { if (e.target.id === 'pf-name') updateSaveLabel(); });
dlg.el.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.isComposing) return;
  const act = e.target.id === 'pf-name' ? 'pf-save' : e.target.id === 'pf-rename' ? 'pf-rename-ok' : '';
  if (act) { e.preventDefault(); dlg.el.querySelector(`[data-act="${act}"]`)?.click(); }
});
$('#profile-file').addEventListener('change', (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) importProfiles(file);
});
if (profiles.status !== 'ok') console.warn('[wos-sim] profiles:', profiles.notice);

$('#btn-battle').addEventListener('click', runBattle);
$('#btn-many').addEventListener('click', runMany);
$('#btn-swap').addEventListener('click', swapSides);
$('#runs').addEventListener('keydown', (e) => { if (e.key === 'Enter') runMany(); });
$('#runs').addEventListener('change', (e) => { if (state) { state.runs = clampRuns(e.target.value); e.target.value = state.runs; save(); } });
$('#btn-reset').addEventListener('click', () => {
  if (!C) return;
  localStorage.removeItem(STORAGE_KEY);
  state = defaultState();
  $('#runs').value = state.runs;
  renderSides();
  changed();
});
$('#report').addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act || !lastResult || lastResult.kind !== 'many') return;
  lastResult.view = act === 'sample' ? 'sample' : 'summary';
  showResult();
});
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
showTab('attacker');
