import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// Uses a pasted password once to install Antigravity Max's key, so later SSH work (tunnel, Max install) needs no prompt.
// The password only reaches ssh through the askpass helper's environment; it is never written to disk or argv.
export async function installSshKey({
  targetArgs, password, home = homedir(), platform = process.platform, execute = execFileAsync,
  ssh = platform === 'win32' ? 'ssh.exe' : 'ssh', keygen = platform === 'win32' ? 'ssh-keygen.exe' : 'ssh-keygen'
}) {
  if (typeof password !== 'string' || !password || password.length > 1024 || /[\r\n]/.test(password)) throw Error('密码格式无效');
  const keyPath = join(home, '.ssh', 'agy-max_ed25519');
  if (!existsSync(keyPath)) await execute(keygen, ['-q', '-t', 'ed25519', '-N', '', '-C', 'antigravity-max', '-f', keyPath], { windowsHide: true });
  const publicKey = readFileSync(`${keyPath}.pub`, 'utf8').trim();
  if (!/^ssh-ed25519 [A-Za-z0-9+/=]+ [\w.@-]+$/.test(publicKey)) throw Error('密钥文件异常');
  const dir = mkdtempSync(join(tmpdir(), 'agy-max-askpass-'));
  try {
    // shortcut: the Windows .cmd askpass is untested on real Windows OpenSSH; verify there before relying on it.
    const askpass = join(dir, platform === 'win32' ? 'askpass.cmd' : 'askpass.sh');
    writeFileSync(askpass, platform === 'win32'
      ? `@"${process.execPath}" -e "process.stdout.write(process.env.AGY_MAX_SSH_PASSWORD+'\\n')"\r\n`
      : '#!/bin/sh\nprintf \'%s\\n\' "$AGY_MAX_SSH_PASSWORD"\n', { mode: 0o700 });
    const install = `umask 077; mkdir -p ~/.ssh; k='${publicKey}'; grep -qxF "$k" ~/.ssh/authorized_keys 2>/dev/null || printf '%s\\n' "$k" >> ~/.ssh/authorized_keys`;
    await execute(ssh, ['-T', '-o', 'PubkeyAuthentication=no', '-o', 'PreferredAuthentications=password,keyboard-interactive',
      '-o', 'NumberOfPasswordPrompts=1', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=15',
      '-o', 'ClearAllForwardings=yes', '-o', 'RemoteCommand=none', ...targetArgs, install], {
      timeout: 45000, windowsHide: true,
      env: { ...process.env, SSH_ASKPASS: askpass, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: process.env.DISPLAY || ':0', AGY_MAX_SSH_PASSWORD: password }
    }).catch(error => {
      throw Error(/permission denied/i.test(String(error.stderr)) ? '密码不正确，未能配置免密登录' : '无法用密码登录服务器配置免密登录');
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return { identityFile: keyPath };
}
