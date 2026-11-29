// src/renderer/components/playlist-sync-line.js: where a playlist comes from
// and where it goes, on its page. One row of service icons joined by arrows
// (one-way: the source → its mirrors; two-way under N-way sync: ⇄ between
// every pair), each icon a menu for that service, a chevron menu for the
// whole row, and a line under it that says what's happening (a problem first,
// with what to do). It replaced the "Syncs to X" badges and the separate
// "Keep local only" button.
//
// The model is lib/playlist-sync-line.js. Stopping a mirror goes through the
// app's existing channel flow (sync:set-channel; a mirror with a copy asks
// whether to keep or delete it there), never a new one. Detaching the source
// isn't offered: that's a delete-the-playlist concern (the native Sync menu
// locks it too), so the source's menu opens its sync settings.
//
// Props:
//   model           syncLineModel(...)
//   summary         syncLineSummary(...)
//   nameOf(id)      a service's name (lib/plugin-names.js pluginName)
//   colorOf(id)     its colour (pluginColor)
//   onStop(id)      stop syncing to a mirror
//   onStart(id)     start syncing to a service
//   onSetLocalOnly(on)
//   onOpenPlugin(id) its settings (sign in, sync settings)
// Props-driven; hooks are qualified; loads under plain Node.

const Icons = require('./icons');
const { Menu } = require('./menu');
const { Button } = require('./button');
const { ServiceMark } = require('./service-mark');
const { ParachordAppIcon } = require('./brand-logos');
const { timeAgo } = require('../lib/time-ago');

const e = (...args) => React.createElement(...args);
// The playlist page's left column is about 143px at the 1000px minimum
// window: three services and their arrows (two ⇄ under N-way) fit in the
// bordered row beside the 24px chevron (Button size xs) at 20px.
const TILE = 20;

const arrow = (key, twoWay) => e(twoWay ? Icons.ArrowLeftRight : Icons.ArrowRight, {
  key, size: 14, className: 'text-ink-tertiary flex-shrink-0', 'aria-hidden': 'true',
});

function PlaylistSyncLine({ model, summary, nameOf, colorOf, onStop, onStart, onSetLocalOnly, onOpenPlugin, now }) {
  if (!model) return null;
  const at = now || Date.now();
  const dim = model.paused ? { opacity: 0.5 } : null;

  const tile = (party) => {
    const name = nameOf(party.id);
    const source = party.role === 'source';
    const items = source
      ? [{ key: 'settings', label: party.problem === 'signed-out' ? `Sign in to ${name}` : `${name} sync settings`, onSelect: () => onOpenPlugin(party.id) }]
      : [
        party.problem === 'signed-out' && { key: 'signin', label: `Sign in to ${name}`, onSelect: () => onOpenPlugin(party.id) },
        { key: 'stop', label: `Stop syncing to ${name}…`, onSelect: () => onStop(party.id) },
      ].filter(Boolean);
    const tip = source
      ? `${name}: where this playlist comes from`
      : party.problem === 'deleted' ? `${name} no longer has this playlist`
        : party.problem === 'signed-out' ? `Sign in to ${name} to keep it updated`
          : `${name}${Number.isFinite(party.syncedAt) ? ` · synced ${timeAgo(party.syncedAt, at)}` : ''}`;
    return e(Menu, {
      key: party.id,
      label: `${name} sync`,
      heading: source ? `${name} · the source` : name,
      items,
      renderTrigger: (t) => e('button', Object.assign({}, t, {
        type: 'button',
        'aria-label': `${name}: ${tip}`,
        'data-tooltip': tip,
        'data-sync-party': party.id,
        className: 'relative flex-shrink-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
        style: Object.assign({ border: 0, padding: 0, background: 'transparent', cursor: 'pointer', lineHeight: 0 }, dim),
      }),
        e(ServiceMark, { resolver: { id: party.id, color: colorOf(party.id) }, size: TILE }),
        party.problem && e('span', {
          'aria-hidden': 'true',
          'data-sync-problem': party.problem,
          className: 'absolute rounded-full',
          style: { top: '-3px', right: '-3px', width: '9px', height: '9px', backgroundColor: 'var(--text-warning)', border: '2px solid var(--card-bg)' },
        })),
    });
  };

  // Parachord itself: the origin of a playlist made here, and where a
  // pulled playlist with no mirrors goes.
  const here = (key) => e('span', {
    key, 'data-tooltip': 'This playlist, in Parachord', 'aria-label': 'This playlist, in Parachord', role: 'img',
    className: 'flex-shrink-0', style: Object.assign({ lineHeight: 0 }, dim),
  }, e(ParachordAppIcon, { size: TILE }));

  const source = model.parties.find((p) => p.role === 'source');
  const mirrors = model.parties.filter((p) => p.role === 'mirror');
  const chain = [];
  const first = source ? tile(source) : here('here');
  if (model.twoWay) {
    const nodes = [first, ...mirrors.map(tile)];
    nodes.forEach((n, i) => { if (i) chain.push(arrow(`a${i}`, true)); chain.push(n); });
  } else {
    chain.push(first, arrow('a', false));
    if (mirrors.length) chain.push(...mirrors.map(tile));
    else chain.push(here('here-end'));
  }

  const rowItems = [
    ...mirrors.map((p) => ({ key: `stop-${p.id}`, label: `Stop syncing to ${nameOf(p.id)}…`, onSelect: () => onStop(p.id) })),
    ...model.pending.map((id) => ({ key: `pending-${id}`, label: `${nameOf(id)}: on the next sync`, disabled: true })),
    ...model.addable.map((id) => ({ key: `start-${id}`, label: `Sync to ${nameOf(id)}`, onSelect: () => onStart(id) })),
  ];
  if (rowItems.length) rowItems.push({ key: 'sep', separator: true });
  rowItems.push({ key: 'local', label: model.paused ? 'Resume syncing' : 'Keep local only', onSelect: () => onSetLocalOnly(!model.paused) });

  // The tiles wrap among themselves (four or more services in a narrow
  // column); the chevron keeps its place at the end of the first line.
  return e('div', { className: 'mt-2', 'data-section': 'playlist-sync' },
    e('div', { className: 'flex items-start gap-1 rounded-md border border-line p-1' },
      e('div', { className: 'flex items-center gap-1 flex-wrap min-w-0 flex-1', style: { minHeight: '24px' }, 'data-sync-chain': '' }, ...chain),
      e('span', { className: 'flex-shrink-0' },
        e(Menu, {
          label: 'Sync options',
          heading: 'Sync',
          align: 'right',
          items: rowItems,
          renderTrigger: (t) => e(Button, Object.assign({}, t, {
            variant: 'icon', size: 'xs', 'aria-label': 'Sync options', 'data-tooltip': 'Sync options',
          }), e(Icons.ChevronDown, { size: 16 })),
        }))),
    summary && e('p', { className: 'text-xs text-ink-secondary mt-1', 'data-sync-summary': '' }, summary));
}

module.exports = { PlaylistSyncLine };
