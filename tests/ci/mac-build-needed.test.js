// scripts/mac-build-needed.js: a pull request builds Mac only when it changes
// what the Mac build packages or signs; every other run always does.
const { macBuildNeeded, touchesMacBuild, MAX_LISTED_FILES } = require('../../scripts/mac-build-needed');

describe('macBuildNeeded', () => {
  test('main, tags and manual runs always build Mac', () => {
    for (const eventName of ['push', 'workflow_dispatch', undefined]) {
      expect(macBuildNeeded({ eventName, files: [] }).needed).toBe(true);
    }
  });

  test('a PR that changes only app code, tests or docs skips it', () => {
    const plan = macBuildNeeded({ eventName: 'pull_request', files: ['src/renderer/app.js', 'tests/sync/x.test.js', 'docs/architecture/sync.md', 'sync-engine/tombstones.js', 'scripts/design-drift.js'] });
    expect(plan).toEqual({ needed: false, reason: 'it changes nothing the Mac build packages or signs' });
  });

  test('a PR that changes the build, packaging, signing or native code builds it', () => {
    for (const file of [
      '.github/workflows/build.yml', 'package.json', 'package-lock.json',
      'build/entitlements.mac.plist', 'native/musickit-helper/main.swift', 'resources/bin/darwin/x',
      'assets/icons/icon.icns', 'scripts/after-sign.js', 'scripts/vmp-sign.js', 'scripts/codesign-retry.sh',
      'scripts/mac-build-needed.js',
    ]) {
      expect(macBuildNeeded({ eventName: 'pull_request', files: ['src/renderer/app.js', file] }).needed).toBe(true);
    }
  });

  test('prefixes match folders, never names that only start the same', () => {
    expect(touchesMacBuild('build/entitlements.mac.plist')).toBe(true);
    expect(touchesMacBuild('build.md')).toBe(false);
    expect(touchesMacBuild('nativeish.js')).toBe(false);
    expect(touchesMacBuild('docs/package.json')).toBe(false);
  });

  test('anything unknown builds it', () => {
    expect(macBuildNeeded({ eventName: 'pull_request', files: null }).needed).toBe(true);
    expect(macBuildNeeded({ eventName: 'pull_request', files: new Array(MAX_LISTED_FILES).fill('src/a.js') }).needed).toBe(true);
  });
});
