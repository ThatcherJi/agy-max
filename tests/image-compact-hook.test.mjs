import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { evaluateImageCompactHook } from '../lib/image-compact-hook.mjs';
import { collectPackage } from '../lib/package.mjs';
import { createSettingsStore, DEFAULT_SETTINGS, normalizeSettings } from '../lib/settings.mjs';
import { MODULE_CATALOG } from '../packages/core/catalog.mjs';
import { syncRuntimeModuleIntegrations } from '../packages/core/module-registry.mjs';
import { TELEMETRY_DEFAULTS } from '../packages/telemetry/settings.mjs';

const pluginRoot = fileURLToPath(new URL('..', import.meta.url));
const key = 'agy-max/image-compact';
const hooks = JSON.parse(readFileSync(join(pluginRoot, 'hooks.json')));
const allow = { decision: 'allow' };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lUYAAAAASUVORK5CYII=', 'base64');

function fixture(t, conversationId = '00000000-0000-4000-8000-000000000001') {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'agy-image-hook-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const artifactDirectoryPath = join(home, '.gemini', 'antigravity', 'brain', conversationId);
  const transcriptPath = join(artifactDirectoryPath, '.system_generated', 'logs', 'transcript.jsonl');
  mkdirSync(dirname(transcriptPath), { recursive: true });
  const cwd = join(home, 'project');
  mkdirSync(cwd);
  const path = join(cwd, 'image.png');
  writeFileSync(path, png);
  writeFileSync(transcriptPath, '');
  const opts = { settings: DEFAULT_SETTINGS, home };
  const send = (hookEventName, stepIdx, extra = {}) => evaluateImageCompactHook({
    hookEventName, conversationId, artifactDirectoryPath, transcriptPath, cwd, workspacePaths: [cwd], stepIdx,
    toolCall: { id: `call-${stepIdx}`, name: 'read_file', args: { Path: path } }, ...extra
  }, opts);
  const step = (step_index, type = 'PLANNER_RESPONSE', status = null, extra = {}) =>
    appendFileSync(transcriptPath, `${JSON.stringify({ step_index, type, ...(status ? { status } : {}), ...extra })}\n`);
  return { home, cwd, artifactDirectoryPath, transcriptPath, conversationId, path, send, step, opts };
}

test('requires a successful matching PostToolUse and the same complete checkpoint interval', t => {
  const f = fixture(t);
  f.step(0);
  assert.deepEqual(f.send('PreToolUse', 1), allow);
  f.step(1, 'GENERIC', 'DONE');
  f.step(2);
  assert.deepEqual(f.send('PreToolUse', 3), allow, 'an allowed call is not a completed read');
  f.step(3, 'GENERIC', 'DONE');
  assert.deepEqual(f.send('PostToolUse', 3, { error: 'access denied' }), {});
  f.step(4);
  assert.deepEqual(f.send('PreToolUse', 5), allow);
  f.step(5, 'GENERIC', 'DONE');
  assert.deepEqual(f.send('PostToolUse', 5), {});
  f.step(6);
  assert.equal(f.send('PreToolUse', 7).decision, 'deny');
  assert.deepEqual(f.send('PreToolUse', 7, { conversationId: '00000000-0000-4000-8000-000000000002' }), allow);
  assert.deepEqual(readFileSync(f.path), png);
  f.step(7, 'CHECKPOINT');
  f.step(8);
  assert.deepEqual(f.send('PreToolUse', 9), allow);
  f.send('PreToolUse', 9);
  f.step(9, 'GENERIC');
  f.send('PostToolUse', 9);
  f.step(10);
  assert.equal(f.send('PreToolUse', 11).decision, 'deny');
});

test('changed files, missing/ambiguous trajectory, and unmatched results fail open', t => {
  const f = fixture(t);
  f.step(0);
  f.send('PreToolUse', 1);
  f.step(1, 'GENERIC');
  f.send('PostToolUse', 1, { toolCall: { id: 'other', name: 'read_file', args: { Path: f.path } } });
  f.step(2);
  assert.deepEqual(f.send('PreToolUse', 3), allow);
  f.step(3, 'GENERIC');
  f.send('PostToolUse', 3);
  f.step(4);
  assert.equal(f.send('PreToolUse', 5).decision, 'deny');
  assert.deepEqual(f.send('PreToolUse', 7), allow, 'missing steps could include a checkpoint');
  appendFileSync(f.transcriptPath, '{');
  assert.deepEqual(f.send('PreToolUse', 5), allow);
  writeFileSync(f.transcriptPath, '');
  f.step(3, 'GENERIC', 'DONE', { content: 'different result at same step' });
  f.step(4);
  assert.deepEqual(f.send('PreToolUse', 5), allow);
  f.send('PreToolUse', 5);
  f.step(5, 'GENERIC');
  f.send('PostToolUse', 5);
  f.step(6);
  assert.equal(f.send('PreToolUse', 7).decision, 'deny');
  f.step(7, 'CHECKPOINT');
  f.step(8, 'PLANNER_RESPONSE', 'DONE', { content: '很'.repeat(25_000) });
  f.step(9);
  assert.deepEqual(f.send('PreToolUse', 10), allow, 'a checkpoint outside the tail cannot validate an earlier result');
  f.send('PreToolUse', 10);
  f.step(10, 'GENERIC');
  f.send('PostToolUse', 10);
  f.step(11);
  assert.deepEqual(f.send('PreToolUse', 12), allow, 'an old checkpoint outside the inspected tail cannot validate a deny');
  appendFileSync(f.path, 'changed');
  assert.deepEqual(f.send('PreToolUse', 12), allow);
});

