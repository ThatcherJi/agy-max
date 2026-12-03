import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEgressTunnels, isPrivateAddress, startEgressProxy } from '../packages/ssh-remote/remote-egress.mjs';
import { REMOTE_PREP_SCRIPT } from '../packages/ssh-remote/remote-max.mjs';
import { installSshKey } from '../packages/ssh-remote/ssh-key.mjs';
import { createSshTabsStore, createWindowRelay } from '../packages/ssh-remote/window-relay.mjs';
import { validateSshDestination } from '../lib/ssh-remote.mjs';

const request = (port, text) => new Promise(resolve => {
  const socket = connect(port, '127.0.0.1', () => socket.write(text));
  let got = '';
  socket.on('data', chunk => {
    got += chunk;
    if (got.includes('pong')) { socket.end(); resolve(got); }
    else if (got.includes('\r\n\r\n') && !got.startsWith('HTTP/1.1 200')) resolve(got);
    else if (got.startsWith('HTTP/1.1 200')) socket.write('ping');
  });
  socket.on('close', () => resolve(got));
});

test('egress proxy refuses this desktop\'s own and private network, and anything but HTTPS', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.9', '172.20.0.1', '169.254.1.1', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', 'not-an-ip'])
    assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ['142.250.72.10', '2607:f8b0:4005:80a::200a']) assert.equal(isPrivateAddress(ip), false, ip);

  const proxy = await startEgressProxy({ env: {}, resolve: async host => (host === 'evil.example' ? '10.0.0.5' : '142.250.72.10') });
  try {
    assert.match(await request(proxy.port, 'CONNECT 127.0.0.1:443 HTTP/1.1\r\n\r\n'), /^HTTP\/1\.1 403/);
    assert.match(await request(proxy.port, 'CONNECT evil.example:443 HTTP/1.1\r\n\r\n'), /^HTTP\/1\.1 403/, 'names resolving to private addresses are refused');
    assert.match(await request(proxy.port, 'CONNECT example.com:22 HTTP/1.1\r\n\r\n'), /^HTTP\/1\.1 403/);
    assert.match(await request(proxy.port, 'GET http://example.com/ HTTP/1.1\r\n\r\n'), /^HTTP\/1\.1 403/);
  } finally { proxy.close(); }
});

