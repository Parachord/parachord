#!/usr/bin/env node
// Does this run need the Mac build? Every push to main, every tag and every
// manual run: yes. A pull request: only when it changes what the Mac build
// packages or signs (MAC_BUILD_PATHS).
//
// Apple Silicon hosted runners keep running short ("Due to capacity
// constraints, jobs targeting macOS arm64 runners may experience longer queue
// times"), and a PR's Mac job could wait an hour across retries without
// starting. Most PRs change only app code, which the Linux and Windows builds
// package the same way, and main builds Mac again right after the merge.
//
// The Mac job is a required check, so it always reports: when this says no,
// build.yml runs it on a Linux runner with every step skipped. Anything
// unexpected (no PR number, an API error, a PR too big to list) says yes.
//
// Run by the `changes` job in .github/workflows/build.yml. To try it:
//   GITHUB_TOKEN=$(gh auth token) GITHUB_REPOSITORY=owner/repo EVENT_NAME=pull_request PR_NUMBER=123 node scripts/mac-build-needed.js

'use strict';

// What the Mac build reads that the Linux and Windows builds don't, or that
// decides how every build is made.
const MAC_BUILD_PATHS = [
  '.github/workflows/build.yml',
  'package.json', // electron-builder's config, the scripts, the dependencies
  'package-lock.json',
  'build/', // entitlements
  'native/', // the MusicKit helper, compiled for Mac only (scripts/build-native.js)
  'resources/', // bin/darwin and the keys the build writes
  'assets/icons/',
  'scripts/build-native.js',
  'scripts/after-sign.js',
  'scripts/after-pack.js',
  'scripts/vmp-sign.js',
  'scripts/notarize.js',
  'scripts/notarize-artifacts.js',
  'scripts/codesign-retry.sh',
  'scripts/write-lastfm-keys.js',
  'scripts/mac-build-needed.js',
];

// The pulls/files API lists at most 3,000 files.
const MAX_LISTED_FILES = 3000;

const touchesMacBuild = (file) => MAC_BUILD_PATHS.some((p) => (p.endsWith('/') ? file.startsWith(p) : file === p));

// { needed, reason }. `files` is the PR's changed paths (renames: both names).
function macBuildNeeded({ eventName, files }) {
  if (eventName !== 'pull_request') return { needed: true, reason: `a ${eventName || 'unknown'} run always builds Mac` };
  if (!Array.isArray(files)) return { needed: true, reason: 'the changed files are unknown' };
  if (files.length >= MAX_LISTED_FILES) return { needed: true, reason: `the PR changes ${files.length}+ files` };
  const hits = files.filter(touchesMacBuild);
  if (hits.length > 0) return { needed: true, reason: `it changes ${hits.slice(0, 5).join(', ')}${hits.length > 5 ? ', …' : ''}` };
  return { needed: false, reason: 'it changes nothing the Mac build packages or signs' };
}

async function changedFiles({ token, repo, prNumber }) {
  const files = [];
  for (let page = 1; page <= MAX_LISTED_FILES / 100; page++) {
    const response = await fetch(`https://api.github.com/repos/${repo}/pulls/${prNumber}/files?per_page=100&page=${page}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
    });
    if (!response.ok) throw new Error(`pulls/${prNumber}/files: HTTP ${response.status}`);
    const batch = await response.json();
    for (const f of batch) {
      files.push(f.filename);
      if (f.previous_filename) files.push(f.previous_filename);
    }
    if (batch.length < 100) break;
  }
  return files;
}

async function main() {
  const { GITHUB_TOKEN, GITHUB_REPOSITORY, EVENT_NAME, PR_NUMBER, GITHUB_OUTPUT } = process.env;
  let plan;
  try {
    const files = EVENT_NAME === 'pull_request' && /^\d+$/.test(PR_NUMBER || '') && GITHUB_TOKEN && GITHUB_REPOSITORY
      ? await changedFiles({ token: GITHUB_TOKEN, repo: GITHUB_REPOSITORY, prNumber: PR_NUMBER })
      : null;
    plan = macBuildNeeded({ eventName: EVENT_NAME, files });
  } catch (err) {
    plan = { needed: true, reason: `couldn't list the changed files (${err.message})` };
  }
  console.log(`Mac build ${plan.needed ? 'needed' : 'not needed'}: ${plan.reason}`);
  if (GITHUB_OUTPUT) require('fs').appendFileSync(GITHUB_OUTPUT, `mac=${plan.needed}\n`);
}

if (require.main === module) {
  // Never fail: the build job needs this one, and a failure here would leave
  // every required check waiting.
  main().catch((err) => {
    console.error(err.message);
    if (process.env.GITHUB_OUTPUT) require('fs').appendFileSync(process.env.GITHUB_OUTPUT, 'mac=true\n');
  });
}

module.exports = { macBuildNeeded, touchesMacBuild, MAC_BUILD_PATHS, MAX_LISTED_FILES };