test('text, partial, remote, unsupported and unsafe paths retain native behavior', t => {
  const f = fixture(t);
  const call = (path, args = {}, name = 'read_file') => f.send('PreToolUse', 1, { toolCall: { name, args: { Path: path, ...args }, id: 'call-1' } });
  for (const path of ['source.js', 'image.png', '/nonexistent.png', 'ssh://host/image.png', '//server/share/image.png', join(f.cwd, 'image.webp')]) {
    assert.deepEqual(call(path), allow);
  }
  for (const key of ['StartLine', 'EndLine', 'ByteOffset']) assert.deepEqual(call(f.path, { [key]: 0 }), allow);
  assert.deepEqual(call(f.path, {}, 'ssh_read_file'), allow);
  assert.deepEqual(call(f.path, {}, 'view_file'), allow);
  const outside = join(f.home, 'outside.png');
  writeFileSync(outside, png);
  const linked = join(f.cwd, 'linked.png');
  symlinkSync(outside, linked);
  assert.deepEqual(call(outside), allow);
  assert.deepEqual(call(linked), allow);
  f.step(0);
  f.send('PreToolUse', 1);
  f.step(1, 'GENERIC');
  f.send('PostToolUse', 1);
  f.step(2);
  assert.equal(f.send('PreToolUse', 3).decision, 'deny');
  f.opts.settings = { ...DEFAULT_SETTINGS, imageCompact: false };
  assert.equal(f.send('PreToolUse', 3).decision, 'deny');
  f.opts.settings = { ...DEFAULT_SETTINGS, imageCompactDedupRead: false };
  assert.deepEqual(f.send('PreToolUse', 3), allow);
  f.opts.settings = DEFAULT_SETTINGS;
  writeFileSync(join(f.cwd, '.agy-ssh-project.json'), 'unreadable marker');
  assert.deepEqual(f.send('PreToolUse', 3), allow);
});

test('Context settings defaults, validation and telemetry ownership', t => {
  const { home } = fixture(t);
  const defaults = { imageCompact: true, imageCompactMaxEdge: 1568, imageCompactDedupRead: true, payloadWarnMb: 6 };
  const telemetry = MODULE_CATALOG.find(module => module.id === 'telemetry');
  const store = createSettingsStore(home);
  for (const [key, value] of Object.entries(defaults)) {
    assert.equal(store.get()[key], value);
    assert.equal(TELEMETRY_DEFAULTS[key], value);
    assert.ok(telemetry.settingsKeys.includes(key));
  }
  for (const patch of [{ imageCompact: 1 }, { imageCompactDedupRead: 'false' }, { imageCompactMaxEdge: 1569 }, { payloadWarnMb: 2 }, { payloadWarnMb: 20.1 }]) {
    assert.throws(() => store.set(patch));
    for (const key of Object.keys(patch)) assert.equal(normalizeSettings(patch)[key], defaults[key]);
  }
  assert.equal(store.set({ imageCompact: false, imageCompactDedupRead: false, imageCompactMaxEdge: 2048, payloadWarnMb: 20 }).payloadWarnMb, 20);
  assert.equal(store.set({ imageCompactMaxEdge: 1280, payloadWarnMb: 3 }).imageCompactMaxEdge, 1280);
});

test('pre/post commands and core packaging include the hook and support enable/disable', t => {
  const { home } = fixture(t);
  const packageFiles = collectPackage(pluginRoot).files.map(({ path }) => path);
  assert.ok(packageFiles.includes('scripts/image-compact-hook.mjs'));
  assert.ok(packageFiles.includes('lib/image-compact-hook.mjs'));
  for (const event of ['PreToolUse', 'PostToolUse']) {
    const [{ matcher, hooks: [command] }] = hooks[key][event];
    assert.equal(matcher, 'read_file');
    if (process.platform !== 'win32') {
      const env = { ...process.env, HOME: home, PLUGIN_ROOT: pluginRoot, AGY_PLUGIN_ROOT: '' };
      assert.deepEqual(JSON.parse(execSync(command.command, { input: '{invalid', env })), event === 'PreToolUse' ? allow : {});
    }
  }
  writeFileSync(join(home, 'plugin.json'), '{}');
  writeFileSync(join(home, 'hooks.json'), JSON.stringify(hooks));
  for (const imageCompactHookActive of [true, false]) {
    syncRuntimeModuleIntegrations({ installedPluginDir: home, imageCompactHookActive });
    assert.equal(JSON.parse(readFileSync(join(home, 'hooks.json')))[key].enabled, imageCompactHookActive);
  }
});
