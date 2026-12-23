// Apple Silicon builds on main, tags, manual runs, and pull requests that change
// what the Mac build packages or signs (scripts/mac-build-needed.js, the
// `changes` job). Other PRs keep the Mac entry, because it's a required check,
// with `skip`: it runs on Linux with every step skipped. Hosted arm64 Mac
// runners kept running short (#1252, #1251, 2026-12). The Intel build
// cross-compiles on the same arm64 machine, so only releases and manual runs
// build it. A release needs both, because the release job merges the two Mac
// manifests for the auto-updater.
const fs = require('fs');
const path = require('path');

const yml = fs.readFileSync(path.join(__dirname, '../../.github/workflows/build.yml'), 'utf8');
const expr = yml.match(/include: >-\s*\n\s*\$\{\{ fromJSON\(format\('\[\{0\}\{1\}\{2\}\]',\s*\n\s*(.+?) && '(\{.+?\}),?' \|\| '',\s*\n\s*(.+?) && '(\{.+?\}),?' \|\| '(\{.+?\}),?',\s*\n\s*'(.+?)'\)\) \}\}/);
// The build job's text, and its steps (each from "      - name:" to the next).
const buildJob = yml.slice(yml.indexOf('\n  build:\n'), yml.indexOf('\n  release:\n'));
const changesJob = yml.slice(yml.indexOf('\n  changes:\n'), yml.indexOf('\n  build:\n'));
const steps = buildJob.split('\n      - name: ').slice(1);
const stepIf = (step) => (step.match(/^ {8}if: (.+)$/m) || [])[1];

const name = (j) => `build (${j.os}, ${j.platform}, ${j.arch}${j.arch_label ? `, ${j.arch_label}` : ''})`;

describe('the build matrix', () => {
  test('parses', () => {
    expect(expr).not.toBeNull();
  });
  const intel = JSON.parse(expr[2].replace(/,$/, ''));
  const mac = JSON.parse(expr[4].replace(/,$/, ''));
  const macSkipped = JSON.parse(expr[5].replace(/,$/, ''));
  const always = JSON.parse(`[${expr[6]}]`);

  test('only tags and manual runs build Intel', () => {
    expect(expr[1]).toContain("startsWith(github.ref, 'refs/tags/')");
    expect(expr[1]).toContain("github.event_name == 'workflow_dispatch'");
    expect(name(intel)).toBe('build (macos-latest, mac, x64, Intel)');
  });

  test('Apple Silicon builds when the changes job says so, and otherwise keeps its required check', () => {
    expect(expr[3]).toBe("needs.changes.outputs.mac == 'true'");
    expect(name(mac)).toBe('build (macos-latest, mac, arm64, Apple-Silicon)');
    expect(mac.skip).toBeUndefined();
    // Same name, so the "Main" ruleset's required check still reports.
    expect(name(macSkipped)).toBe(name(mac));
    expect(macSkipped).toEqual({ ...mac, skip: true });
  });

  test('Linux and Windows always run, with the job names the required checks use', () => {
    expect(always.map(name)).toEqual([
      'build (ubuntu-latest, linux, x64)',
      'build (windows-latest, win, x64)'
    ]);
  });

  test('every entry has what the build steps read', () => {
    for (const j of [intel, mac, ...always]) {
      expect(Object.keys(j).sort()).toEqual(['arch', 'arch_label', 'os', 'platform']);
    }
  });

  test('a skipped entry runs on Linux and skips every step but its notice', () => {
    expect(buildJob).toMatch(/^ {4}needs: changes$/m);
    expect(buildJob).toContain("    runs-on: ${{ matrix.skip && 'ubuntu-latest' || matrix.os }}");
    const [notice, ...rest] = steps;
    expect(notice.startsWith('Mac build not needed\n')).toBe(true);
    expect(stepIf(notice)).toBe('matrix.skip');
    expect(rest.length).toBeGreaterThan(10);
    for (const step of rest) expect(stepIf(step)).toMatch(/^\$\{\{ !matrix\.skip( && \(.+\))? \}\}$/);
  });

  test('the changes job runs the script with only read access', () => {
    expect(changesJob).toMatch(/permissions:\n\s+contents: read\n\s+pull-requests: read\n\s+outputs:/);
    expect(changesJob).toContain('mac: ${{ steps.check.outputs.mac }}');
    expect(changesJob).toMatch(/id: check\n[\s\S]*PR_NUMBER: \$\{\{ github\.event\.pull_request\.number \}\}\n\s+run: node scripts\/mac-build-needed\.js/);
  });

  test('the release job still requires the builds', () => {
    expect(yml).toMatch(/release:\n\s+needs: build/);
  });
});

describe('the retry workflow', () => {
  const retry = fs.readFileSync(path.join(__dirname, '../../.github/workflows/rerun-unacquired.yml'), 'utf8');

  test('follows the Build workflow by name', () => {
    expect(yml).toMatch(/^name: Build$/m);
    expect(retry).toContain('workflows: [Build]');
    expect(retry).toContain('types: [completed]');
  });

  test('asks only for the permissions it uses', () => {
    expect(retry).toMatch(/permissions:\n\s+actions: write\n\s+checks: read\n\s+contents: read\n\s+pull-requests: read/);
  });

  test('never checks out or runs code from the run it looks at', () => {
    expect(retry).not.toContain('head_sha');
    expect(retry).not.toContain('head_branch }}');
    expect(retry).not.toMatch(/ref:\s/);
  });
});
