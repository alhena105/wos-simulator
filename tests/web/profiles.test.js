// Unit tests for web/profiles.js (the browser-only profile store). Run: node --test tests/web
// tests/test_web_profiles.py runs this file from pytest when Node is installed.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const P = require(path.join(__dirname, '..', '..', 'web', 'profiles.js'));

// Made-up numbers only: real account stats must never be committed.
const DATA = {
  stats: { inf: [100, 101, 50, 51.5], lanc: [90, 91, 40, 41], mark: [95, 96, 45, 46] },
  heroes: { inf: { hero: 'Jeronimo', levels: { 1: 5, 2: 4, 3: 0 } }, mark: { hero: 'Molly', levels: { 1: 5, 2: 5, 3: 3 } } },
  troops: [{ type: 'inf', tier: '10', fc: 3, count: 50000 }, { type: 'mark', tier: '9', fc: 0, count: 20000 }],
  joiners: [{ hero: 'Jessie', level: 5 }],
};

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

function newStore(storage = memoryStorage()) {
  let n = 0;
  return { storage, store: P.createStore(storage, { now: () => '2026-12-21T00:00:00.000Z', newId: () => `id${++n}` }) };
}

test('uses its own versioned key, separate from the last-setup key', () => {
  assert.equal(P.STORE_KEY, 'wos-sim-profiles:v1');
  assert.notEqual(P.STORE_KEY, 'wos-sim-webui:v1');
});

test('save, reload from storage, get', () => {
  const { storage, store } = newStore();
  const r = store.save('  내 계정  ', DATA);
  assert.equal(r.error, undefined);
  assert.equal(r.persisted, true);
  assert.equal(r.overwritten, false);
  assert.equal(r.profile.name, '내 계정');
  assert.deepEqual(r.profile.stats, DATA.stats);
  assert.deepEqual(r.profile.joiners, DATA.joiners);

  const again = P.createStore(storage);
  assert.equal(again.status, 'ok');
  assert.deepEqual(again.list(), store.list());
  assert.equal(again.get(r.profile.id).troops[0].fc, 3);
});

test('saving under an existing name overwrites it; several profiles allowed', () => {
  const { store } = newStore();
  const a = store.save('내 계정', DATA).profile;
  store.save('내 계정 (펫 버프)', { ...DATA, stats: { ...DATA.stats, inf: [110, 111, 60, 61] } });
  const r = store.save('내 계정', { ...DATA, troops: [] });
  assert.equal(r.overwritten, true);
  assert.equal(r.profile.id, a.id);
  assert.equal(store.list().length, 2);
  assert.deepEqual(store.get(a.id).troops, []);
});

test('joiners are optional', () => {
  const { store } = newStore();
  const { joiners, ...noJoiners } = DATA;
  const p = store.save('rival', noJoiners).profile;
  assert.equal('joiners' in p, false);
});

test('rename and delete', () => {
  const { storage, store } = newStore();
  const a = store.save('a', DATA).profile;
  store.save('b', DATA);
  assert.match(store.rename(a.id, 'b').error, /이미/);
  assert.match(store.rename(a.id, '   ').error, /비어/);
  assert.equal(store.rename(a.id, 'rival').profile.name, 'rival');
  assert.equal(store.remove(a.id).removed, true);
  assert.equal(store.remove(a.id).removed, false);
  assert.deepEqual(P.createStore(storage).list().map((p) => p.name), ['b']);
});

test('rejects bad data on save', () => {
  const { store } = newStore();
  assert.ok(store.save('', DATA).error);
  assert.ok(store.save('x', { ...DATA, stats: { ...DATA.stats, inf: [1, 2, 3] } }).error);
  assert.ok(store.save('x', { ...DATA, stats: { ...DATA.stats, lanc: [1, 2, 3, 'x'] } }).error);
  assert.ok(store.save('x', { ...DATA, troops: [{ type: 'cav', tier: '10', fc: 0, count: 1 }] }).error);
  assert.ok(store.save('x', { ...DATA, troops: [{ type: 'inf', tier: '10', fc: 0, count: -1 }] }).error);
  assert.ok(store.save('x', { ...DATA, heroes: { inf: { hero: 'Jeronimo', levels: { 1: 9 } } } }).error);
  assert.ok(store.save('x', { ...DATA, joiners: Array(5).fill({ hero: 'Jessie', level: 5 }) }).error);
  assert.equal(store.list().length, 0);
});

test('name is trimmed and capped', () => {
  const { store } = newStore();
  assert.equal(store.save('x'.repeat(40), DATA).profile.name.length, P.LIMITS.name);
});

