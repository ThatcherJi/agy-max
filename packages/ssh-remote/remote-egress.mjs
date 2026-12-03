import { spawn as spawnProcess } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { createServer, connect, isIP } from 'node:net';

// Port the Antigravity server on an SSH host uses as its HTTPS proxy; the tunnel forwards it here.
export const REMOTE_EGRESS_PORT = 37845;

// Loopback, private, link-local, CGNAT and unique-local ranges: remote users must not reach this desktop's network.
export function isPrivateAddress(address) {
  const ip = String(address || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (isIP(ip) === 6) {
    const v4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1];
    if (v4) return isPrivateAddress(v4);
    return ip === '::' || ip === '::1' || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip) || /^ff/.test(ip);
  }
  return true;
}

function parseUpstream(env) {
  const raw = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || '';
  try {
    const url = new URL(raw);
    // shortcut: only plain http:// upstream proxies are chained; add SOCKS when a user's local proxy needs it.
    return url.protocol === 'http:' ? { host: url.hostname, port: Number(url.port) || 80 } : null;
  } catch { return null; }
}

// HTTPS-only (CONNECT) proxy for the SSH tunnel. It leaves this desktop the way the local language
// server does: through the upstream proxy in this process's environment, or directly (TUN/system routing).
export function startEgressProxy({ env = process.env, resolve = host => lookup(host).then(r => r.address) } = {}) {
  const upstream = parseUpstream(env);
  const server = createServer(client => {
    client.setTimeout(30000, () => client.destroy());
    let head = Buffer.alloc(0);
    const onData = async chunk => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) { if (head.length > 8192) client.destroy(); return; }
      client.off('data', onData);
      const [method, target] = head.subarray(0, end).toString('latin1').split(/\s+/);
      const m = /^\[?([^\]]+?)\]?:(\d+)$/.exec(target || '');
      if (method !== 'CONNECT' || !m || Number(m[2]) !== 443) return client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      try {
        const address = isIP(m[1]) ? m[1] : await resolve(m[1]);
        if (isPrivateAddress(address)) return client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        const out = upstream ? connect(upstream.port, upstream.host) : connect(443, address);
        out.once('error', () => client.destroy());
        client.once('error', () => out.destroy());
        out.once('connect', () => {
          if (upstream) out.write(`CONNECT ${m[1]}:443 HTTP/1.1\r\nHost: ${m[1]}:443\r\n\r\n`);
          else client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (head.length > end + 4) out.write(head.subarray(end + 4));
          client.setTimeout(0);
          // With an upstream proxy its own "200" reply reaches the client unchanged.
          client.pipe(out).pipe(client);
        });
      } catch { client.destroy(); }
    };
    client.on('data', onData);
    client.on('error', () => {});
  });
  return new Promise((resolveStart, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolveStart({ port: server.address().port, close: () => server.close() }));
  });
}

// One `ssh -R` per host, kept alive while wanted; the Antigravity server on the host reaches Google through it.
export function createEgressTunnels({ sshArgsFor, localPort, remotePort = REMOTE_EGRESS_PORT, ssh = 'ssh', spawn = spawnProcess, setTimer = setTimeout }) {
  const tunnels = new Map(); // host -> { child, wanted, delay }
  function start(host) {
    const entry = tunnels.get(host);
    if (!entry?.wanted || entry.child) return;
    const args = ['-N', '-T', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3', '-o', 'StrictHostKeyChecking=yes', '-R', `127.0.0.1:${remotePort}:127.0.0.1:${localPort()}`, ...sshArgsFor(host)];
    const child = spawn(ssh, args, { stdio: 'ignore', windowsHide: true });
    entry.child = child;
    entry.startedAt = Date.now();
    child.once('error', () => {});
    child.once('exit', () => {
      entry.child = null;
      if (!entry.wanted) return;
      entry.delay = Date.now() - entry.startedAt > 60000 ? 2000 : Math.min((entry.delay || 1000) * 2, 60000);
      setTimer(() => start(host), entry.delay);
    });
  }
  return {
    ensure(host) {
      if (!tunnels.has(host)) tunnels.set(host, { child: null, wanted: true, delay: 0 });
      tunnels.get(host).wanted = true;
      start(host);
    },
    active: host => Boolean(tunnels.get(host)?.child),
    stopAll() {
      for (const entry of tunnels.values()) { entry.wanted = false; entry.child?.kill(); }
      tunnels.clear();
    }
  };
}
