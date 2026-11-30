// src/renderer/lib/playlist-twins-view.js: the words and state for a duplicate
// playlist, one copy from each service (#1716; the pairs come from sync-engine/playlist-twins.js).
//
// The copy's page shows a notice naming the playlist that stays; Keep as one
// opens a dialog that says what happens and lists the songs only in the copy,
// which can be added first. Keep as one waits while either playlist has edits
// that haven't been sent, so it never races a push. Pure, loads under plain Node.

const { countOf, andList } = require('./plural');

const EXTRAS_SHOWN = 8;

/**
 * @param {object} twin - from findPlaylistTwins
 * @param {Map<string, object>} playlistsById
 * @param {(providerId: string) => string} nameOf - a service's name (pluginName)
 * @param {object[]} [extras] - tracks only in the copy (tracksOnlyIn)
 */
function twinView(twin, playlistsById, nameOf, extras = []) {
  const keep = twin && playlistsById.get(twin.keepId);
  const drop = twin && playlistsById.get(twin.dropId);
  if (!keep || !drop) return null;
  const keepService = nameOf(keep.syncedFrom.resolver);
  const dropService = nameOf(twin.providerId);
  const waiting = !!(keep.locallyModified || drop.locallyModified);
  const linked = twin.shape === 'shared-remote';
  const dropMirrors = Object.entries(drop.syncedTo || {})
    .filter(([id, m]) => m && m.externalId && !m.pendingAction && id !== twin.providerId
      // The source itself, when the copy pushed back to it, isn't a copy left behind.
      && !(id === keep.syncedFrom.resolver && String(m.externalId) === String(keep.syncedFrom.externalId)))
    .map(([id]) => nameOf(id));
  const extraCount = extras.length;

  return {
    keep,
    drop,
    waiting,
    banner: {
      title: `Duplicate of “${keep.title}”`,
      text: waiting
        ? 'Keep as one is available after the next sync sends your changes.'
        : `This copy came from ${dropService}. “${keep.title}” comes from ${keepService} and ${linked ? `already syncs to this ${dropService} playlist` : `can sync to this ${dropService} playlist instead`}.`,
    },
    dialog: {
      title: `Keep “${keep.title}” as one?`,
      description: [
        `This copy is removed here. Nothing is deleted on ${dropService}: “${keep.title}” ${linked ? 'keeps syncing to that playlist' : 'syncs its own tracks to that playlist from now on'}.`,
        dropMirrors.length ? `This copy’s own copies on ${andList(dropMirrors)} stay there, no longer synced.` : '',
      ].filter(Boolean).join('\n\n'),
      extrasTitle: extraCount ? `${countOf(extraCount, 'song')} only in this copy` : '',
      extrasShown: extras.slice(0, EXTRAS_SHOWN),
      extrasMore: extraCount > EXTRAS_SHOWN ? `and ${countOf(extraCount - EXTRAS_SHOWN, 'more song')}` : '',
      // The title asks "Keep “X” as one?", so the buttons answer it short.
      keepWith: extraCount ? `Add ${countOf(extraCount, 'song')}` : 'Keep as one',
      keepWithout: extraCount ? 'Leave them out' : '',
    },
    row: {
      title: drop.title,
      text: `From ${dropService} · same as the ${keepService} playlist`,
    },
  };
}

// The Playlists page's notice for every pair at once.
function twinsSummary(count) {
  if (!count) return null;
  return {
    title: countOf(count, 'duplicate playlist'),
    text: 'Each is a second copy of a playlist from another service. Review them to keep each as one.',
  };
}

module.exports = { twinView, twinsSummary, EXTRAS_SHOWN };
