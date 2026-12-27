#!/usr/bin/env node
// Path-aware CI & CodeQL change classifier (modeled on pingdotgg/t3code's changes gate).
// Zero external dependencies; fail-open on push/schedule or whenever git diff is unavailable.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_MACOS_RUNNER = 'macos-26-intel';

const CODE_ASSET_EXT_RE = /\.(?:js|mjs|cjs|ts|jsx|tsx|cs|swift|sh|bat|cmd|ps1)$/i;

export function normalizeRelPath(raw) {
  return String(raw || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '');
}

export function isDocOrMetaFile(file) {
  const f = normalizeRelPath(file);
  if (!f) return true;
  if (f.endsWith('.md')) return true;
  if (f.startsWith('docs/')) return true;
  if (f.startsWith('assets/') && !CODE_ASSET_EXT_RE.test(f)) return true;
  if (
    f === 'LICENSE' ||
    f === 'NOTICE' ||
    f === 'CITATION.cff' ||
    f === '.gitignore' ||
    f === '.gitattributes'
  ) {
    return true;
  }
  if (
    f.startsWith('.github/ISSUE_TEMPLATE/') ||
    f.startsWith('.github/PULL_REQUEST_TEMPLATE/') ||
    f === '.github/FUNDING.yml' ||
    f === '.github/labeler.yml' ||
    f === '.github/release-drafter.yml' ||
    f === '.github/workflows/stale.yml'
  ) {
    return true;
  }
  return false;
}

export function isWorkflowOrCiScript(file) {
  const f = normalizeRelPath(file);
  return (
    f.startsWith('.github/workflows/') ||
    f.startsWith('.github/actions/') ||
    f.startsWith('.github/scripts/')
  );
}

export function isCsharpFile(file) {
  const f = normalizeRelPath(file);
  return f.startsWith('tools/wgc-scene-bridge/') || (f.startsWith('installer/') && f.endsWith('.cs'));
}

export function isMacosOnlyFile(file) {
  const f = normalizeRelPath(file);
  return (
    f.startsWith('installer/macos/') ||
    f === 'scripts/build-macos.mjs' ||
    f === 'test/macos-installer.test.mjs'
  );
}

export function isWindowsOnlyFile(file) {
  const f = normalizeRelPath(file);
  return (
    f.startsWith('tools/wgc-scene-bridge/') ||
    f.startsWith('installer/common/') ||
    f.startsWith('installer/setup/') ||
    f.startsWith('installer/watcher/') ||
    f === 'scripts/build-installer.mjs' ||
    f.startsWith('scripts/win/') ||
    f === 'test/installer.test.mjs' ||
    f === 'test/v107-beta3-installer-hardening.test.mjs' ||
    f === 'test/v107-beta3-update-resilience.test.mjs' ||
    f === 'test/gemini-root-junction.test.mjs' ||
    /^test\/win-.*\.test\.mjs$/.test(f)
  );
}

export function isLinuxSufficientFile(file) {
  const f = normalizeRelPath(file);
  if (isDocOrMetaFile(f)) return true;
  if (
    f === 'style.css' ||
    f.startsWith('themes/') ||
    f.startsWith('dlc/') ||
    f.startsWith('workbench/styles/') ||
    (f.startsWith('workbench/') && f.endsWith('.html'))
  ) {
    return true;
  }
  if (f.startsWith('.github/')) return true;
  if (
    f === 'scripts/build-linux.mjs' ||
    f === 'scripts/sync-dlc-theme-catalog.mjs' ||
    f === 'test/v108-linux-support.test.mjs' ||
    f === 'test/linux-release-updater.test.mjs'
  ) {
    return true;
  }
  if (
    f.startsWith('test/') &&
    !isMacosOnlyFile(f) &&
    !isWindowsOnlyFile(f) &&
    f !== 'test/install-manifest-atomic.test.mjs'
  ) {
    return true;
  }
  return false;
}

