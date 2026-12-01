// The Plug-Ins page's "update available" mark and the settings dialog's
// Update button read one rule: a newer marketplace version this app can run.
// A newer version that needs a newer app is not an update here; the dialog
// says which Parachord it needs instead (2026-11-30: Amazon Music 1.26.0
// needs 0.9.15, and on 0.9.14 its Update button did nothing).

const fs = require('fs');
const path = require('path');
const { pluginUpdate } = require('../../src/renderer/lib/plugin-update');

const ROOT = path.join(__dirname, '..', '..');

describe('pluginUpdate', () => {
  test('a newer version this app can run is an update', () => {
    expect(pluginUpdate({ version: '1.26.0' }, '1.25.0', '0.9.15'))
      .toEqual({ available: true, version: '1.26.0' });
  });

  test('a newer version that needs a newer app is not, and says which app it needs', () => {
    const entry = { version: '1.26.0', minAppVersion: { desktop: '0.9.15', android: '0.9.14' } };
    expect(pluginUpdate(entry, '1.25.0', '0.9.14'))
      .toEqual({ available: false, version: '1.26.0', requires: '0.9.15' });
  });

  test('versions compare as numbers, not strings', () => {
    expect(pluginUpdate({ version: '1.10.0' }, '1.9.0', '0.9.15').available).toBe(true);
    expect(pluginUpdate({ version: '1.9.0' }, '1.10.0', '0.9.15')).toEqual({ available: false });
  });

  test('the same or an older version is no update', () => {
    expect(pluginUpdate({ version: '1.25.0' }, '1.25.0', '0.9.15')).toEqual({ available: false });
    expect(pluginUpdate({ version: '1.24.0' }, '1.25.0', '0.9.15')).toEqual({ available: false });
  });

  test('no marketplace entry, or no installed version, is no update', () => {
    expect(pluginUpdate(null, '1.25.0', '0.9.15')).toEqual({ available: false });
    expect(pluginUpdate({ version: '1.26.0' }, undefined, '0.9.15')).toEqual({ available: false });
  });

  test('an app that cannot report its version is not held back on that account', () => {
    const entry = { version: '1.26.0', minAppVersion: { desktop: '0.9.15' } };
    expect(pluginUpdate(entry, '1.25.0', null)).toEqual({ available: true, version: '1.26.0' });
  });

  test('another platform\'s floor does not apply on desktop', () => {
    const entry = { version: '1.26.0', minAppVersion: { android: '9.0.0' } };
    expect(pluginUpdate(entry, '1.25.0', '0.9.14').available).toBe(true);
  });
});

describe('every update check uses it', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

  test('no string comparison of plug-in versions is left', () => {
    for (const rel of ['src/renderer/components/settings-page.js', 'src/renderer/components/plugin-settings-dialog.js']) {
      expect(read(rel)).not.toMatch(/\.version\s*>\s*\w+\.version/);
      expect(read(rel)).toMatch(/pluginUpdate\(/);
    }
  });

  test('Update downloads even a bundled plug-in that is already loaded', () => {
    const app = read('src/renderer/app.js');
    const start = app.indexOf('const handleInstallFromMarketplace = async');
    const body = app.slice(start, app.indexOf('const handleInstallFromMarketplace', start + 1) === -1 ? start + 4000 : undefined);
    // The bundled-plug-in shortcut (enable what's loaded) is for installing, never for updating.
    expect(body).toMatch(/if \(builtin && !update\)/);
  });
});
