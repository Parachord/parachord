// src/renderer/components/playlist-twins.js: the dialogs for duplicate playlists,
// one copy from each service (#1716). The words and state come from lib/playlist-twins-view.js;
// the pairs from sync-engine/playlist-twins.js.
//
// PlaylistTwinDialog: Keep as one, saying what happens and listing the songs
// only in the copy, which can be added first (the source's tracks win; nothing
// is merged without the person seeing it).
// PlaylistTwinsReview: every pair at once, from the Playlists page's notice;
// each row opens the copy's page, where its notice offers the choice.
//
// Memo'd modules on the shared Modal, fed stable props.

const Icons = require('./icons');
const { Modal } = require('./modal');
const { Button } = require('./button');
const { ListRow } = require('./list-row');

const PlaylistTwinDialog = React.memo(function PlaylistTwinDialog({ view, busy = false, onKeep, onClose }) {
  if (!view) return null;
  const d = view.dialog;
  const e = React.createElement;
  return e(Modal, {
    size: 'md',
    title: d.title,
    description: d.description,
    icon: e(Icons.Copy, { className: 'w-5 h-5 text-ink-secondary' }),
    onClose,
    footer: [
      e(Button, { key: 'cancel', variant: 'secondary', onClick: onClose, disabled: busy }, 'Cancel'),
      d.keepWithout && e(Button, { key: 'without', variant: 'secondary', onClick: () => onKeep(false), disabled: busy }, d.keepWithout),
      e(Button, { key: 'keep', variant: 'primary', onClick: () => onKeep(true), busy }, d.keepWith),
    ].filter(Boolean),
  },
    d.extrasTitle && e('div', { className: 'flex flex-col gap-2 mt-2' },
      e('div', { className: 'text-ink-primary', style: { fontSize: '14px', fontWeight: 600 } }, d.extrasTitle),
      e('ul', { className: 'rounded-lg border border-line bg-surface-subtle px-3 py-2 flex flex-col gap-1' },
        d.extrasShown.map((t, i) => e('li', { key: i, className: 'text-ink-secondary truncate', style: { fontSize: '13px' } },
          `${t.artist || 'Unknown artist'} — ${t.title || 'Untitled'}`)),
        d.extrasMore && e('li', { key: 'more', className: 'text-ink-tertiary', style: { fontSize: '13px' } }, d.extrasMore)
      )
    )
  );
});

const PlaylistTwinsReview = React.memo(function PlaylistTwinsReview({ rows, onOpen, onClose }) {
  const e = React.createElement;
  return e(Modal, {
    size: 'md',
    title: 'Duplicate playlists',
    description: 'Each is a second copy of a playlist from another service. Open one to keep it as one, or keep both.',
    icon: e(Icons.Copy, { className: 'w-5 h-5 text-ink-secondary' }),
    onClose,
    footer: [e(Button, { key: 'done', variant: 'primary', onClick: onClose }, 'Done')],
  },
    e('div', { className: 'rounded-lg border border-line overflow-hidden' },
      (rows || []).map(row => e(ListRow, { key: row.key, divider: true, onClick: () => onOpen(row.dropId) },
        e('div', { className: 'flex-1 min-w-0' },
          e('div', { className: 'text-ink-primary truncate', style: { fontSize: '14px', fontWeight: 500 } }, row.title),
          e('div', { className: 'text-ink-secondary truncate', style: { fontSize: '12px' } }, row.text)
        ),
        e(Icons.ChevronRight, { className: 'w-4 h-4 text-ink-tertiary flex-shrink-0', 'aria-hidden': true })
      ))
    )
  );
});

module.exports = { PlaylistTwinDialog, PlaylistTwinsReview };
