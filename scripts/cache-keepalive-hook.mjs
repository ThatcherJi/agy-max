import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSettingsStore } from '../lib/settings.mjs';
import { evaluateCacheKeepAliveHook } from '../lib/cache-keepalive-hook.mjs';

export function runKeepAliveHook(raw, cliEvent = 'PreToolUse', { settings = null, statSize, readLatestTokens } = {}) {
  try {
    const payload = JSON.parse(raw || '{}');
    if (payload && typeof payload === 'object' && !payload.hookEventName && cliEvent) {
      payload.hookEventName = cliEvent;
    }
    const resolvedSettings = settings || createSettingsStore().get();
    return evaluateCacheKeepAliveHook(payload, {
      settings: resolvedSettings,
      ...(statSize ? { statSize } : {}),
      ...(readLatestTokens ? { readLatestTokens } : {})
    });
  } catch {
    return cliEvent === 'PreToolUse' ? { decision: 'allow' } : {};
  }
}

function sameFile(a, b) {
  if (!a || !b) return false;
  try { return realpathSync(a) === realpathSync(b); } catch { return resolve(a) === resolve(b); }
}

const isMain = sameFile(process.argv[1], fileURLToPath(import.meta.url));
if (isMain) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { raw += chunk; });
  process.stdin.on('end', () => {
    const out = runKeepAliveHook(raw, process.argv[2] || 'PreToolUse');
    process.stdout.write(`${JSON.stringify(out)}\n`);
  });
}
