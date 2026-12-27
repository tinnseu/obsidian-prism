import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { classifyChangedFiles } from '../.github/scripts/ci-changes.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

test('ci-changes fails open to full OS matrix and all CodeQL languages on push, schedule, or git diff error', () => {
  for (const opts of [
    { files: ['README.md'], eventName: 'push' },
    { files: ['README.md'], eventName: 'schedule' },
    { files: [], eventName: 'pull_request' },
    { files: ['README.md'], eventName: 'pull_request', failOpen: true },
  ]) {
    const res = classifyChangedFiles(opts.files, { eventName: opts.eventName, failOpen: opts.failOpen });
    assert.equal(res.docs_only, false);
    assert.deepEqual(res.test_os, ['ubuntu-24.04', 'windows-latest', 'macos-26-intel']);
    assert.equal(res.has_test_os, true);
    assert.equal(res.js_codeql, true);
    assert.equal(res.actions_codeql, true);
    assert.equal(res.csharp_codeql, true);
    assert.equal(res.codeql_languages.length, 3);
  }
});

test('ci-changes gates docs-only PRs off OS test VMs and CodeQL while keeping assets/brand-mark-svg.js classified as JS code', () => {
  const docsRes = classifyChangedFiles(
    ['README.md', 'docs/ROADMAP.md', 'assets/screenshots/hero-dark.webp', 'CHANGELOG.md', '.github/FUNDING.yml'],
    { eventName: 'pull_request' }
  );
  assert.equal(docsRes.docs_only, true);
  assert.equal(docsRes.has_test_os, false);
  assert.deepEqual(docsRes.test_os, []);
  assert.equal(docsRes.has_codeql_languages, false);
  assert.deepEqual(docsRes.codeql_languages, []);

  const jsAssetRes = classifyChangedFiles(['assets/brand-mark-svg.js'], { eventName: 'pull_request' });
  assert.equal(jsAssetRes.docs_only, false);
  assert.equal(jsAssetRes.linux, true);
  assert.equal(jsAssetRes.js_codeql, true);
});

test('ci-changes scopes CSS/workflow, macOS-only, Windows-only, and shared core PRs accurately across CI and CodeQL', () => {
  const cssRes = classifyChangedFiles(['style.css'], { eventName: 'pull_request' });
  assert.deepEqual(cssRes.test_os, ['ubuntu-24.04']);
  assert.equal(cssRes.js_codeql, true);
  assert.equal(cssRes.csharp_codeql, false);
  assert.equal(cssRes.actions_codeql, false);

  const wfRes = classifyChangedFiles(
    ['.github/workflows/ci.yml', '.github/scripts/ci-changes.mjs', 'test/ci-changes.test.mjs'],
    { eventName: 'pull_request' }
  );
  assert.deepEqual(wfRes.test_os, ['ubuntu-24.04']);
  assert.equal(wfRes.js_codeql, true);
  assert.equal(wfRes.actions_codeql, true);
  assert.equal(wfRes.csharp_codeql, false);

  const macRes = classifyChangedFiles(['installer/macos/Setup/main.swift', 'scripts/build-macos.mjs'], {
    eventName: 'pull_request',
  });
  assert.deepEqual(macRes.test_os, ['ubuntu-24.04', 'macos-26-intel']);
  assert.equal(macRes.windows, false);
  assert.equal(macRes.csharp_codeql, false);

  const winRes = classifyChangedFiles(['tools/wgc-scene-bridge/Program.cs', 'installer/setup/Program.cs'], {
    eventName: 'pull_request',
  });
  assert.deepEqual(winRes.test_os, ['ubuntu-24.04', 'windows-latest']);
  assert.equal(winRes.macos, false);
  assert.equal(winRes.csharp_codeql, true);
  assert.equal(winRes.js_codeql, false);

  const coreRes = classifyChangedFiles(['src/daemon/constants.mjs'], { eventName: 'pull_request' });
  assert.deepEqual(coreRes.test_os, ['ubuntu-24.04', 'windows-latest', 'macos-26-intel']);
  assert.equal(coreRes.js_codeql, true);
  assert.equal(coreRes.csharp_codeql, false);
  assert.equal(coreRes.actions_codeql, false);
});

test('ci.yml, codeql.yml, and sync-dlc-catalog.yml wire path gating, unified CI Status check, and scheduled DLC preflight', () => {
  const ciYml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.ok(ciYml.includes('.github/scripts/ci-changes.mjs'));
  assert.ok(ciYml.includes('fromJSON(needs.changes.outputs.test_os_json)'));
  assert.ok(ciYml.includes('needs: [changes, gates, test]'));

  const codeqlYml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'codeql.yml'), 'utf8');
  assert.ok(codeqlYml.includes('.github/scripts/ci-changes.mjs'));
  assert.ok(codeqlYml.includes('fromJSON(needs.changes.outputs.languages_json)'));

  const syncYml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'sync-dlc-catalog.yml'), 'utf8');
  assert.ok(syncYml.includes("if: github.event_name == 'schedule'"));
  assert.ok(syncYml.includes("steps.preflight.outputs.unchanged != 'true'"));
});
