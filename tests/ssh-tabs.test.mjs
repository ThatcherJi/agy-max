import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateSshDestination } from '../lib/ssh-remote.mjs';
import { createRemoteMaxInstaller } from '../packages/ssh-remote/remote-max.mjs';
import { compareVersions } from '../lib/updates.mjs';
import {
  createSshTabsStore,
  createWindowRelay,
  parseSshConfigHosts,
  readRecentAppSshHosts
} from '../packages/ssh-remote/window-relay.mjs';

function makeTempFixture() {
  const root = mkdtempSync(join(tmpdir(), 'agy-ssh-tabs-'));
  const home = join(root, 'home');
  const userDataDir = join(root, 'userData');
  mkdirSync(join(home, '.ssh'), { recursive: true });
  mkdirSync(userDataDir, { recursive: true });
  return {
    root,
    home,
    userDataDir,
    tabsFile: join(root, 'ssh-tabs.json'),
    clean: () => rmSync(root, { recursive: true, force: true })
  };
}

test('parseSshConfigHosts and readRecentAppSshHosts extract concrete SSH hosts cleanly', () => {
  const parsed = parseSshConfigHosts(`
    Host *
      ServerAliveInterval 15
    Host autodl-4090
      HostName connect.westb.seetacloud.com
      User root
      Port 11430
    Host dev-* !prod
      User ubuntu
    Host seeta-a100
      HostName 10.20.30.40
  `);
  assert.deepEqual(parsed, [
    { alias: 'autodl-4090', host: 'connect.westb.seetacloud.com', user: 'root', port: 11430 },
    { alias: 'seeta-a100', host: '10.20.30.40', user: '', port: 22 }
  ]);

  const f = makeTempFixture();
  try {
    writeFileSync(join(f.userDataDir, 'ssh_windows.json'), JSON.stringify({
      windows: [{ host: 'autodl-4090', configFile: '' }]
    }));
    writeFileSync(join(f.userDataDir, 'app_storage.json'), JSON.stringify({
      'ssh.recentConnections': JSON.stringify([
        { host: 'autodl-4090' },
        { host: 'gpu-lab', configFile: '/custom/ssh_config' }
      ])
    }));
    const recent = readRecentAppSshHosts(f.userDataDir);
    assert.deepEqual(recent, [
      { host: 'autodl-4090', configFile: '' },
      { host: 'gpu-lab', configFile: '/custom/ssh_config' }
    ]);
  } finally {
    f.clean();
  }
});

