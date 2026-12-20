/* Account profiles for the web UI, stored only in this browser (localStorage).
   No DOM and no catalog here: app.js turns a profile into a side and back, and
   tests/web/profiles.test.js runs this file in Node. Nothing is sent anywhere. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WosProfiles = api;
}(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  const STORE_KEY = 'wos-sim-profiles:v1';     // separate from the last-setup key (wos-sim-webui:v1)
  const BROKEN_KEY = `${STORE_KEY}:broken`;     // unreadable data is moved here instead of being lost
  const FORMAT = 'wos-sim-profiles';
  const VERSION = 1;
  const TYPES = ['inf', 'lanc', 'mark'];
  const LIMITS = {
    name: 24,            // same as the side name field
    profiles: 50,
    troops: 12,
    joiners: 4,
    heroName: 40,
    stat: 100000,        // stat bonus %, absolute value
    count: 100000000,
    fileBytes: 1000000,
  };

  const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
  const isInt = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;

  function cleanName(name) {
    return String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, LIMITS.name);
  }

  function heroName(x) {
    return typeof x === 'string' && x.length <= LIMITS.heroName ? x : null;
  }

  // Returns { profile } or { error } (Korean message). Checks shape and ranges only;
  // hero and troop names the engine does not know are dropped later by app.js.
  function validateProfile(raw) {
    if (!isObj(raw)) return { error: '프로필이 객체가 아닙니다' };
    const name = cleanName(raw.name);
    if (!name) return { error: '이름이 비어 있습니다' };
    const bad = (what) => ({ error: `${name}: ${what}` });

    if (!isObj(raw.stats)) return bad('스탯이 없습니다');
    const stats = {};
    for (const type of TYPES) {
      const v = raw.stats[type];
      if (!Array.isArray(v) || v.length !== 4) return bad(`${type} 스탯은 숫자 4개여야 합니다`);
      if (!v.every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= LIMITS.stat)) return bad(`${type} 스탯 값이 잘못됐습니다`);
      stats[type] = v.slice();
    }

    const heroes = {};
    if (raw.heroes !== undefined && !isObj(raw.heroes)) return bad('영웅 형식이 잘못됐습니다');
    for (const type of TYPES) {
      const h = (raw.heroes || {})[type];
      if (h === undefined || h === null || h.hero === '') continue;
      if (!isObj(h) || !heroName(h.hero) || !isObj(h.levels)) return bad(`${type} 영웅이 잘못됐습니다`);
      const levels = {};
      for (const [num, lv] of Object.entries(h.levels)) {
        if (!/^[1-9]$/.test(num) || !isInt(lv, 0, 5)) return bad(`${h.hero} 스킬 레벨이 잘못됐습니다`);
        levels[num] = lv;
      }
      heroes[type] = { hero: h.hero, levels };
    }

    if (!Array.isArray(raw.troops) || raw.troops.length > LIMITS.troops) return bad(`병력은 ${LIMITS.troops}줄 이하 목록이어야 합니다`);
    const troops = [];
    for (const t of raw.troops) {
      if (!isObj(t) || !TYPES.includes(t.type) || !/^b?\d{1,2}$/.test(String(t.tier))
          || !isInt(Number(t.fc), 0, 10) || !isInt(t.count, 0, LIMITS.count)) return bad('병력 줄이 잘못됐습니다');
      troops.push({ type: t.type, tier: String(t.tier), fc: Number(t.fc), count: t.count });
    }

    const profile = { id: '', name, savedAt: '', stats, heroes, troops };
    // joiners are optional: a profile without them leaves the side's joiners alone when loaded
    if (raw.joiners !== undefined) {
      if (!Array.isArray(raw.joiners) || raw.joiners.length > LIMITS.joiners) return bad(`집결 영웅은 ${LIMITS.joiners}명 이하여야 합니다`);
      profile.joiners = [];
      for (const j of raw.joiners) {
        if (!isObj(j) || !heroName(j.hero) || !j.hero || !isInt(j.level, 1, 5)) return bad('집결 영웅이 잘못됐습니다');
        profile.joiners.push({ hero: j.hero, level: j.level });
      }
    }
    if (typeof raw.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(raw.id)) profile.id = raw.id;
    if (typeof raw.savedAt === 'string' && !Number.isNaN(Date.parse(raw.savedAt))) profile.savedAt = new Date(raw.savedAt).toISOString();
    return { profile };
  }

  function sameContent(a, b) {
    const strip = ({ id, savedAt, ...rest }) => rest;
    return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
  }

  function randomId() {
    const c = typeof crypto !== 'undefined' && crypto.getRandomValues ? crypto : null;
    const n = c ? Array.from(c.getRandomValues(new Uint32Array(2)), (x) => x.toString(36)).join('') : Math.random().toString(36).slice(2);
    return `p_${Date.now().toString(36)}${n}`.slice(0, 40);
  }

  // storage: a localStorage-like object, or null when the browser does not allow storage
  // (the store then lives in memory until the tab closes).
  function createStore(storage, opts = {}) {
    const now = opts.now || (() => new Date().toISOString());
    const newId = opts.newId || randomId;
    let profiles = [];
    const store = {
      status: storage ? 'ok' : 'unavailable',   // 'ok' | 'unavailable' | 'recovered' | 'write-failed'
      notice: '',
    };

    function persist() {
      if (!storage) return false;
      try {
        storage.setItem(STORE_KEY, JSON.stringify({ format: FORMAT, version: VERSION, profiles }));
        if (store.status === 'write-failed') store.status = 'ok';
        return true;
      } catch (err) {
        store.status = 'write-failed';
        store.notice = '브라우저 저장소에 쓰지 못했습니다(용량 초과 또는 차단). 이 탭에서만 유지됩니다. 내보내기로 백업하세요.';
        return false;
      }
    }

    function recover(raw, why) {
      try { storage.setItem(BROKEN_KEY, raw); } catch (err) { /* nothing more we can do */ }
      store.status = 'recovered';
      store.notice = `저장된 프로필을 읽지 못해 ${BROKEN_KEY} 키로 옮겨 두었습니다 (${why}).`;
    }

    function load() {
      if (!storage) {
        store.notice = '이 브라우저는 저장소를 막고 있어 프로필이 이 탭에서만 유지됩니다. 내보내기로 백업하세요.';
        return;
      }
      let raw;
      try {
        raw = storage.getItem(STORE_KEY);
      } catch (err) {
        storage = null;
        store.status = 'unavailable';
        store.notice = '브라우저 저장소를 읽을 수 없어 프로필이 이 탭에서만 유지됩니다.';
        return;
      }
      if (raw === null || raw === undefined) return;
      let data;
      try { data = JSON.parse(raw); } catch (err) { recover(raw, 'JSON 오류'); return; }
      if (!isObj(data) || data.format !== FORMAT || !Array.isArray(data.profiles)) { recover(raw, '형식 오류'); return; }
      if (data.version > VERSION) { recover(raw, `더 새로운 버전 ${data.version}`); return; }
      let dropped = 0;
      for (const p of data.profiles.slice(0, LIMITS.profiles)) {
        const { profile } = validateProfile(p);
        if (!profile) { dropped += 1; continue; }
        if (!profile.id || profiles.some((x) => x.id === profile.id)) profile.id = newId();
        profiles.push(profile);
      }
      dropped += Math.max(0, data.profiles.length - LIMITS.profiles);
      if (dropped) recover(raw, `잘못된 프로필 ${dropped}개 제외`);
    }

    function uniqueName(name, exceptId) {
      const taken = new Set(profiles.filter((p) => p.id !== exceptId).map((p) => p.name));
      if (!taken.has(name)) return name;
      for (let k = 2; ; k += 1) {
        const suffix = ` (${k})`;
        const n = name.slice(0, LIMITS.name - suffix.length) + suffix;
        if (!taken.has(n)) return n;
      }
    }

    store.list = () => profiles.map((p) => JSON.parse(JSON.stringify(p)));
    store.get = (id) => { const p = profiles.find((x) => x.id === id); return p ? JSON.parse(JSON.stringify(p)) : null; };
    store.findByName = (name) => store.list().find((p) => p.name === cleanName(name)) || null;

    // Saves data ({ stats, heroes, troops, joiners? }) under name; a profile with the same name is overwritten.
    store.save = (name, data) => {
      const { profile, error } = validateProfile({ ...data, name });
      if (error) return { error };
      const existing = profiles.find((p) => p.name === profile.name);
      if (!existing && profiles.length >= LIMITS.profiles) return { error: `프로필은 ${LIMITS.profiles}개까지 저장할 수 있습니다` };
      profile.id = existing ? existing.id : newId();
      profile.savedAt = now();
      if (existing) profiles[profiles.indexOf(existing)] = profile;
      else profiles.push(profile);
      return { profile: store.get(profile.id), overwritten: !!existing, persisted: persist() };
    };

    store.rename = (id, name) => {
      const p = profiles.find((x) => x.id === id);
      const clean = cleanName(name);
      if (!p) return { error: '프로필이 없습니다' };
      if (!clean) return { error: '이름이 비어 있습니다' };
      if (profiles.some((x) => x.id !== id && x.name === clean)) return { error: `"${clean}" 이름이 이미 있습니다` };
      p.name = clean;
      return { profile: store.get(id), persisted: persist() };
    };

    store.remove = (id) => {
      const before = profiles.length;
      profiles = profiles.filter((p) => p.id !== id);
      return { removed: before !== profiles.length, persisted: persist() };
    };

    store.exportJson = () => JSON.stringify({ format: FORMAT, version: VERSION, exportedAt: now(), profiles }, null, 1);

    // Merges an exported file: same id -> replaced (or unchanged), new -> added (renamed on a name clash).
    store.importJson = (text) => {
      if (typeof text !== 'string' || text.length > LIMITS.fileBytes) return { error: '파일이 너무 크거나 텍스트가 아닙니다' };
      let data;
      try { data = JSON.parse(text.replace(/^﻿/, '')); } catch (err) { return { error: 'JSON 파일이 아닙니다' }; }
      const list = Array.isArray(data) ? data : isObj(data) && data.format === FORMAT ? data.profiles : null;
      if (!Array.isArray(list)) return { error: 'WOS 시뮬레이터 프로필 파일이 아닙니다' };
      if (isObj(data) && data.version > VERSION) return { error: `더 새로운 버전(${data.version})의 파일입니다. 페이지를 새로고침하세요` };
      const result = { added: 0, updated: 0, unchanged: 0, skipped: [] };
      for (const raw of list) {
        const { profile, error } = validateProfile(raw);
        if (error) { result.skipped.push(error); continue; }
        const existing = profile.id && profiles.find((p) => p.id === profile.id);
        if (existing) {
          if (sameContent(existing, profile)) { result.unchanged += 1; continue; }
          profile.name = uniqueName(profile.name, profile.id);
          profile.savedAt = profile.savedAt || now();
          profiles[profiles.indexOf(existing)] = profile;
          result.updated += 1;
          continue;
        }
        if (profiles.length >= LIMITS.profiles) { result.skipped.push(`${profile.name}: 프로필 ${LIMITS.profiles}개 한도`); continue; }
        profile.id = profile.id && !profiles.some((p) => p.id === profile.id) ? profile.id : newId();
        profile.name = uniqueName(profile.name, profile.id);
        profile.savedAt = profile.savedAt || now();
        profiles.push(profile);
        result.added += 1;
      }
      if (result.added || result.updated) result.persisted = persist();
      return result;
    };

    load();
    return store;
  }

  // localStorage, or null when it is missing or throws (privacy modes, blocked cookies, file://).
  function browserStorage() {
    try {
      const s = globalThis.localStorage;
      const probe = `${STORE_KEY}:probe`;
      s.setItem(probe, '1');
      s.removeItem(probe);
      return s;
    } catch (err) {
      return null;
    }
  }

  return { STORE_KEY, BROKEN_KEY, FORMAT, VERSION, LIMITS, cleanName, validateProfile, createStore, browserStorage };
}));
