#!/usr/bin/env node
// Prewarm sharded 31-channel .bundle-cache and Node 22 V8 compile cache once per CI job
// so 270+ isolated `node --test` worker processes reuse fast-stat hits (<15ms) instead of recompiling cold.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), '..');
const require = createRequire(import.meta.url);

if (process.env.NODE_COMPILE_CACHE) {
  fs.mkdirSync(process.env.NODE_COMPILE_CACHE, { recursive: true });
}
if (process.env.AG_PRISM_BUNDLE_CACHE_PATH) {
  fs.mkdirSync(process.env.AG_PRISM_BUNDLE_CACHE_PATH, { recursive: true });
}

const t0 = Date.now();
const cdp = require(path.join(ROOT, 'cdp.js'));

for (const language of ['auto', 'zh-CN', 'en', 'zh-TW']) {
  cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, language });
}

const allEnabledClassic = {
  ...cdp.DEFAULT_CONFIG,
  themeId: 'classic',
  omniModule: 'on',
  sidebarStudio: 'on',
  hostLocalization: 'on',
  thoughtTranslate: 'ai',
  periodicModelPicker: 'on',
  mascot: 'crab',
  homeLayout: 'studio',
  telemetryModule: 'auto',
  effortSliderModule: 'on',
  contextMenu: true,
  sidebarNavFold: true,
  projectPartitions: 'on',
  userBubbleStyle: 'prism',
  permissionIconTone: 'duotone',
  scrollBottomMotion: 'on',
  sidebarRestyle: true,
  sidePanelVerticalTabs: 'on',
  customCss: 'on',
  promptEnhancer: 'on',
  contextGuard: 'on',
  composerDrafts: 'on',
  hostPerf: 'on',
};

for (const ch of cdp.CHANNEL_REGISTRY) {
  try {
    ch.build(allEnabledClassic);
  } catch {
    // Optional/external channels skip cleanly
  }
}

cdp.buildPeriodicPickerExpression({ ...cdp.DEFAULT_CONFIG, periodicModelPicker: 'standard' });
cdp.buildPeriodicPickerExpression({ ...cdp.DEFAULT_CONFIG, periodicModelPicker: 'keyboard3d' });
cdp.flushPendingBundleCacheSync?.();

const elapsedMs = Date.now() - t0;
console.log(`[prewarm-ci-cache] Warmed Ch1 + ${cdp.CHANNEL_REGISTRY.length} channels in ${elapsedMs}ms`);
