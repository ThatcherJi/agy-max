import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MAX_UPLOAD_CHUNK_BYTES } from './doc-compactor.mjs';

export const OVERSIZED_PASTE_MAX_BYTES = 32 * 1024 * 1024;
const MAX_DIR_BYTES = 256 * 1024 * 1024;
const MAX_CHUNK_BASE64 = 4 * Math.ceil(MAX_UPLOAD_CHUNK_BYTES / 3);
const UPLOAD_TTL_MS = 5 * 60 * 1000;
const RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
const CONVERSATION_ID = /^[a-zA-Z0-9_-]{1,128}$/;
const CONVERSATION_DIRECTORY = /^[a-zA-Z0-9_-]{1,133}$/;
const PASTE_FILE_NAME = /^pasted_\d{8}_\d{6}_[\da-f-]{6,36}\.txt$/;

function privateChild(parent, name, create = false) {
  const path = join(parent, name);
  if (create) {
    try { mkdirSync(path, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isDirectory() || (process.platform !== 'win32' && (stat.mode & 0o022)) || realpathSync.native(path) !== path) {
    throw new Error('长文本粘贴缓存目录无效');
  }
  return path;
}

export function createOversizedPasteStore(dataDir) {
  const uploads = new Map();

  function rootDir(create = false) {
    if (create) mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const stat = lstatSync(dataDir, { throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isDirectory() || (process.platform !== 'win32' && (stat.mode & 0o022))) throw new Error('插件数据目录无效');
    return privateChild(realpathSync.native(dataDir), 'pasted-text', create);
  }

  function pruneSaved(extraBytes = 0, keepPath = '') {
    try {
      const root = rootDir();
      if (!root) return;
      const cutoff = Date.now() - RETENTION_MS;
      const files = [];
      let totalBytes = extraBytes;
      for (const directory of readdirSync(root).filter(name => CONVERSATION_DIRECTORY.test(name))) {
        const dir = privateChild(root, directory);
        if (!dir) continue;
        for (const name of readdirSync(dir).filter(n => PASTE_FILE_NAME.test(n))) {
          const path = join(dir, name);
          if (path === keepPath) continue;
          const stat = lstatSync(path, { throwIfNoEntry: false });
          if (stat?.isFile()) {
            files.push({ path, dir, size: stat.size, mtimeMs: stat.mtimeMs });
            totalBytes += stat.size;
          }
        }
      }
      files.sort((a, b) => a.mtimeMs - b.mtimeMs);
      const touchedDirs = new Set();
      for (const item of files) {
        if (item.mtimeMs >= cutoff && totalBytes <= MAX_DIR_BYTES) break;
        try {
          unlinkSync(item.path);
          totalBytes -= item.size;
          touchedDirs.add(item.dir);
        } catch {}
      }
      for (const dir of touchedDirs) {
        try { if (!readdirSync(dir).length) rmdirSync(dir); } catch {}
      }
    } catch {}
  }

  function remove(uploadId) {
    const entry = uploads.get(uploadId);
    if (!entry) return;
    uploads.delete(uploadId);
    clearTimeout(entry.expiry);
    entry.clientSignal?.removeEventListener('abort', entry.abort);
  }

  function refreshExpiry(uploadId, entry) {
    clearTimeout(entry.expiry);
    entry.expiry = setTimeout(() => remove(uploadId), UPLOAD_TTL_MS).unref();
  }

  function ownedUpload(uploadId, { clientId, clientSignal } = {}) {
    const key = clientId || 'default';
    const entry = uploads.get(uploadId);
    if (!entry || entry.clientId !== key || entry.clientSignal !== clientSignal) {
      throw new Error('长文本上传不存在或已过期');
    }
    return entry;
  }

  pruneSaved();
  const retention = setInterval(() => pruneSaved(), 60 * 60 * 1000).unref();
  return {
    begin({ conversationId = '', totalSize }, { clientId, clientSignal } = {}) {
      const key = clientId || 'default';
      if (uploads.size >= 4) throw new Error('无法开始长文本保存，请稍后重试');
      if (!Number.isInteger(totalSize) || totalSize < 1 || totalSize > OVERSIZED_PASTE_MAX_BYTES) {
        throw new Error('粘贴文本内容无效或超过 32 MiB');
      }
      if (typeof conversationId !== 'string' || (conversationId !== '' && !CONVERSATION_ID.test(conversationId))) {
        throw new Error('会话标识无效');
      }
      const uploadId = randomUUID();
      const abort = () => remove(uploadId);
      const directory = conversationId ? `conv-${conversationId}` : 'misc';
      const entry = { clientId: key, clientSignal, abort, directory, bytes: Buffer.alloc(totalSize), received: 0 };
      uploads.set(uploadId, entry);
      clientSignal?.addEventListener('abort', abort, { once: true });
      refreshExpiry(uploadId, entry);
      return { uploadId };
    },
    append({ uploadId, offset, base64 }, owner) {
      const entry = ownedUpload(uploadId, owner);
      if (!entry.bytes || offset !== entry.received) throw new Error('长文本分片偏移量无效');
      if (typeof base64 !== 'string' || !base64.length || base64.length > MAX_CHUNK_BASE64) throw new Error('长文本分片大小无效');
      const chunk = Buffer.from(base64, 'base64');
      if (!chunk.length || chunk.length > MAX_UPLOAD_CHUNK_BYTES || chunk.toString('base64') !== base64 || offset + chunk.length > entry.bytes.length) {
        throw new Error('长文本分片数据无效');
      }
      chunk.copy(entry.bytes, offset);
      entry.received += chunk.length;
      refreshExpiry(uploadId, entry);
      return { ok: true, received: entry.received };
    },
    save({ uploadId }, owner) {
      const entry = ownedUpload(uploadId, owner);
      if (!entry.bytes || entry.received !== entry.bytes.length) throw new Error('长文本分片未上传完整');
      const dir = privateChild(rootDir(true), entry.directory, true);
      const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '_');
      const name = `pasted_${stamp}_${uploadId}.txt`;
      const path = join(dir, name);
      const size = entry.bytes.length;
      const fd = openSync(path, 'wx', 0o600);
      try {
        try { writeFileSync(fd, entry.bytes); } finally { closeSync(fd); }
      } catch (error) {
        try { unlinkSync(path); } catch {}
        throw error;
      }
      entry.name = name;
      entry.bytes = null;
      pruneSaved(size, path);
      refreshExpiry(uploadId, entry);
      return { ok: true, uri: pathToFileURL(path).href, name };
    },
    release({ uploadId, keep }, owner) {
      const entry = ownedUpload(uploadId, owner);
      try {
        if (keep === false && entry.name) {
          const root = rootDir();
          const dir = root && privateChild(root, entry.directory);
          const path = dir && join(dir, entry.name);
          if (path && lstatSync(path, { throwIfNoEntry: false })?.isFile()) unlinkSync(path);
        }
      } finally { remove(uploadId); }
      return { ok: true };
    },
    dispose() {
      clearInterval(retention);
      for (const id of uploads.keys()) remove(id);
    }
  };
}
