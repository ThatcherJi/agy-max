import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MEMORY_GUARD_DEFAULTS, MEMORY_GUARD_KEYS } from './settings.mjs';

test('memory-guard package manifest and settings schema stay aligned', () => {
  const manifest = JSON.parse(readFileSync(new URL('./module.json', import.meta.url), 'utf8'));
  assert.equal(manifest.id, 'memory-guard');
  assert.equal(manifest.defaultInstalled, true);
  assert.deepEqual(manifest.clientScripts, ['memory-orb.js']);
  assert.deepEqual(MEMORY_GUARD_KEYS, [
    'memoryOrb',
    'memoryOrbMode',
    'memoryOrbUnit',
    'memoryEcoCss',
    'memoryAutoCleanConsole'
  ]);
  assert.equal(MEMORY_GUARD_DEFAULTS.memoryOrb, true);
  assert.equal(MEMORY_GUARD_DEFAULTS.memoryOrbMode, 'float');
  assert.equal(MEMORY_GUARD_DEFAULTS.memoryOrbUnit, 'gb');
});
