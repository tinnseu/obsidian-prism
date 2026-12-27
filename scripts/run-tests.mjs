#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');

// Heavy integration / installer-build / long-timer suites skipped in --fast local dev loop
// and isolated into serial Stage 2 in full `npm test` and CI runs.
export const SLOW_INTEGRATION_TESTS = new Set([
  'auto-update.test.mjs',
  'borealis-transitions.test.mjs',
  'bundle.test.mjs',
  'inline-diff-rpc.test.mjs',
  'install-manifest-atomic.test.mjs',
  'installer.test.mjs',
  'macos-installer.test.mjs',
  'omni-server.test.mjs',
  'prompt-suggester.test.mjs',
  'security-daemon.test.mjs',
  'theme-decoupling-and-interop.test.mjs',
  'theme-pack.test.mjs',
  'uninstall-and-storage.test.mjs',
  'v107-beta2-thought-proxy.test.mjs',
  'v107-beta3-installer-hardening.test.mjs',
  'v107-beta3-update-resilience.test.mjs',
  'v107-wave3-daemon-perf.test.mjs',
  'v108-ls-memory-guard.test.mjs',
  'vendor-coexist.test.mjs',
]);

// Timing- / event-loop- / CPU-jitter-sensitive suites isolated into serial Stage 2
// so parallel compiler or bundler workloads never starve millisecond-level assertions.
export const TIMING_SENSITIVE_TESTS = new Set([
  'host-i18n.test.mjs',
  'model-selector-resilience.test.mjs',
  'motion-icons.test.mjs',
  'r2-coldstart-and-v8-pool.test.mjs',
  'telemetry-compact-refresh.test.mjs',
  'thought-and-settings.test.mjs',
  'v107-bundle-cache.test.mjs',
]);

function collectTests(dir, filterFn = () => true) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.test.mjs') && filterFn(d.name))
    .map((d) => path.relative(ROOT, path.join(dir, d.name)))
    .sort();
}

export function resolveStage1Concurrency({ platform = process.platform, arch = process.arch, cpus } = {}) {
  const count = Number.isFinite(cpus)
    ? cpus
    : (typeof os.availableParallelism === 'function' ? os.availableParallelism() : 4);
  const cap = platform === 'darwin' && arch === 'x64' ? 2 : 4;
  return Math.min(cap, Math.max(2, count));
}

export function parseShardSpec(argv = []) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    let raw = null;
    if (typeof arg === 'string' && arg.startsWith('--shard=')) {
      raw = arg.slice('--shard='.length);
    } else if (arg === '--shard' && i + 1 < argv.length) {
      raw = argv[i + 1];
      i += 1;
    }
    if (raw !== null) {
      const m = /^([1-9]\d*)\/([1-9]\d*)$/.exec(String(raw).trim());
      if (!m) {
        throw new Error(`Invalid --shard value "${raw}" (expected K/N with 1 <= K <= N, e.g. --shard=1/2)`);
      }
      const index = Number(m[1]);
      const total = Number(m[2]);
      if (index < 1 || index > total) {
        throw new Error(`Invalid --shard range "${raw}" (shard index ${index} must be <= total ${total})`);
      }
      return { index, total };
    }
  }
  return null;
}

function filterByShard(files, shard) {
  if (!shard || shard.total <= 1) return files;
  return files.filter((_, idx) => idx % shard.total === shard.index - 1);
}

export function buildTestPlan(argv = process.argv.slice(2), envOpts = {}) {
  const args = new Set(argv);
  const allMode = args.has('--all');
  const fastMode = !allMode && args.has('--fast');
  const gatesOnly = !allMode && args.has('--gates');
  const skipGates = !allMode && args.has('--no-gates');
  const shard = parseShardSpec(argv);

  const gateFiles = skipGates ? [] : collectTests(path.join(ROOT, 'test', 'gates'));
  const rootTestFiles = gatesOnly
    ? []
    : collectTests(path.join(ROOT, 'test'), (name) => !fastMode || !SLOW_INTEGRATION_TESTS.has(name));

  const stage1Root = [];
  const allStage2Files = [];
  for (const rel of rootTestFiles) {
    const base = path.basename(rel);
    if (SLOW_INTEGRATION_TESTS.has(base) || TIMING_SENSITIVE_TESTS.has(base)) allStage2Files.push(rel);
    else stage1Root.push(rel);
  }

  const stage1Concurrency = resolveStage1Concurrency(envOpts);
  const stage1Files = filterByShard([...gateFiles, ...stage1Root], shard);
  const stage2Files = filterByShard(allStage2Files, shard);
  const stage2ParallelFiles = stage2Files.filter((f) => !TIMING_SENSITIVE_TESTS.has(path.basename(f)));
  const stage2SerialFiles = stage2Files.filter((f) => TIMING_SENSITIVE_TESTS.has(path.basename(f)));

  return {
    allMode,
    fastMode,
    gatesOnly,
    skipGates,
    shard,
    stage1Concurrency,
    stage2ParallelConcurrency: stage1Concurrency,
    stage1Files,
    stage2Files,
    stage2ParallelFiles,
    stage2SerialFiles,
  };
}

function runStage(files, concurrency) {
  if (files.length === 0) return 0;
  const res = spawnSync(process.execPath, ['--max-old-space-size=1536', '--test', `--test-concurrency=${concurrency}`, ...files], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  return res.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const argv = process.argv.slice(2);
  const plan = buildTestPlan(argv);
  if (plan.stage1Files.length === 0 && plan.stage2Files.length === 0) {
    console.error('No test files matched.');
    process.exit(1);
  }
  if (argv.includes('--plan')) {
    console.log(JSON.stringify(plan, null, 2));
    process.exit(0);
  }

  const s1 = runStage(plan.stage1Files, plan.stage1Concurrency);
  if (s1 !== 0) process.exit(s1);

  const s2p = runStage(plan.stage2ParallelFiles, plan.stage2ParallelConcurrency);
  if (s2p !== 0) process.exit(s2p);

  const s2s = runStage(plan.stage2SerialFiles, 1);
  process.exit(s2s);
}
