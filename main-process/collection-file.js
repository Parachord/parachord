// collection.json on disk: every write goes through one queue.
//
// The renderer saves the whole Collection on every change, and since
// parachord#1814 a single save here can be followed within milliseconds by
// more (the row's service ids, then each service confirming the save). The
// sync writes it too. Two writes running at once raced on the shared temp
// file (one rename finds it gone, or the older collection lands last and
// overwrites the newer), and each save rotated the three backups, so one
// burst could push every good copy out (#758). Writes now run one at a
// time, in the order they were asked for.
//
// Standard tmp+rename pattern: write to a sibling `.tmp`, then rename it over
// the canonical path. rename(2) is atomic on POSIX when source and
// destination are on the same filesystem (always true here: both live in
// userData/). On Windows, Node's fs.rename uses MoveFileEx with
// MOVEFILE_REPLACE_EXISTING, which gives the same "either old or new, never
// partial" result for the visible file. With the queue no two writes share
// the temp file, and a `.tmp` left by a crash mid-write is overwritten by
// the next save, so it heals itself.

const fsPromises = require('fs').promises;

let queue = Promise.resolve();

// Runs fn after every write asked for before it has finished, whether those
// succeeded or failed. Resolves or rejects with fn's own result.
function withCollectionLock(fn) {
  const run = queue.then(() => fn());
  queue = run.catch(() => {});
  return run;
}

// The write itself. Only call it inside withCollectionLock.
async function writeCollectionFile(collectionPath, collection) {
  const tmpPath = `${collectionPath}.tmp`;
  await fsPromises.writeFile(tmpPath, JSON.stringify(collection), 'utf8');
  await fsPromises.rename(tmpPath, collectionPath);
}

// A write on its own, queued behind the others.
function writeCollectionAtomic(collectionPath, collection) {
  return withCollectionLock(() => writeCollectionFile(collectionPath, collection));
}

// Backup-before-write so a wipe or corrupt save doesn't take the user's data
// with no way back (#758). Three deep:
//   collection.json.bak    (last good)
//   collection.json.bak.1  (one save ago)
//   collection.json.bak.2  (two saves ago)
// Only call it inside withCollectionLock, before the write.
async function rotateCollectionBackups(collectionPath) {
  const stat = await fsPromises.stat(collectionPath).catch(() => null);
  if (!stat || stat.size === 0) return;
  await fsPromises.rename(`${collectionPath}.bak.1`, `${collectionPath}.bak.2`).catch(() => {});
  await fsPromises.rename(`${collectionPath}.bak`, `${collectionPath}.bak.1`).catch(() => {});
  await fsPromises.copyFile(collectionPath, `${collectionPath}.bak`);
}

// The collection:save handler's work: rotate the backups, then write, as one
// step in the queue, so no other write lands between the two.
function saveCollectionWithBackups(collectionPath, collection, log = console) {
  return withCollectionLock(async () => {
    try {
      await rotateCollectionBackups(collectionPath);
    } catch (backupErr) {
      // Don't fail the save just because the backup rotation hit a snag.
      log.warn('  ⚠️ Backup rotation failed (non-fatal):', backupErr.message);
    }
    await writeCollectionFile(collectionPath, collection);
  });
}

// Read collection.json, change it and write it back, as one step in the
// queue, so no save lands between the read and the write. `update` gets the
// collection as it is on disk, or null when there's none or it can't be read,
// and returns what to write. Used by the sync to apply its changes to the
// collection as it is when it finishes, not as it was when it started
// (#1816, sync-engine/collection-changes.js). Resolves with what was written.
function updateCollectionFile(collectionPath, update) {
  return withCollectionLock(async () => {
    let current = null;
    try {
      current = JSON.parse(await fsPromises.readFile(collectionPath, 'utf8'));
    } catch {
      current = null;
    }
    const next = update(current);
    await writeCollectionFile(collectionPath, next);
    return next;
  });
}

module.exports = { withCollectionLock, writeCollectionAtomic, saveCollectionWithBackups, updateCollectionFile };
