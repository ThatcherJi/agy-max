import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { syncRuntimeModuleIntegrations } from '../packages/core/module-registry.mjs';

test('prompt toggles are written as always-on plugin rule files and removed when off', t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-prompt-rules-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'plugin.json'), '{}');
  mkdirSync(join(dir, 'rules'));
  writeFileSync(join(dir, 'rules', 'AGENTS.md'), '# keep me');
  const stage = join(dir, 'rules', 'agy-max-stage-updates.md');
  const io = join(dir, 'rules', 'agy-max-efficient-io.md');
  const coding = join(dir, 'rules', 'agy-max-pragmatic-coding.md');

  syncRuntimeModuleIntegrations({ installedPluginDir: dir, promptRules: { stageUpdates: true, efficientIO: true, pragmaticCoding: false } });
  assert.match(readFileSync(stage, 'utf8'), /^---\ntrigger: always_on\n---\n\nDuring this task, communicate brief visible progress updates/);
  assert.match(readFileSync(io, 'utf8'), /Reduce unnecessary model round trips/);
  assert.equal(existsSync(coding), false);

  syncRuntimeModuleIntegrations({ installedPluginDir: dir, promptRules: { pragmaticCoding: true } });
  assert.equal(existsSync(stage), false);
  assert.equal(existsSync(io), false);
  assert.match(readFileSync(coding, 'utf8'), /surgical, high-signal engineering/);
  assert.equal(readFileSync(join(dir, 'rules', 'AGENTS.md'), 'utf8'), '# keep me');

  // A dev install that symlinks rules/ to the checkout must never get generated files.
  const linked = mkdtempSync(join(tmpdir(), 'agy-prompt-rules-link-'));
  t.after(() => rmSync(linked, { recursive: true, force: true }));
  writeFileSync(join(linked, 'plugin.json'), '{}');
  mkdirSync(join(linked, 'real-rules'));
  symlinkSync(join(linked, 'real-rules'), join(linked, 'rules'), process.platform === 'win32' ? 'junction' : 'dir');
  syncRuntimeModuleIntegrations({ installedPluginDir: linked, promptRules: { stageUpdates: true } });
  assert.equal(existsSync(join(linked, 'real-rules', 'agy-max-stage-updates.md')), false);
});
