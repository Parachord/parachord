/**
 * A scrobbler that signs you out says so wherever you are. The service ending
 * a session (Last.fm's "Invalid session key" three times in a row, a refused
 * key, ListenBrainz's token) clears the session, turns the scrobbler off and
 * dispatches `scrobbler-auth-error`. The only listener was the scrobbler's own
 * card in Settings, so with Settings closed nothing appeared and plays
 * stopped reaching the service until someone noticed. The app now listens for
 * it too: a toast that stays until dismissed, with a button to the plug-in.
 */
const fs = require('fs');
const path = require('path');

const app = fs.readFileSync(path.join(__dirname, '../../src/renderer/app.js'), 'utf8');

test('the app listens for a scrobbler sign-out, and removes the listener', () => {
  expect(app).toContain("window.addEventListener('scrobbler-auth-error', onSignedOut);");
  expect(app).toContain("return () => window.removeEventListener('scrobbler-auth-error', onSignedOut);");
});

test('it names the service, says what it costs, stays up, and opens the plug-in', () => {
  expect(app).toContain('const name = pluginName(id, id);');
  expect(app).toContain("`${name} signed you out, so it isn’t getting your plays. Sign in again to keep scrobbling.`");
  expect(app).toContain("{ label: `Open ${name}`, onClick: () => openPluginSettingsRef.current?.(id) },");
  expect(app).toMatch(/Sign in again to keep scrobbling\.`[\s\S]{0,200}\{ persistent: true \}/);
});