test('window relay aligns target window bounds, switches in place without minimizing any window, and keeps remote running on close', async () => {
  const f = makeTempFixture();
  try {
    writeFileSync(join(f.home, '.ssh', 'config'), 'Host autodl-4090\n  HostName 1.2.3.4\n  User root\n  Port 2222\n');
    const windows = new Map([
      ['win-local', { targetId: 'win-local', sshHost: '', sshKind: 'local', bounds: { left: 120, top: 70, width: 1440, height: 900, windowState: 'normal' }, windowId: 1 }],
      ['win-autodl', { targetId: 'win-autodl', sshHost: 'autodl-4090', sshKind: 'ssh', bounds: { left: 400, top: 300, width: 1000, height: 700, windowState: 'minimized' }, windowId: 2 }]
    ]);
    const events = [];

    const hubWindows = {
      list: () => [...windows.values()].map(w => ({ targetId: w.targetId, sshHost: w.sshHost, sshKind: w.sshKind })),
      cdpSend: async (targetId, method, params) => {
        const w = windows.get(targetId);
        events.push({ kind: 'cdp', targetId, method, params });
        if (method === 'Browser.getWindowForTarget') {
          return { windowId: w.windowId, bounds: { ...w.bounds } };
        }
        if (method === 'Browser.setWindowBounds') {
          w.bounds = { ...w.bounds, ...params.bounds };
          return {};
        }
        return {};
      },
      evalIn: async (targetId, expr) => {
        events.push({ kind: 'eval', targetId, expr });
        if (expr.includes('sshRemote?.connect')) {
          if (expr.includes('seeta-a100')) {
            windows.set('win-seeta', {
              targetId: 'win-seeta',
              sshHost: 'seeta-a100',
              sshKind: 'ssh',
              bounds: { left: 0, top: 0, width: 1280, height: 800, windowState: 'normal' },
              windowId: 3
            });
          }
          return { ok: true };
        }
        if (expr.includes('electronNative?.close')) {
          windows.delete(targetId);
          return;
        }
        return null;
      },
      pollNow: async () => {}
    };

    const tabsStore = createSshTabsStore({ filePath: f.tabsFile });
    const relay = createWindowRelay({
      hubWindows,
      tabsStore,
      validateDestination: validateSshDestination,
      home: f.home,
      userDataDir: f.userDataDir,
      onProgress: (host, stage) => events.push({ kind: 'progress', host, stage }),
      sleep: async () => {}
    });

    // 1. Auto-discovers open SSH window into tabs
    const snap1 = relay.snapshot('');
    assert.equal(snap1.localOpen, true);
    assert.equal(snap1.tabs.length, 1);
    assert.equal(snap1.tabs[0].host, 'autodl-4090');
    assert.equal(snap1.tabs[0].open, true);

    // 2. Switching from Local -> existing autodl-4090 snaps bounds to {120, 70, 1440, 900}, restores autodl, and leaves Local as is
    const sw1 = await relay.switchTo({ sourceTargetId: 'win-local', callerHost: '', targetHost: 'autodl-4090' });
    assert.equal(sw1.reused, true);
    assert.deepEqual(windows.get('win-autodl').bounds, { left: 120, top: 70, width: 1440, height: 900, windowState: 'normal' });
    assert.equal(windows.get('win-local').bounds.windowState, 'normal');

    // 3. Switching from autodl-4090 -> brand-new seeta-a100 connects via Local window and aligns bounds; autodl-4090 stays put
    windows.get('win-autodl').bounds = { left: 180, top: 90, width: 1500, height: 920, windowState: 'normal' };
    const sw2 = await relay.switchTo({ sourceTargetId: 'win-autodl', callerHost: 'autodl-4090', targetHost: 'seeta-a100' });
    assert.equal(sw2.reused, false);
    // Only a new connection reports steps for the strip's progress bar; raising an open window is instant.
    assert.deepEqual(events.filter(e => e.kind === 'progress').map(e => `${e.host}:${e.stage}`),
      ['prepare', 'connect', 'window', 'done'].map(stage => `seeta-a100:${stage}`));
    assert.deepEqual(windows.get('win-seeta').bounds, { left: 180, top: 90, width: 1500, height: 920, windowState: 'normal' });
    assert.equal(windows.get('win-autodl').bounds.windowState, 'normal');
    // Switching only raises the target: no window is ever minimized, so tiled side-by-side windows stay tiled.
    assert.equal(events.some(e => e.params?.bounds?.windowState === 'minimized' || e.expr?.includes('minimize')), false);

    // 4. Pin seeta-a100, then close only its local window (keepPinnedTab=true): window closes, remote never receives stopServer, tab stays pinned!
    relay.pinTab('seeta-a100', true);
    const closeRes = await relay.closeTab({
      sourceTargetId: 'win-seeta',
      callerHost: 'seeta-a100',
      host: 'seeta-a100',
      mode: 'window',
      keepPinnedTab: true
    });
    assert.equal(closeRes.closedWindow, true);
    assert.equal(closeRes.remoteKeptRunning, true);
    assert.equal(windows.has('win-seeta'), false);
    assert.equal(events.some(e => e.kind === 'eval' && e.expr.includes('stopServer')), false);

    const snapAfterClose = relay.snapshot('autodl-4090');
    const seetaTab = snapAfterClose.tabs.find(t => t.host === 'seeta-a100');
    assert.ok(seetaTab, 'pinned tab remains visible after closing local window');
    assert.equal(seetaTab.open, false);
    assert.equal(seetaTab.pinned, true);
  } finally {
    f.clean();
  }
});

