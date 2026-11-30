// src/renderer/hooks/use-plugin-libraries.js: each plug-in's library in the
// Collection (#1515 step 2). Shown, never saved: the libraries reach the
// Collection as feeds (lib/local-albums.js mergeLibraryFeeds), beside Local
// Files, and nothing here writes collectionData.
//
// For every plug-in the Collection shows a library for (showsLibrary in
// lib/plugin-library.js: `capabilities.library`, turned on, its "Show my
// library in the Collection" switch not off, set up), it keeps the last
// library read in `cache_plugin_libraries` (so the Collection shows it at
// startup and while the server is off) and reads it again by refreshPlan:
// what's new every 6 hours, everything once a day or when the plug-in's
// settings change. A failed read keeps the cached rows and tries again on the
// next tick (30 minutes). The feeds go to app.js through `onFeeds`: app.js
// keeps them in a state declared above the Collection's memos, which run
// before the plug-ins are known.
//
// React.-qualified hooks only (an extracted module; see renderer-patterns.md),
// on the app's global React: never a required copy of the react package, which
// bundles a second React whose hooks throw "Invalid hook call" in the app.
// Loads under plain Node: `window` is read only inside effects.

'use strict';

const { showsLibrary, refreshPlan, configKey, readLibrary } = require('../lib/plugin-library');

const CACHE_KEY = 'cache_plugin_libraries';
const TICK_MS = 30 * 60 * 1000;

function usePluginLibraries({
  loadedResolvers,
  activeResolvers,
  libraryOffResolvers,
  metaServiceConfigs,
  // { [id]: boolean } a plug-in's sign-in where it's known (its status reply,
  // or a play it refused); a signed-out one's library leaves the Collection
  // (#1725). No entry is no verdict, which never hides a library.
  signedIn,
  getResolverConfigRef,
  onFeeds,
}) {
  const [entries, setEntries] = React.useState({});
  const [cacheRead, setCacheRead] = React.useState(false);
  const entriesRef = React.useRef(entries);
  entriesRef.current = entries;
  const dirtyRef = React.useRef(false);
  const runningRef = React.useRef(new Set());

  // The plug-ins whose libraries show, and what each one's depends on.
  const shown = React.useMemo(() => (loadedResolvers || []).filter(p => showsLibrary(p, {
    active: (activeResolvers || []).includes(p.id),
    libraryOff: (libraryOffResolvers || []).includes(p.id),
    config: (metaServiceConfigs || {})[p.id],
    signedIn: (signedIn || {})[p.id],
  })), [loadedResolvers, activeResolvers, libraryOffResolvers, metaServiceConfigs, signedIn]);
  const shownRef = React.useRef(shown);
  shownRef.current = shown;
  const configsRef = React.useRef(metaServiceConfigs);
  configsRef.current = metaServiceConfigs;
  const shownKey = shown.map(p => `${p.id}:${configKey((metaServiceConfigs || {})[p.id])}`).join('|');

  // The last libraries read, once.
  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const saved = await (typeof window !== 'undefined' && window.electron?.store?.get(CACHE_KEY));
        if (!cancelled && saved && typeof saved === 'object' && !Array.isArray(saved)) setEntries(saved);
      } catch (_e) { /* none yet: the first read fills it */ }
      if (!cancelled) setCacheRead(true);
    })();
    return () => { cancelled = true; };
  }, []);

  // Read every shown library that's due; `force` reads them all again.
  const refresh = React.useCallback(async ({ force = false } = {}) => {
    for (const plugin of shownRef.current) {
      const id = plugin.id;
      if (runningRef.current.has(id) || typeof plugin.getLibrary !== 'function') continue;
      const key = configKey((configsRef.current || {})[id]);
      const entry = entriesRef.current[id];
      const plan = refreshPlan(entry, { configKey: key, force });
      if (!plan) continue;
      runningRef.current.add(id);
      try {
        const config = getResolverConfigRef && getResolverConfigRef.current
          ? await getResolverConfigRef.current(id)
          : (configsRef.current || {})[id];
        const rows = await readLibrary(plugin, config, { pluginId: id, plan, previousRows: (entry && entry.rows) || [] });
        const now = Date.now();
        dirtyRef.current = true;
        setEntries(prev => ({
          ...prev,
          [id]: { rows, configKey: key, fullAt: plan.full ? now : ((prev[id] && prev[id].fullAt) || now), readAt: now },
        }));
        console.log(`[Library] ${id}: ${rows.length} track(s) (${plan.full ? 'full read' : 'what’s new'})`);
      } catch (error) {
        console.warn(`[Library] ${id}: library read failed, keeping the last one:`, (error && error.message) || error);
      } finally {
        runningRef.current.delete(id);
      }
    }
  }, [getResolverConfigRef]);

  // Read when the cache is in and whenever the shown set or a plug-in's
  // settings change; then on a slow tick.
  React.useEffect(() => {
    if (cacheRead) refresh();
  }, [cacheRead, shownKey, refresh]);
  React.useEffect(() => {
    const timer = setInterval(() => { refresh(); }, TICK_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  // Save after a read (not after loading the cache).
  React.useEffect(() => {
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    try {
      const write = window.electron?.store?.set(CACHE_KEY, entries);
      if (write && typeof write.catch === 'function') write.catch(() => {});
    } catch (_e) { /* the next read saves it */ }
  }, [entries]);

  // One feed per shown plug-in with rows; hidden ones simply drop out (their
  // cache stays, so turning one back on shows it at once).
  const feeds = React.useMemo(() => shown
    .map(p => ({ id: p.id, tracks: (entries[p.id] && entries[p.id].rows) || [] }))
    .filter(f => f.tracks.length > 0), [shown, entries]);
  React.useEffect(() => { if (onFeeds) onFeeds(feeds); }, [feeds, onFeeds]);

  return { refreshPluginLibraries: refresh };
}

module.exports = { usePluginLibraries, PLUGIN_LIBRARY_CACHE_KEY: CACHE_KEY };