export function classifyChangedFiles(
  rawFiles,
  {
    eventName = 'pull_request',
    failOpen = false,
    macosRunner = DEFAULT_MACOS_RUNNER,
  } = {}
) {
  const files = Array.isArray(rawFiles)
    ? [...new Set(rawFiles.map(normalizeRelPath).filter(Boolean))]
    : [];

  const buildResult = ({ docsOnly, linux, windows, macos, jsCodeql, actionsCodeql, csharpCodeql, reason }) => {
    const testOs = [];
    if (linux) testOs.push('ubuntu-24.04');
    if (windows) testOs.push('windows-latest');
    if (macos) testOs.push(macosRunner);

    const codeqlLanguages = [];
    if (jsCodeql) codeqlLanguages.push({ language: 'javascript-typescript', 'build-mode': 'none' });
    if (actionsCodeql) codeqlLanguages.push({ language: 'actions', 'build-mode': 'none' });
    if (csharpCodeql) codeqlLanguages.push({ language: 'csharp', 'build-mode': 'none' });

    return {
      reason,
      docs_only: docsOnly,
      linux,
      windows,
      macos,
      has_test_os: testOs.length > 0,
      test_os: testOs,
      js_codeql: jsCodeql,
      actions_codeql: actionsCodeql,
      csharp_codeql: csharpCodeql,
      has_codeql_languages: codeqlLanguages.length > 0,
      codeql_languages: codeqlLanguages,
    };
  };

  if (failOpen || eventName !== 'pull_request' || files.length === 0) {
    return buildResult({
      docsOnly: false,
      linux: true,
      windows: true,
      macos: true,
      jsCodeql: true,
      actionsCodeql: true,
      csharpCodeql: true,
      reason: failOpen ? 'fail_open' : eventName !== 'pull_request' ? `event_${eventName}` : 'empty_diff_fail_open',
    });
  }

  const docsOnly = files.every(isDocOrMetaFile);
  const actionsCodeql = files.some(isWorkflowOrCiScript);
  const csharpCodeql = files.some(isCsharpFile);
  const jsCodeql = files.some((f) => {
    if (f.startsWith('.github/scripts/')) return true;
    if (isDocOrMetaFile(f) || isCsharpFile(f)) return false;
    if (f.startsWith('.github/workflows/') || f.startsWith('.github/actions/')) return false;
    return true;
  });

  if (docsOnly) {
    return buildResult({
      docsOnly: true,
      linux: false,
      windows: false,
      macos: false,
      jsCodeql: false,
      actionsCodeql,
      csharpCodeql: false,
      reason: 'docs_only',
    });
  }

  let needsWindows = false;
  let needsMacos = false;
  for (const f of files) {
    if (isMacosOnlyFile(f)) {
      needsMacos = true;
    } else if (isWindowsOnlyFile(f)) {
      needsWindows = true;
    } else if (!isLinuxSufficientFile(f)) {
      // Shared runtime/daemon/channel/build-common/package.json or unknown path -> fail open to all OSes
      needsWindows = true;
      needsMacos = true;
    }
  }

  return buildResult({
    docsOnly: false,
    linux: true,
    windows: needsWindows,
    macos: needsMacos,
    jsCodeql,
    actionsCodeql,
    csharpCodeql,
    reason: needsWindows && needsMacos ? 'cross_platform' : 'scoped_pr',
  });
}

export function detectChangedFilesFromGit({
  cwd = process.cwd(),
  baseSha = process.env.GITHUB_BASE_SHA || '',
} = {}) {
  const git = (args) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();

  // 1) PR merge commit (`refs/pull/<id>/merge`) with fetch-depth >= 2: HEAD^1 is base tip, HEAD^2 is PR head
  try {
    git(['rev-parse', '--verify', 'HEAD^2']);
    const out = git(['diff', '--name-only', 'HEAD^1', 'HEAD']);
    const list = out.split(/\r?\n/).map(normalizeRelPath).filter(Boolean);
    if (list.length > 0) return { ok: true, source: 'merge_parent_diff', files: list };
  } catch {
    // Not a merge commit or shallow depth 1; try explicit baseSha next
  }

  // 2) Explicit base SHA
  if (baseSha && /^[0-9a-f]{7,40}$/i.test(baseSha)) {
    try {
      git(['cat-file', '-e', `${baseSha}^{commit}`]);
    } catch {
      try {
        git(['fetch', '--no-tags', '--depth=50', 'origin', baseSha]);
      } catch {
        // Ignore fetch error; next diff attempt will trigger fail-open if still unreachable
      }
    }
    try {
      const out = git(['diff', '--name-only', `${baseSha}...HEAD`]);
      const list = out.split(/\r?\n/).map(normalizeRelPath).filter(Boolean);
      if (list.length > 0) return { ok: true, source: 'base_sha_diff', files: list };
    } catch {
      // Fall through to fail-open
    }
  }

  return { ok: false, source: 'git_diff_unavailable', files: [] };
}

function writeGitHubOutputs(result, outputPath = process.env.GITHUB_OUTPUT) {
  const lines = [
    `reason=${result.reason}`,
    `docs_only=${result.docs_only}`,
    `linux=${result.linux}`,
    `windows=${result.windows}`,
    `macos=${result.macos}`,
    `has_test_os=${result.has_test_os}`,
    `test_os_json=${JSON.stringify(result.test_os)}`,
    `js_codeql=${result.js_codeql}`,
    `actions_codeql=${result.actions_codeql}`,
    `csharp_codeql=${result.csharp_codeql}`,
    `has_codeql_languages=${result.has_codeql_languages}`,
    `codeql_languages_json=${JSON.stringify(result.codeql_languages)}`,
  ];
  if (outputPath) {
    fs.appendFileSync(outputPath, `${lines.join('\n')}\n`, 'utf8');
  }
  return lines;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const argv = process.argv.slice(2);
  const eventName = process.env.GITHUB_EVENT_NAME || 'pull_request';
  const filesArgIdx = argv.indexOf('--files');
  let result;

  if (filesArgIdx >= 0 && argv[filesArgIdx + 1] !== undefined) {
    const manualFiles = argv[filesArgIdx + 1].split(',').map(normalizeRelPath).filter(Boolean);
    result = classifyChangedFiles(manualFiles, { eventName });
  } else if (eventName !== 'pull_request') {
    result = classifyChangedFiles([], { eventName });
  } else {
    const detected = detectChangedFilesFromGit();
    console.log(`[ci-changes] source=${detected.source} count=${detected.files.length}`);
    if (detected.files.length > 0) {
      console.log(`[ci-changes] files: ${detected.files.slice(0, 30).join(', ')}`);
    }
    result = classifyChangedFiles(detected.files, {
      eventName,
      failOpen: !detected.ok,
    });
  }

  const emitted = writeGitHubOutputs(result);
  for (const line of emitted) console.log(`[ci-changes] ${line}`);
}