test('server tabs report each window\'s signed-in account, the running server version, and remembered account ignores', async () => {
  const f = makeTempFixture();
  try {
    const accounts = { local: 'Me@Example.com', remote: 'other@example.com' };
    const hubWindows = {
      list: () => [
        { targetId: 'local', sshHost: '', sshKind: 'local' },
        { targetId: 'remote', sshHost: 'gpu-box', sshKind: 'ssh' }
      ],
      evalIn: async (targetId, expr) => {
        if (expr.includes('capabilities')) return accounts[targetId];
        if (expr.includes('getState')) return 'gpu-box';
        return null;
      },
      cdpSend: async () => ({})
    };
    const tabsStore = createSshTabsStore({ filePath: f.tabsFile });
    const relay = createWindowRelay({
      hubWindows, tabsStore, validateDestination: validateSshDestination, home: f.home, userDataDir: f.userDataDir,
      syncRemote: async () => ({ version: '1.4.6', enabled: true, serverVersions: ['2.35.1', '2.36.0', 'bogus'] })
    });
    relay.snapshot('');
    await new Promise(resolve => setTimeout(resolve, 0));
    await relay.provision('gpu-box', 'remote');
    const snap = relay.snapshot('');
    assert.equal(snap.localEmail, 'me@example.com');
    const tab = snap.tabs.find(t => t.host === 'gpu-box');
    assert.equal(tab.email, 'other@example.com');
    assert.equal(tab.serverVersion, '2.36.0');
    assert.equal(tab.maxVersion, '1.4.6');
    assert.equal(tab.ignoreAccount, false);

    relay.ignoreAccount('gpu-box', true);
    assert.equal(relay.snapshot('').tabs.find(t => t.host === 'gpu-box').ignoreAccount, true);
    relay.ignoreAccount('gpu-box', false);
    assert.equal(relay.snapshot('').tabs.find(t => t.host === 'gpu-box').ignoreAccount, false);
  } finally {
    f.clean();
  }
});

test('remote Max sync pushes local settings only when the server differs, and reports server versions', async () => {
  const calls = [];
  let remoteSettings = { language: 'en', efficientIO: false };
  const install = createRemoteMaxInstaller({
    targetOf: () => ({ host: 'user@host', port: '' }),
    configOf: () => ({ configFile: '' }),
    installedBundle: () => ({ version: '1.4.6', bytes: Buffer.from('x') }),
    latestBundle: async () => null,
    compareVersions,
    execute(_exe, args) {
      if (args.at(-1).startsWith('sh -s --')) { const out = Promise.resolve({ stdout: 'AGY_MAX_PREP={"node":"system"}\n' }); out.child = { stdin: { on() {}, end() {} } }; return out; }
      const parts = args.at(-1).split(' ');
      const mode = parts[parts.length - 3];
      const payload = JSON.parse(Buffer.from(parts.at(-1).slice(1, -1), 'base64').toString('utf8'));
      calls.push({ mode, payload });
      if (mode === 'settings') remoteSettings = { ...remoteSettings, ...payload.settings };
      const settings = Object.fromEntries((payload.keys || []).filter(k => k in remoteSettings).map(k => [k, remoteSettings[k]]));
      const out = Promise.resolve({ stdout: 'AGY_MAX_REMOTE=' + JSON.stringify({ version: '1.4.6', enabled: true, serverVersions: ['2.35.1'], settings }) + '\n' });
      out.child = { stdin: { on() {}, end() {} } };
      return out;
    }
  });
  const local = { language: 'zh-CN', efficientIO: true, newerKeyUnknownRemotely: 1 };
  const first = await install('h', { settings: local });
  assert.deepEqual(calls.map(c => c.mode), ['status', 'settings']);
  assert.deepEqual(calls[1].payload.settings, local);
  assert.deepEqual(first.serverVersions, ['2.35.1']);
  calls.length = 0;
  await install('h', { settings: local });
  assert.deepEqual(calls.map(c => c.mode), ['status'], 'no push when the server already matches; unknown keys are ignored');
});

