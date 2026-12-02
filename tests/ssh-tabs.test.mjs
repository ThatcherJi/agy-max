import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateSshDestination } from '../lib/ssh-remote.mjs';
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

test('window relay aligns target window bounds, switches in-place, minimizes old window, and keeps remote running on close', async () => {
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
      sleep: async () => {}
    });

    // 1. Auto-discovers open SSH window into tabs
    const snap1 = relay.snapshot('');
    assert.equal(snap1.localOpen, true);
    assert.equal(snap1.tabs.length, 1);
    assert.equal(snap1.tabs[0].host, 'autodl-4090');
    assert.equal(snap1.tabs[0].open, true);

    // 2. Switching from Local -> existing autodl-4090 snaps bounds to {120, 70, 1440, 900}, unminimizes autodl, minimizes Local
    const sw1 = await relay.switchTo({ sourceTargetId: 'win-local', callerHost: '', targetHost: 'autodl-4090' });
    assert.equal(sw1.reused, true);
    assert.deepEqual(windows.get('win-autodl').bounds, { left: 120, top: 70, width: 1440, height: 900, windowState: 'normal' });
    assert.equal(windows.get('win-local').bounds.windowState, 'minimized');

    // 3. Switching from autodl-4090 -> brand-new seeta-a100 connects via Local window, aligns bounds, and minimizes autodl-4090
    windows.get('win-autodl').bounds = { left: 180, top: 90, width: 1500, height: 920, windowState: 'normal' };
    const sw2 = await relay.switchTo({ sourceTargetId: 'win-autodl', callerHost: 'autodl-4090', targetHost: 'seeta-a100' });
    assert.equal(sw2.reused, false);
    assert.deepEqual(windows.get('win-seeta').bounds, { left: 180, top: 90, width: 1500, height: 920, windowState: 'normal' });
    assert.equal(windows.get('win-autodl').bounds.windowState, 'minimized');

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
