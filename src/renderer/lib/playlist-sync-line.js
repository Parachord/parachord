// src/renderer/lib/playlist-sync-line.js: the playlist page's sync line, as
// data. Where a playlist comes from and where it goes, for
// components/playlist-sync-line.js: one row of service icons joined by
// arrows, a menu per service and one for the row. It replaced the "Syncs to
// X" badges and the separate "Keep local only" button.
//
//   origin   { kind: 'service', id } (pulled from it, syncedFrom) or
//            { kind: 'local' } (made here and pushed out)
//   parties  that source, then its push mirrors (lib/playlist-mirrors.js
//            pushMirrors), each { id, role: 'source'|'mirror', syncedAt,
//            problem: null | 'signed-out' | 'deleted' }
//   twoWay   N-way sync (sync_engine_mode 'new') and not mirror only: every
//            copy can change the playlist, so ⇄ between every pair. Otherwise
//            one-way: the source → its mirrors.
//   paused   kept local only (the links stay; nothing is sent)
//   addable  connected services it could also sync to (the main process's
//            channel list: available, a push target, connected, not on)
//   pending  services switched on that have no copy yet (the next sync makes it)
//
// Never branches on a service: names and colours come from the plug-in
// registry at render time. Pure; loads under plain Node.

'use strict';

const { pushMirrors } = require('./playlist-mirrors');
const { andList } = require('./plural');
const { timeAgo } = require('./time-ago');

function syncLineModel(playlist, { channels = [], nway = false, mirrorOnly = false, mirrorForced = false } = {}) {
  if (!playlist) return null;
  const sourceId = (playlist.syncedFrom && playlist.syncedFrom.resolver) || null;
  const mirrors = pushMirrors(playlist);
  if (!sourceId && mirrors.length === 0) return null;
  const channelOf = (id) => (channels || []).find((c) => c && c.providerId === id) || null;
  const problemOf = (id, role) => {
    const entry = role === 'mirror' ? (playlist.syncedTo || {})[id] : null;
    if (entry && entry.pendingAction === 'remote-deleted') return 'deleted';
    const c = channelOf(id);
    if (c && c.connected === false) return 'signed-out';
    return null;
  };
  const parties = [];
  if (sourceId) parties.push({ id: sourceId, role: 'source', syncedAt: null, problem: problemOf(sourceId, 'source') });
  for (const id of mirrors) {
    const entry = (playlist.syncedTo || {})[id] || {};
    parties.push({ id, role: 'mirror', syncedAt: Number.isFinite(entry.syncedAt) ? entry.syncedAt : null, problem: problemOf(id, 'mirror') });
  }
  const partyIds = parties.map((p) => p.id);
  const times = parties.map((p) => p.syncedAt).filter((t) => Number.isFinite(t));
  const usable = (channels || []).filter((c) => c && c.available && c.pushTarget && c.connected && !partyIds.includes(c.providerId));
  return {
    origin: sourceId ? { kind: 'service', id: sourceId } : { kind: 'local' },
    parties,
    twoWay: !!nway && !mirrorOnly && !mirrorForced,
    paused: !!playlist.localOnly,
    lastSyncedAt: times.length ? Math.max(...times) : null,
    addable: usable.filter((c) => !c.enabled).map((c) => c.providerId),
    pending: usable.filter((c) => c.enabled).map((c) => c.providerId),
  };
}

// The line under the row. A problem comes first and says what to do.
function syncLineSummary(model, { nameOf = (id) => id, now = Date.now() } = {}) {
  if (!model) return '';
  const names = (ids) => ids.map(nameOf);
  const mirrors = model.parties.filter((p) => p.role === 'mirror').map((p) => p.id);
  const problem = model.parties.find((p) => p.problem);
  if (problem) {
    return problem.problem === 'deleted'
      ? `${nameOf(problem.id)} no longer has this playlist.`
      : `Sign in to ${nameOf(problem.id)} to keep it updated.`;
  }
  if (model.paused) return `Kept local only. Changes aren’t sent to ${andList(names(model.parties.map((p) => p.id).filter((id) => model.origin.id !== id)), 'or') || 'any service'}.`;
  const when = Number.isFinite(model.lastSyncedAt) ? ` · ${timeAgo(model.lastSyncedAt, now)}` : '';
  if (model.twoWay) return `Kept the same on ${andList(names(model.parties.map((p) => p.id)))}${when}`;
  if (model.origin.kind === 'service') {
    return mirrors.length
      ? `From ${nameOf(model.origin.id)} to ${andList(names(mirrors))}${when}`
      : `From ${nameOf(model.origin.id)}`;
  }
  return `Sent to ${andList(names(mirrors))}${when}`;
}

module.exports = { syncLineModel, syncLineSummary };