test('export then import into an empty browser restores the same profiles', () => {
  const { store } = newStore();
  store.save('내 계정', DATA);
  store.save('rival', { ...DATA, joiners: [] });
  const file = store.exportJson();
  const parsed = JSON.parse(file);
  assert.equal(parsed.format, P.FORMAT);
  assert.equal(parsed.version, P.VERSION);

  const other = newStore().store;
  const r = other.importJson(file);
  assert.deepEqual([r.added, r.updated, r.unchanged, r.skipped.length], [2, 0, 0, 0]);
  assert.deepEqual(other.list(), store.list());

  const again = other.importJson(file);   // importing twice changes nothing
  assert.deepEqual([again.added, again.updated, again.unchanged], [0, 0, 2]);
  assert.equal(other.list().length, 2);
});

test('import updates by id and renames new profiles on a name clash', () => {
  const { store } = newStore();
  const a = store.save('내 계정', DATA).profile;
  const file = JSON.parse(store.exportJson());
  file.profiles[0].stats.inf = [1, 2, 3, 4];
  file.profiles.push({ ...file.profiles[0], id: 'other', stats: DATA.stats });
  const r = store.importJson(JSON.stringify(file));
  assert.deepEqual([r.added, r.updated], [1, 1]);
  assert.deepEqual(store.get(a.id).stats.inf, [1, 2, 3, 4]);
  assert.equal(store.get('other').name, '내 계정 (2)');
});

test('import validates the file and skips bad profiles', () => {
  const { store } = newStore();
  assert.match(store.importJson('not json').error, /JSON/);
  assert.match(store.importJson('{"hello": 1}').error, /프로필 파일/);
  assert.match(store.importJson(JSON.stringify({ format: P.FORMAT, version: 99, profiles: [] })).error, /버전/);
  assert.ok(store.importJson('x'.repeat(P.LIMITS.fileBytes + 1)).error);
  const r = store.importJson(JSON.stringify({ format: P.FORMAT, version: 1, profiles: [{ name: 'good', ...DATA }, { name: 'bad', stats: {} }, 42] }));
  assert.equal(r.added, 1);
  assert.equal(r.skipped.length, 2);
  assert.equal(store.list()[0].name, 'good');
  assert.equal(store.list()[0].id, 'id1');   // missing id -> new id
});

test('a bare array export and a BOM are accepted', () => {
  const { store } = newStore();
  assert.equal(store.importJson(`﻿${JSON.stringify([{ name: 'a', ...DATA }])}`).added, 1);
});

test('broken storage is moved aside, not lost or fatal', () => {
  const storage = memoryStorage({ [P.STORE_KEY]: '{oops' });
  const store = P.createStore(storage);
  assert.equal(store.status, 'recovered');
  assert.deepEqual(store.list(), []);
  assert.equal(storage.getItem(P.BROKEN_KEY), '{oops');
  assert.equal(store.save('a', DATA).persisted, true);
});

test('invalid profiles inside a valid store are dropped, the rest kept', () => {
  const raw = JSON.stringify({ format: P.FORMAT, version: 1, profiles: [{ id: 'k', name: 'keep', ...DATA }, { name: 'bad' }] });
  const storage = memoryStorage({ [P.STORE_KEY]: raw });
  const store = P.createStore(storage);
  assert.equal(store.status, 'recovered');
  assert.deepEqual(store.list().map((p) => p.name), ['keep']);
  assert.equal(storage.getItem(P.BROKEN_KEY), raw);
});

test('no storage: works in memory and says so', () => {
  const store = P.createStore(null);
  assert.equal(store.status, 'unavailable');
  assert.ok(store.notice);
  const r = store.save('a', DATA);
  assert.equal(r.persisted, false);
  assert.equal(store.list().length, 1);
});

test('storage that throws on read or write', () => {
  const throwing = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  assert.equal(P.createStore(throwing).status, 'unavailable');

  const full = memoryStorage();
  full.setItem = () => { throw new Error('QuotaExceededError'); };
  const store = P.createStore(full);
  const r = store.save('a', DATA);
  assert.equal(r.persisted, false);
  assert.equal(store.status, 'write-failed');
  assert.equal(store.list().length, 1);
});

test('profile count limit', () => {
  const { store } = newStore();
  for (let i = 0; i < P.LIMITS.profiles; i += 1) assert.equal(store.save(`p${i}`, DATA).error, undefined);
  assert.match(store.save('one more', DATA).error, /까지/);
  assert.equal(store.save('p0', DATA).overwritten, true);   // overwriting still works
});

