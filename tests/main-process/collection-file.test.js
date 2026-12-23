// collection.json writes run one at a time (#1814). Two saves running at
// once raced on the shared temp file, so the older collection could land
// last, and each save rotated the three backups (#758).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { withCollectionLock, writeCollectionAtomic, saveCollectionWithBackups } = require('../../main-process/collection-file');

describe('collection.json writes', () => {
  let dir;
  let file;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'collection-file-'));
    file = path.join(dir, 'collection.json');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const read = (p = file) => JSON.parse(fs.readFileSync(p, 'utf8'));

  test('saves asked for together land in the order they were asked for', async () => {
    fs.writeFileSync(file, JSON.stringify({ n: 0 }));
    await Promise.all([1, 2, 3, 4, 5].map(n => saveCollectionWithBackups(file, { n })));
    expect(read()).toEqual({ n: 5 });
    expect(fs.existsSync(`${file}.tmp`)).toBe(false);
  });

  test('each save keeps the one before it as its backup', async () => {
    fs.writeFileSync(file, JSON.stringify({ n: 0 }));
    await Promise.all([1, 2, 3].map(n => saveCollectionWithBackups(file, { n })));
    expect(read(`${file}.bak`)).toEqual({ n: 2 });
    expect(read(`${file}.bak.1`)).toEqual({ n: 1 });
    expect(read(`${file}.bak.2`)).toEqual({ n: 0 });
  });

  test('a sync write waits for a save already running, and the reverse', async () => {
    fs.writeFileSync(file, JSON.stringify({ n: 0 }));
    const order = [];
    let release;
    const held = withCollectionLock(() => new Promise(r => { release = r; }).then(() => order.push('held')));
    const save = saveCollectionWithBackups(file, { n: 1 }).then(() => order.push('save'));
    const sync = writeCollectionAtomic(file, { n: 2 }).then(() => order.push('sync'));
    await new Promise(r => setTimeout(r, 20));
    expect(order).toEqual([]);
    release();
    await Promise.all([held, save, sync]);
    expect(order).toEqual(['held', 'save', 'sync']);
    expect(read()).toEqual({ n: 2 });
  });

  test('a failed write does not stop the ones after it', async () => {
    const failed = writeCollectionAtomic(path.join(dir, 'missing', 'collection.json'), { n: 1 });
    const next = writeCollectionAtomic(file, { n: 2 });
    await expect(failed).rejects.toThrow();
    await next;
    expect(read()).toEqual({ n: 2 });
  });

  test('main.js writes collection.json only through it', () => {
    const main = fs.readFileSync(path.join(__dirname, '../../main.js'), 'utf8');
    expect(main).toMatch(/require\('\.\/main-process\/collection-file'\)/);
    expect(main).not.toMatch(/async function writeCollectionAtomic/);
    expect(main).toMatch(/await saveCollectionWithBackups\(collectionPath, collection\);/);
    expect(main).not.toMatch(/collectionPath\}\.bak\.1`, `\$\{collectionPath\}\.bak\.2`/);
  });
});
