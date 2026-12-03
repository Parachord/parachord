const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
global.React = React;
const { ToastRegion, NowPlayingAnnouncer } = require('../../src/renderer/components/toast');
const h = React.createElement;
const html = (el) => renderToStaticMarkup(el);

test('the live region is there even with no toast', () => {
  const out = html(h(ToastRegion, { toast: null }));
  expect(out).toContain('role="status"');
  expect(out).toContain('aria-live="polite"');
  expect(out).toContain('z-index:var(--z-toast)');
});

test('an error toast is an alert with an icon', () => {
  const out = html(h(ToastRegion, { toast: { message: 'Failed', type: 'error' } }));
  expect(out).toContain('role="alert"');
  expect(out).toContain('data-icon="AlertTriangle"');
  expect(out).toContain('Failed');
});

test('a persistent toast can be dismissed; a routine one has no X', () => {
  expect(html(h(ToastRegion, { toast: { message: 'x', persistent: true } }))).toContain('aria-label="Dismiss"');
  expect(html(h(ToastRegion, { toast: { message: 'x' } }))).not.toContain('aria-label="Dismiss"');
});

test('an action renders as a button', () => {
  expect(html(h(ToastRegion, { toast: { message: 'Removed', action: { label: 'Undo', onClick() {} } } }))).toMatch(/<button[^>]*>Undo<\/button>/);
});

test('now playing is announced', () => {
  expect(html(h(NowPlayingAnnouncer, { track: { title: 'Fences', artist: 'Katy Kirby' } }))).toContain('Now playing: Fences by Katy Kirby');
  expect(html(h(NowPlayingAnnouncer, { track: null }))).toContain('aria-live="polite"');
});

// A toast whose text changes in place (the update download's percentage) keeps
// one element: keyed by its `id`, it doesn't replay its entrance each time the
// text changes. Keyed by its message, it flickered on every progress event
// (2026-12-02).
describe('toastKey', () => {
  const { toastKey } = require('../../src/renderer/components/toast');

  test('a toast with an id keeps its key while its text changes', () => {
    expect(toastKey({ id: 'update-download', message: 'Downloading update: 12%' }))
      .toBe(toastKey({ id: 'update-download', message: 'Downloading update: 13%' }));
  });

  test('a toast without an id is new whenever its text or type changes', () => {
    expect(toastKey({ message: 'Saved' })).not.toBe(toastKey({ message: 'Removed' }));
    expect(toastKey({ message: 'x', type: 'error' })).not.toBe(toastKey({ message: 'x', type: 'info' }));
  });

  test('ToastRegion keys the toast with it', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../../src/renderer/components/toast.js'), 'utf8');
    expect(src).toMatch(/key: toastKey\(toast\)/);
  });
});

test('the update download toast keeps one id as its percentage changes', () => {
  const app = require('fs').readFileSync(require('path').join(__dirname, '../../src/renderer/app.js'), 'utf8');
  expect(app).toMatch(/showToast\(`Downloading update[^`]*`, [^\n]*id: 'update-download'/);
  expect(app).toMatch(/setToast\(\{ message, type, action, persistent, duration, id \}\)/);
});
