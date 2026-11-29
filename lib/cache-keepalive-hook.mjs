import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const KEEPALIVE_COMMAND_WAKEUP_SECONDS = 210;
export const KEEPALIVE_TRANSCRIPT_MIN_BYTES = 100_000;
export const KEEPALIVE_MIN_STEP_IDX = 25;

function expandHome(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s === '~') return homedir();
  if (s.startsWith('~/') || s.startsWith('~\\')) return join(homedir(), s.slice(2));
  return resolve(s);
}

function defaultStatSize(filePath) {
  try {
    return statSync(filePath).size;
  } catch {
    return -1;
  }
}

export function isLargeConversationPayload(payload = {}, statSize = defaultStatSize) {
  const txPath = expandHome(payload?.transcriptPath);
  if (txPath) {
    const size = statSize(txPath);
    if (size >= 0) return size >= KEEPALIVE_TRANSCRIPT_MIN_BYTES;
  }
  const artDir = expandHome(payload?.artifactDirectoryPath);
  if (artDir) {
    const size = statSize(join(artDir, '.system_generated', 'logs', 'transcript.jsonl'));
    if (size >= 0) return size >= KEEPALIVE_TRANSCRIPT_MIN_BYTES;
  }
  return Number.isInteger(payload?.stepIdx) && payload.stepIdx >= KEEPALIVE_MIN_STEP_IDX;
}

export function evaluateCacheKeepAliveHook(payload = {}, { settings = null, statSize = defaultStatSize } = {}) {
  const event = String(payload?.hookEventName || 'PreToolUse').trim();
  if (event && event !== 'PreToolUse') return {};
  if (!settings || settings.enabled === false || settings.cacheKeepAlive !== true) {
    return { decision: 'allow' };
  }
  const toolName = String(payload?.toolCall?.name || '').trim();
  if (toolName !== 'run_command') {
    return { decision: 'allow' };
  }
  const args = payload?.toolCall?.args && typeof payload.toolCall.args === 'object' ? payload.toolCall.args : {};
  if (args.IsDaemon === true) {
    return { decision: 'allow' };
  }
  const curTimeout = Number(args.NotificationTimeoutSeconds);
  if (Number.isFinite(curTimeout) && curTimeout > 0 && curTimeout <= KEEPALIVE_COMMAND_WAKEUP_SECONDS) {
    return { decision: 'allow' };
  }
  if (!isLargeConversationPayload(payload, statSize)) {
    return { decision: 'allow' };
  }
  return {
    decision: 'allow',
    overwrite: { NotificationTimeoutSeconds: KEEPALIVE_COMMAND_WAKEUP_SECONDS }
  };
}
