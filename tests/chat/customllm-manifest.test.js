/**
 * Custom LLM on the phones (parachord-mobile#398).
 *
 * The plug-in was hidden from the mobile clients by `capabilities.mobile:
 * false` while they had no control for its settings (base URL, dialect, model,
 * max tokens, reasoning effort). parachord-mobile#934 renders those fields by
 * their manifest `type`, so the flag goes and a per-platform floor takes its
 * place: an older phone keeps hiding the plug-in instead of offering one whose
 * sheet it can't fill in.
 *
 * `mobile: false` is the one capabilities value the phones read to hide a
 * plug-in (`PluginManager` filters `capabilities["mobile"] != false`), so
 * absence — not `true` — is how a plug-in says it runs there, matching Amazon
 * Music and Plex.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const axe = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins', 'customllm.axe'), 'utf8'));
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'marketplace-manifest.json'), 'utf8'));
const entry = (catalog.plugins || catalog).find((p) => p.id === 'customllm');

describe('customllm .axe structure', () => {
  test('the version the flag change rides on', () => {
    expect(axe.manifest.id).toBe('customllm');
    expect(axe.manifest.version).toBe('1.1.6');
  });

  test('runs on the phones: no mobile: false, a floor per phone platform', () => {
    // Android 0.9.14 and iOS 0.3.1 are the first builds with the fields
    // parachord-mobile#934 adds (the manifest-driven editor and the config the
    // chat sends); no desktop floor, since desktop has always had them.
    expect(axe.capabilities).not.toHaveProperty('mobile');
    expect(axe.manifest.minAppVersion).toEqual({ android: '0.9.14', ios: '0.3.1' });
  });

  test('still the no-key AI plug-in desktop draws', () => {
    expect(axe.capabilities).toEqual(expect.objectContaining({ generate: true, chat: true }));
    expect(axe.settings.requiresAuth).toBe(false);
  });
});

describe('the marketplace entry on the phones', () => {
  // Only the fields the phones read are checked here: the entry's
  // `capabilities` are editorial, and the AI entries carry a `concerts: true`
  // no `.axe` declares, so it is not a mirror of the plug-in's.
  test('the catalog carries the same floors and no blanket mobile: false', () => {
    expect(entry).toBeTruthy();
    expect(entry.version).toBe(axe.manifest.version);
    expect(entry.minAppVersion).toEqual({ android: '0.9.14', ios: '0.3.1' });
    expect(entry.capabilities).not.toHaveProperty('mobile');
  });
});
