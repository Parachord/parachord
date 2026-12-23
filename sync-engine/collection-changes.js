// What a library sync changed in the Collection, applied to a newer copy of
// it (#1816).
//
// A sync reads collection.json, spends minutes fetching and merging the
// service's library, then has its result. Writing that result as it stands
// threw away anything saved in between: a song hearted or an album removed
// while the sync ran was gone from the file, and the renderer then replaced
// what was on screen with the same old copy. Instead the sync's result is
// described as changes against what it read (collectionChanges), and those
// changes are applied to the Collection as it is when they land
// (applyCollectionChanges): in main to collection.json, inside the write
// queue (main-process/collection-file.js), and in the renderer to what's on
// screen. The push of saved items after a sync goes through the same path.
//
// How a change meets the newer copy, row by row (matched by id):
// - added: appended; if a row with that id was saved meanwhile, the two are
//   merged field by field.
// - removed: dropped only if the row is still exactly as the sync read it;
//   one changed meanwhile stays (the next sync looks at it again).
// - updated: the sync's row if the row is still as the sync read it;
//   otherwise a three-way merge of what the sync read, what it made and
//   what's there now, field by field and into nested objects (sources,
//   syncSources), where a field both changed keeps the newer copy's value.
//   A row removed meanwhile stays removed.
// - a row the sync never saw (saved meanwhile) is kept as it is.

const KINDS = ['tracks', 'albums', 'artists'];

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  const keysA = Object.keys(a).filter(k => a[k] !== undefined);
  const keysB = Object.keys(b).filter(k => b[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) if (!deepEqual(a[k], b[k])) return false;
  return true;
}

// The first row for each id; rows with no id are left out (and left alone).
function byId(rows) {
  const map = new Map();
  for (const row of rows || []) {
    if (row && row.id != null && !map.has(row.id)) map.set(row.id, row);
  }
  return map;
}

// Three-way merge of one value: b what the sync read, o what it made, t
// what's there now.
function merge3(b, o, t) {
  if (deepEqual(o, b)) return t;
  if (deepEqual(t, b)) return o;
  if (deepEqual(o, t)) return o;
  if (isPlainObject(o) && isPlainObject(t)) {
    const base = isPlainObject(b) ? b : {};
    const out = {};
    for (const k of new Set([...Object.keys(o), ...Object.keys(t)])) {
      const v = merge3(base[k], o[k], t[k]);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  return t;
}

/**
 * The changes from `before` (what the sync read) to `after` (its result).
 * @returns {{ [kind]: { added: object[], removed: object[], updated: { before: object, after: object }[] } }}
 */
function collectionChanges(before, after) {
  const changes = {};
  for (const kind of KINDS) {
    const was = byId(before && before[kind]);
    const now = byId(after && after[kind]);
    const added = [];
    const removed = [];
    const updated = [];
    for (const [id, row] of now) {
      const old = was.get(id);
      if (!old) added.push(row);
      else if (!deepEqual(old, row)) updated.push({ before: old, after: row });
    }
    for (const [id, row] of was) if (!now.has(id)) removed.push(row);
    changes[kind] = { added, removed, updated };
  }
  return changes;
}

function countChanges(changes) {
  let n = 0;
  for (const kind of KINDS) {
    const c = changes && changes[kind];
    if (c) n += (c.added || []).length + (c.removed || []).length + (c.updated || []).length;
  }
  return n;
}

/**
 * Apply `changes` to `current` (the Collection as it is now).
 * @returns {{ collection: object, changed: boolean }} a new collection object
 *   when anything changed, else `current` itself.
 */
function applyCollectionChanges(current, changes) {
  const base = current || { tracks: [], albums: [], artists: [] };
  let next = base;
  let changed = false;
  for (const kind of KINDS) {
    const c = changes && changes[kind];
    if (!c) continue;
    const rows = [...(base[kind] || [])];
    const index = new Map();
    rows.forEach((row, i) => { if (row && row.id != null && !index.has(row.id)) index.set(row.id, i); });
    let kindChanged = false;
    for (const { before, after } of c.updated || []) {
      const i = index.get(after.id);
      if (i == null) continue;
      const cur = rows[i];
      const merged = deepEqual(cur, before) ? after : merge3(before, after, cur);
      if (!deepEqual(merged, cur)) { rows[i] = merged; kindChanged = true; }
    }
    const drop = new Set();
    for (const row of c.removed || []) {
      const i = index.get(row.id);
      if (i != null && deepEqual(rows[i], row)) { drop.add(i); kindChanged = true; }
    }
    const appended = [];
    for (const row of c.added || []) {
      const i = index.get(row.id);
      if (i == null) { appended.push(row); kindChanged = true; continue; }
      const merged = merge3(undefined, row, rows[i]);
      if (!deepEqual(merged, rows[i])) { rows[i] = merged; kindChanged = true; }
    }
    if (!kindChanged) continue;
    if (next === base) next = { ...base };
    next[kind] = [...rows.filter((_, i) => !drop.has(i)), ...appended];
    changed = true;
  }
  return { collection: next, changed };
}

module.exports = { collectionChanges, applyCollectionChanges, countChanges, deepEqual };
