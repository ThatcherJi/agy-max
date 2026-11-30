import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { sshProjectMarkerFileExists } from './ssh-projects.mjs';

const ALLOW = Object.freeze({ decision: 'allow' });
const TAIL_BYTES = 65_536;
const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const hash = value => createHash('sha256').update(value).digest('hex');
const plainPath = value => typeof value === 'string' && isAbsolute(value) && resolve(value) === value && !/^[/\\]{2}/.test(value) && !value.includes('\0');
const inside = (root, path) => {
  const rel = relative(root, path);
  return rel && !rel.startsWith('..') && !isAbsolute(rel);
};

export function wholeImageReadPath(payload) {
  const { name, args } = payload?.toolCall || {};
  // shortcut: PNG/JPEG only; extend after verifying that other formats are returned as images by the host.
  return name === 'read_file' && typeof args?.Path === 'string' && /\.(?:png|jpe?g)$/i.test(args.Path)
    && Object.keys(args).length === 1 ? args.Path : null;
}

function versionOf(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

function sessionScope(payload, path, home) {
  const { conversationId, artifactDirectoryPath, transcriptPath, workspacePaths, cwd, stepIdx, toolCall } = payload;
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(conversationId || '') || !Number.isSafeInteger(stepIdx) || stepIdx <= 0
    || typeof toolCall.id !== 'string' || !toolCall.id || !plainPath(path) || !plainPath(cwd)
    || !Array.isArray(workspacePaths) || !workspacePaths.every(plainPath)) return null;

  const roots = [...new Set([cwd, ...workspacePaths])];
  if (roots.some(dir => realpathSync(dir) !== dir || sshProjectMarkerFileExists(dir)) || sshProjectMarkerFileExists(path)) return null;
  const artifacts = join(realpathSync(home), '.gemini', 'antigravity', 'brain', conversationId);
  const transcript = join(artifacts, '.system_generated', 'logs', 'transcript.jsonl');
  if (artifacts !== artifactDirectoryPath || transcript !== transcriptPath || realpathSync(transcript) !== transcript) return null;
  if ((!inside(join(artifacts, 'scratch'), path) && !workspacePaths.some(dir => inside(dir, path))) || realpathSync(path) !== path) return null;
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || stat.size === 0n) return null;
  return { artifacts, transcript, signature: hash(JSON.stringify([path, versionOf(stat), roots])) };
}

function inspectTail(transcript, stepIdx) {
  const fd = openSync(transcript, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.size === 0n || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    const end = Number(stat.size);
    const length = Math.min(end, TAIL_BYTES);
    const bytes = Buffer.alloc(length);
    if (readSync(fd, bytes, 0, length, end - length) !== length || bytes.at(-1) !== 10
      || versionOf(stat) !== versionOf(fstatSync(fd, { bigint: true }))) return null;
    const lines = bytes.toString('utf8').split('\n');
    lines.pop();
    const partialFirst = length < end;
    if (partialFirst) lines.shift();
    let lastIdx = null, checkpoint = -1, checkpointOffset = 0, result;
    let lineOffset = end - length + (partialFirst ? bytes.indexOf(10) + 1 : 0);
    for (const line of lines) {
      const step = JSON.parse(line);
      if (!Number.isSafeInteger(step?.step_index) || typeof step.type !== 'string'
        || (lastIdx !== null && step.step_index !== lastIdx + 1)) return null;
      lastIdx = step.step_index;
      if (step.type === 'CHECKPOINT') { checkpoint = lastIdx; checkpointOffset = lineOffset; }
      if (lastIdx === stepIdx && step.type === 'GENERIC' && (step.status == null || step.status === 'DONE') && !step.error) result = hash(line);
      lineOffset += Buffer.byteLength(line) + 1;
    }
    if (partialFirst && checkpoint < 0) checkpointOffset = null;
    return lastIdx === null ? null : { lastIdx, checkpoint, checkpointOffset, result, file: `${stat.dev}:${stat.ino}` };
  } finally { closeSync(fd); }
}

function ledgerDirectory(artifacts) {
  const scratch = join(artifacts, 'scratch');
  const dir = join(scratch, '.agy-img-compact');
  for (const path of [scratch, dir]) {
    try { mkdirSync(path, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (!lstatSync(path).isDirectory() || realpathSync(path) !== path) throw new Error('Invalid image ledger path');
  }
  return dir;
}

function recordAt(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024) return null;
    return JSON.parse(readFileSync(fd, 'utf8'));
  } finally { closeSync(fd); }
}

function hasImageHeader(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) return false;
    const header = Buffer.alloc(8);
    if (readSync(fd, header, 0, header.length, 0) !== header.length) return false;
    return /\.png$/i.test(path) ? header.equals(PNG_HEADER) : header[0] === 255 && header[1] === 216 && header[2] === 255;
  } finally { closeSync(fd); }
}

export function evaluateImageCompactHook(payload, { settings, home = homedir() } = {}) {
  const event = payload?.hookEventName;
  const fallback = event === 'PreToolUse' ? ALLOW : {};
  const path = wholeImageReadPath(payload);
  if (!path || (event !== 'PreToolUse' && event !== 'PostToolUse') || settings?.enabled === false
    || settings?.imageCompactDedupRead !== true) return fallback;
  try {
    const scope = sessionScope(payload, path, home);
    if (!scope) return fallback;
    const { artifacts, transcript, signature } = scope;
    const { stepIdx, toolCall } = payload;
    const dir = ledgerDirectory(artifacts);
    const proofFile = join(dir, `${signature}.json`);
    const pendingFile = join(dir, `pending-${hash(toolCall.id)}.json`);

    if (event === 'PostToolUse') {
      let pending;
      try { pending = recordAt(pendingFile); } finally { unlinkSync(pendingFile); }
      // The shipped PostToolUse contract supplies the same call ID and an error field if execution failed.
      if (Object.hasOwn(payload, 'error') || pending?.signature !== signature || pending?.stepIdx !== stepIdx) return fallback;
      const tail = inspectTail(transcript, stepIdx);
      if (tail?.result && tail.checkpointOffset != null && tail.checkpoint < stepIdx && hasImageHeader(path)) {
        try { unlinkSync(proofFile); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        writeFileSync(proofFile, JSON.stringify({ stepIdx, result: tail.result, file: tail.file, checkpointOffset: tail.checkpointOffset }), { flag: 'wx', mode: 0o600 });
      }
      return fallback;
    }

    let proof;
    try { proof = recordAt(proofFile); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (Number.isSafeInteger(proof?.stepIdx) && proof.stepIdx < stepIdx) {
      const tail = inspectTail(transcript, proof.stepIdx);
      if (tail?.result && tail.result === proof.result && tail.file === proof.file
        && tail.checkpointOffset === proof.checkpointOffset && tail.checkpoint < proof.stepIdx && tail.lastIdx === stepIdx - 1) {
        return { decision: 'deny', reason: '该图片在当前检查点之后已成功读取且文件未修改。请参考前文图像。' };
      }
    }
    // shortcut: dedup only; add light-image rewrites after the host exposes a pre-rewrite check for the original path's permission.
    writeFileSync(pendingFile, JSON.stringify({ signature, stepIdx }), { flag: 'wx', mode: 0o600 });
  } catch { /* Unrecognized, incomplete or stale host evidence never blocks a read. */ }
  return fallback;
}