test('SSH Max install uses the connected SSH config, fills missing installs once, and upgrades without downgrading', async () => {
  let version = '';
  let enabled = false;
  const writes = [];
  const local = { version: '1.4.6', bytes: Buffer.from('local') };
  const latest = { version: '1.4.7', bytes: Buffer.from('verified') };
  const install = createRemoteMaxInstaller({
    targetOf: () => ({ host: 'user@host', port: '2222' }),
    configOf: () => ({ configFile: '/path/with spaces/config' }),
    installedBundle: () => local,
    latestBundle: async () => latest,
    compareVersions,
    execute(_exe, args) {
      if (args.at(-1).startsWith('sh -s --')) { const out = Promise.resolve({ stdout: 'AGY_MAX_PREP={"node":"system"}\n' }); out.child = { stdin: { on() {}, end() {} } }; return out; }
      assert.ok(args.includes('StrictHostKeyChecking=yes'));
      assert.ok(args.includes('ClearAllForwardings=yes'), 'helper ssh never takes the tunnel ports from ssh config');
      assert.deepEqual(args.slice(args.indexOf('-F'), -1), ['-F', '/path/with spaces/config', '--', 'user@host']);
      const command = args.at(-1);
      const input = Promise.withResolvers();
      const process = input.promise.then(() => ({ stdout: 'AGY_MAX_REMOTE=' + JSON.stringify({ version, enabled }) + '\n' }));
      process.child = { stdin: {
        on() {},
        end(bytes) {
          if (bytes) {
            writes.push(bytes);
            version = /'1\.4\.7' '[^']*'$/.test(command) ? '1.4.7' : '1.4.6';
            enabled = true;
          }
          input.resolve();
        }
      } };
      return process;
    }
  });
  await Promise.all([install('test'), install('test')]);
  assert.deepEqual(writes, [local.bytes]);
  await install('test', { upgrade: true });
  assert.deepEqual(writes, [local.bytes, latest.bytes]);
  enabled = false;
  await install('test');
  assert.equal(writes.length, 2);
  enabled = true;
  version = '1.4.8';
  assert.equal((await install('test', { upgrade: true })).version, '1.4.8');
  assert.equal(writes.length, 2);
});

test('SSH upgrade syncs Max, respects native cancellation, and reconnects after a confirmed stop', async () => {
  const f = makeTempFixture();
  try {
    const events = [];
    const local = { targetId: 'local-win', sshKind: 'local', sshHost: '' };
    const remote = { targetId: 'remote-win', sshKind: 'ssh', sshHost: 'test-host' };
    const tabsStore = createSshTabsStore({ filePath: f.tabsFile });
    tabsStore.upsert('test-host', { configFile: '/test/ssh.config' });
    let attached = remote;
    let approved = false;
    const hubWindows = {
      list: () => [local, ...(attached ? [attached] : [])],
      async cdpSend(_id, method) {
        if (method === 'Browser.getWindowForTarget') return { windowId: 1, bounds: { left: 20, top: 20, width: 900, height: 700 } };
      },
      async evalIn(_id, call) {
        if (call.includes('getState')) return { connectedHosts: attached ? [attached.sshHost] : [] };
        if (call.includes('stopServer')) {
          events.push('stop');
          if (approved) attached = null;
        } else if (call.includes('sshRemote.connect(')) {
          events.push('connect');
          assert.match(call, /\/test\/ssh\.config/);
          attached = { ...remote, targetId: 'reopened-win' };
          return { ok: true };
        }
      }
    };
    const relay = createWindowRelay({
      hubWindows, tabsStore, validateDestination: validateSshDestination,
      syncRemote: async (host, options) => {
        assert.equal(host, 'test-host');
        assert.equal(options.upgrade, true);
        events.push('sync-max');
        return { version: '1.4.7' };
      }
    });
    assert.deepEqual(await relay.upgrade('test-host'), { ok: true, cancelled: true });
    assert.deepEqual(events, ['sync-max', 'stop']);
    approved = true;
    assert.deepEqual(await relay.upgrade('test-host'), { ok: true, version: '1.4.7' });
    assert.deepEqual(events, ['sync-max', 'stop', 'sync-max', 'stop', 'connect']);
  } finally {
    f.clean();
  }
});