test('egress proxy leaves through the desktop\'s upstream proxy when the local language server would', async () => {
  let seen = '';
  const upstream = createServer(socket => socket.once('data', chunk => {
    seen = String(chunk);
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    socket.on('data', data => { if (String(data) === 'ping') socket.write('pong'); });
  }));
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  let address;
  const proxy = await startEgressProxy({ env: { HTTPS_PROXY: `http://127.0.0.1:${upstream.address().port}` }, resolve: async () => address });
  try {
    for (const ip of ['142.250.72.10', '2607:f8b0:4005:80a::200a']) {
      address = ip;
      const reply = await request(proxy.port, 'CONNECT example.com:443 HTTP/1.1\r\n\r\n');
      const target = ip.includes(':') ? `[${ip}]:443` : `${ip}:443`;
      assert.equal(seen, `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
      assert.match(reply, /^HTTP\/1\.1 200[\s\S]*pong$/);
    }
  } finally { proxy.close(); upstream.close(); }
});

test('egress tunnels reverse-forward the fixed remote port, reconnect after drops, and stop for good', () => {
  const spawned = [];
  const timers = [];
  const tunnels = createEgressTunnels({
    sshArgsFor: host => ['-p', '2222', '--', `root@${host}`],
    localPort: () => 5555,
    spawn: (_bin, args) => { const child = new EventEmitter(); child.kill = () => child.emit('exit'); spawned.push({ args, child }); return child; },
    setTimer: (fn, ms) => timers.push({ fn, ms })
  });
  tunnels.ensure('gpu');
  tunnels.ensure('gpu');
  assert.equal(spawned.length, 1, 'one tunnel per host');
  const { args } = spawned[0];
  assert.deepEqual(args.slice(args.indexOf('-R'), args.indexOf('-R') + 2), ['-R', '127.0.0.1:37845:127.0.0.1:5555']);
  assert.ok(args.includes('ExitOnForwardFailure=yes') && args.includes('BatchMode=yes'));
  assert.deepEqual(args.slice(-4), ['-p', '2222', '--', 'root@gpu']);
  spawned[0].child.emit('exit');
  assert.equal(tunnels.active('gpu'), false);
  timers.shift().fn();
  assert.equal(spawned.length, 2, 'restarted after the drop');
  tunnels.stopAll();
  assert.equal(timers.length, 0, 'no restart after stopAll');
});

test('installing the SSH key keeps the password out of argv and leaves no askpass file behind', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agy-key-'));
  mkdirSync(join(home, '.ssh'));
  const calls = [];
  try {
    const result = await installSshKey({
      home, platform: 'linux', targetArgs: ['-p', '17355', '--', 'root@gpu.example'], password: 's3cr3t pass',
      execute: async (bin, args, opts = {}) => {
        calls.push({ bin, args, env: opts.env, askpassExists: opts.env ? existsSync(opts.env.SSH_ASKPASS) : null });
        if (bin === 'ssh-keygen') {
          const file = args[args.indexOf('-f') + 1];
          writeFileSync(file, 'private');
          writeFileSync(`${file}.pub`, 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample antigravity-max\n');
        }
        return { stdout: '' };
      }
    });
    assert.equal(result.identityFile, join(home, '.ssh', 'agy-max_ed25519'));
    const sshCall = calls.find(call => call.bin === 'ssh');
    assert.equal(sshCall.env.AGY_MAX_SSH_PASSWORD, 's3cr3t pass');
    assert.equal(sshCall.env.SSH_ASKPASS_REQUIRE, 'force');
    assert.equal(sshCall.askpassExists, true);
    assert.equal(existsSync(sshCall.env.SSH_ASKPASS), false, 'askpass helper removed afterwards');
    assert.equal(calls.some(call => call.args.join(' ').includes('s3cr3t')), false);
    assert.ok(sshCall.args.at(-1).includes('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample antigravity-max'));
    await assert.rejects(installSshKey({ home, targetArgs: [], password: 'a\nb', execute: async () => ({}) }), /密码格式无效/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('remote prep script routes only the Antigravity server through the tunnel, and only when Google is unreachable', { skip: process.platform === 'win32' }, () => {
  const home = mkdtempSync(join(tmpdir(), 'agy-prep-'));
  const bin = join(home, 'bin');
  mkdirSync(bin);
  const script = join(home, 'prep.sh');
  writeFileSync(script, REMOTE_PREP_SCRIPT);
  const run = curlExit => {
    writeFileSync(join(bin, 'curl'), `#!/bin/sh\nexit ${curlExit}\n`);
    chmodSync(join(bin, 'curl'), 0o755);
    const out = execFileSync('sh', [script, '37845', 'prepare'], { env: { HOME: home, SHELL: '/bin/bash', PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' });
    return JSON.parse(out.trim().split('\n').at(-1).replace('AGY_MAX_PREP=', ''));
  };
  try {
    writeFileSync(join(home, '.profile'), '# user profile\n');
    assert.deepEqual(run(7), { google: 0, running: 0, stale: 0 });
    const envFile = join(home, '.gemini', 'antigravity', 'agy-max-remote-env.sh');
    const sourceEnv = marker => execFileSync('sh', ['-c', `${marker} . "${envFile}"; printf %s "$https_proxy"`], { encoding: 'utf8' });
    assert.equal(sourceEnv('ANTIGRAVITY_RESOLVING_ENVIRONMENT=1;'), 'http://127.0.0.1:37845');
    assert.equal(sourceEnv('unset ANTIGRAVITY_RESOLVING_ENVIRONMENT;'), '', 'ordinary logins keep their own network');
    run(7);
    assert.equal(readFileSync(join(home, '.profile'), 'utf8').match(/agy-max-remote-env\.sh/g).length, 2, 'one guarded source line, added once');
    assert.deepEqual(run(0), { google: 1, running: 0, stale: 0 });
    assert.equal(existsSync(envFile), false, 'hosts that reach Google directly keep no proxy');
    const privateNode = join(home, '.gemini', 'antigravity', 'agy-max-node', 'bin');
    mkdirSync(privateNode, { recursive: true });
    writeFileSync(join(privateNode, 'node'), '#!/bin/sh\n');
    chmodSync(join(privateNode, 'node'), 0o755);
    run(0);
    const pathFor = marker => execFileSync('sh', ['-c', `${marker} PATH=/usr/bin . "${envFile}"; printf %s "$PATH"; printf ' %s' "$https_proxy"`], { encoding: 'utf8', env: { HOME: home } });
    assert.equal(pathFor('ANTIGRAVITY_RESOLVING_ENVIRONMENT=1;'), `${privateNode}:/usr/bin `, 'the server finds the private Node, without a proxy when Google is direct');
    assert.equal(pathFor('unset ANTIGRAVITY_RESOLVING_ENVIRONMENT;'), '/usr/bin ', 'plain logins keep their PATH');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('new connections prepare the network first, and servers started without the proxy are restarted once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-egress-relay-'));
  try {
    const order = [];
    let windows = [{ targetId: 'local', sshHost: '', sshKind: 'local' }];
    const hubWindows = {
      list: () => windows,
      cdpSend: async () => ({}),
      pollNow: async () => {},
      evalIn: async (targetId, expr) => {
        if (expr.includes('sshRemote?.connect')) {
          order.push('connect');
          windows = [...windows.filter(w => w.sshHost !== 'gpu'), { targetId: `gpu-${order.length}`, sshHost: 'gpu', sshKind: 'ssh' }];
          return { ok: true };
        }
        if (expr.includes('getState')) return 'gpu';
        if (expr.includes('electronNative?.close')) { order.push('close'); windows = windows.filter(w => w.targetId !== targetId); }
        return null;
      }
    };
    let prep = { google: 0, running: 0, stale: 0 };
    const relay = createWindowRelay({
      hubWindows, tabsStore: createSshTabsStore({ filePath: join(root, 'tabs.json') }), validateDestination: validateSshDestination,
      home: root, userDataDir: root, sleep: async () => {},
      prepareRemote: async () => { order.push('prepare'); return prep; },
      restartStaleServer: async () => { order.push('restart'); },
      syncRemote: async () => { order.push('sync'); return {}; }
    });
    await relay.switchTo({ sourceTargetId: 'local', callerHost: '', targetHost: 'gpu' });
    assert.deepEqual(order, ['prepare', 'connect']);

    order.length = 0;
    prep = { google: 0, running: 1, stale: 1 };
    const first = windows.find(w => w.sshHost === 'gpu').targetId;
    await relay.provision('gpu', first);
    assert.deepEqual(order, ['prepare', 'sync', 'prepare', 'close', 'restart', 'connect'], 'install Node and Max, close the stale window, restart the server once, reconnect');

    order.length = 0;
    await relay.provision('gpu', windows.find(w => w.sshHost === 'gpu').targetId);
    assert.deepEqual(order, ['prepare', 'sync'], 'never a second automatic restart, even if still stale');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('remote prep script reports a usable system Node, and points the server at a private one', { skip: process.platform === 'win32' }, () => {
  const home = mkdtempSync(join(tmpdir(), 'agy-prep-node-'));
  const bin = join(home, 'bin');
  mkdirSync(bin);
  const script = join(home, 'prep.sh');
  writeFileSync(script, REMOTE_PREP_SCRIPT);
  const fakeNode = path => { writeFileSync(path, '#!/bin/sh\nexit 0\n'); chmodSync(path, 0o755); };
  const run = pathDirs => JSON.parse(execFileSync('sh', [script, '37845', 'node'], { env: { HOME: home, SHELL: '/bin/sh', PATH: pathDirs }, encoding: 'utf8' })
    .trim().split('\n').at(-1).replace('AGY_MAX_PREP=', ''));
  try {
    fakeNode(join(bin, 'node'));
    assert.deepEqual(run(`${bin}:/usr/bin:/bin`), { node: 'system' }, 'set -u must not trip over the optional version argument');
    rmSync(join(bin, 'node'));
    const privateBin = join(home, '.gemini', 'antigravity', 'agy-max-node', 'bin');
    mkdirSync(privateBin, { recursive: true });
    fakeNode(join(privateBin, 'node'));
    assert.deepEqual(run('/usr/bin:/bin'), { node: 'private' });
    assert.match(readFileSync(join(home, '.gemini', 'antigravity', 'agy-max-remote-env.sh'), 'utf8'), /agy-max-node\/bin:\$PATH/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a failed Max install still restarts a server that lacks the proxy or Node, then reports the failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-egress-fail-'));
  try {
    const order = [];
    let windows = [{ targetId: 'local', sshHost: '', sshKind: 'local' }, { targetId: 'gpu-1', sshHost: 'gpu', sshKind: 'ssh' }];
    const relay = createWindowRelay({
      hubWindows: {
        list: () => windows, cdpSend: async () => ({}), pollNow: async () => {},
        evalIn: async (targetId, expr) => {
          if (expr.includes('getState')) return 'gpu';
          if (expr.includes('electronNative?.close')) { order.push('close'); windows = windows.filter(w => w.targetId !== targetId); }
          if (expr.includes('sshRemote?.connect')) { order.push('connect'); windows = [...windows, { targetId: 'gpu-2', sshHost: 'gpu', sshKind: 'ssh' }]; }
          return null;
        }
      },
      tabsStore: createSshTabsStore({ filePath: join(root, 'tabs.json') }), validateDestination: validateSshDestination,
      home: root, userDataDir: root, sleep: async () => {},
      prepareRemote: async () => { order.push('prepare'); return { google: 0, running: 1, stale: 1 }; },
      restartStaleServer: async () => { order.push('restart'); },
      syncRemote: async () => { order.push('sync'); throw Error('Node install failed'); }
    });
    await assert.rejects(relay.provision('gpu', 'gpu-1'), /Node install failed/);
    assert.deepEqual(order, ['prepare', 'sync', 'prepare', 'close', 'restart', 'connect']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
