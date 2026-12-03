import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SSH_REMOTE_DEFAULTS, SSH_REMOTE_KEYS } from './settings.mjs';

test('ssh-remote package is installed by default and owns native-ssh-tabs.js', () => {
  const manifest = JSON.parse(readFileSync(join(import.meta.dirname, 'module.json'), 'utf8'));
  assert.equal(manifest.id, 'ssh-remote');
  assert.equal(manifest.defaultInstalled, true);
  assert.equal(existsSync(join(import.meta.dirname, 'native-ssh-tabs.js')), true);
  assert.equal(existsSync(join(import.meta.dirname, 'window-relay.mjs')), true);
  assert.equal(SSH_REMOTE_DEFAULTS.sshServerTabs, true);
  assert.equal(SSH_REMOTE_DEFAULTS.sshCommandPaste, true);
  assert.deepEqual(SSH_REMOTE_KEYS, ['sshServerTabs', 'sshCommandPaste']);
});

test('add-server form requests skip the paste switch, and an unsafe jump host is refused before ssh runs', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { registerModule } = await import('./service.mjs');
  const handlers = new Map();
  const bus = { registerRpc: (_module, name, handler) => handlers.set(name, handler), on() {}, onUnload() {} };
  const dataDir = mkdtempSync(join(tmpdir(), 'agy-ssh-service-'));
  try {
    await registerModule(bus, {
      pluginRoot: join(import.meta.dirname, '..', '..'),
      dataDir,
      home: dataDir,
      settings: { get: () => ({ sshCommandPaste: false }) },
      hubWindows: { list: () => [] }
    });
    const rpcCtx = { sshKind: 'local', resolveHost: async () => '' };
    const key = { alias: 'gpu', host: '10.0.0.9', user: 'root', port: 22, password: 'pw' };
    // Pasted commands stay switched off; the explicit form does not depend on that setting.
    await assert.rejects(() => handlers.get('ssh.installKey')(key, rpcCtx), /SSH 命令识别已关闭/);
    await assert.rejects(() => handlers.get('ssh.saveConfigHost')({ alias: 'gpu', host: '10.0.0.9' }, rpcCtx), /SSH 命令识别已关闭/);
    // The jump host goes into ssh's arguments, so it is validated first; nothing is run or saved here.
    await assert.rejects(() => handlers.get('ssh.installKey')({ ...key, source: 'form', proxyJump: 'jump -oProxyCommand=evil' }, rpcCtx), /无效的 ProxyJump/);
    assert.equal(existsSync(join(dataDir, '.ssh')), false);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
