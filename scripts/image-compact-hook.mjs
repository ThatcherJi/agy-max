import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSettingsStore } from '../lib/settings.mjs';
import { evaluateImageCompactHook, wholeImageReadPath } from '../lib/image-compact-hook.mjs';

export function runImageCompactHook(raw, cliEvent = 'PreToolUse', { settings = null } = {}) {
  const fallback = cliEvent === 'PreToolUse' ? { decision: 'allow' } : {};
  try {
    const payload = JSON.parse(raw || '{}');
    if ((payload?.hookEventName && payload.hookEventName !== cliEvent) || !wholeImageReadPath(payload)) return fallback;
    return evaluateImageCompactHook({ ...payload, hookEventName: cliEvent }, { settings: settings || createSettingsStore().get() });
  } catch {
    return fallback;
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
    process.stdout.write(`${JSON.stringify(runImageCompactHook(raw, process.argv[2] || 'PreToolUse'))}\n`);
  });
}
