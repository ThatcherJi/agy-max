import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MAX_UPLOAD_CHUNK_BYTES } from './doc-compactor.mjs';

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_CHUNK_BASE64 = 4 * Math.ceil(MAX_UPLOAD_CHUNK_BYTES / 3);
const UPLOAD_TTL_MS = 5 * 60 * 1000;
const RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
const CONVERSATION_ID = /^[a-zA-Z0-9_-]{1,128}$/;
const CONVERSATION_DIRECTORY = /^[a-zA-Z0-9_-]{1,133}$/;
const IMAGE_NAME = /^hd_\d{8}_\d{6}(?:_\d+x\d+)?_[\da-f-]{6,36}\.(?:png|webp|jpg|gif|bmp)$/;
const formats = new Map([
  ['image/png', ['.png', bytes => bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))]],
  ['image/webp', ['.webp', bytes => bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP']],
  ['image/jpeg', ['.jpg', bytes => bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255]],
  ['image/gif', ['.gif', bytes => /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))]],
  ['image/bmp', ['.bmp', bytes => bytes.toString('ascii', 0, 2) === 'BM']]
]);
formats.set('image/jpg', formats.get('image/jpeg'));

function privateChild(parent, name, create = false) {
  const path = join(parent, name);
  if (create) {
    try { mkdirSync(path, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isDirectory() || (process.platform !== 'win32' && (stat.mode & 0o022)) || realpathSync.native(path) !== path) {
    throw new Error('高清原图缓存目录无效');
  }
  return path;
}

export function createHdImagePasteStore(dataDir) {
  const uploads = new Map();

  function rootDir(create = false) {
    if (create) mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const stat = lstatSync(dataDir, { throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isDirectory() || (process.platform !== 'win32' && (stat.mode & 0o022))) throw new Error('插件数据目录无效');
    return privateChild(realpathSync.native(dataDir), 'hd-paste', create);
  }

  function pruneSaved() {
    try {
      const root = rootDir();
      if (!root) return;
      const cutoff = Date.now() - RETENTION_MS;
      for (const directory of readdirSync(root).filter(name => CONVERSATION_DIRECTORY.test(name))) {
        try {
          const dir = privateChild(root, directory);
          if (!dir) continue;
          for (const name of readdirSync(dir).filter(name => IMAGE_NAME.test(name))) {
            try {
              const path = join(dir, name);
              const stat = lstatSync(path, { throwIfNoEntry: false });
              if (stat?.isFile() && stat.mtimeMs <= cutoff) unlinkSync(path);
            } catch {}
          }
          if (!readdirSync(dir).length) rmdirSync(dir);
        } catch {}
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

  function ownedUpload(uploadId, { clientId, clientSignal }) {
    const entry = uploads.get(uploadId);
    if (!entry || entry.clientId !== clientId || entry.clientSignal !== clientSignal) {
      throw new Error('图片上传不存在或已过期');
    }
    return entry;
  }

  pruneSaved();
  const retention = setInterval(pruneSaved, 60 * 60 * 1000).unref();
  return {
    begin({ conversationId = '', mimeType, width, height, totalSize }, { clientId, clientSignal }) {
      if (!clientId || uploads.size >= 4) throw new Error('无法开始图片上传，请稍后重试');
      if (!Number.isInteger(totalSize) || totalSize < 1 || totalSize > MAX_BYTES) throw new Error('高清原图体积超出 20 MiB 上限');
      if (typeof conversationId !== 'string' || (conversationId !== '' && !CONVERSATION_ID.test(conversationId))) {
        throw new Error('会话标识无效');
      }
      if (![width, height].every(value => Number.isSafeInteger(value) && value > 0) || Math.max(width, height) <= 1024) {
        throw new Error('高清原图尺寸无效');
      }
      const format = formats.get(mimeType);
      if (!format) throw new Error('不支持的高清图片格式');
      const uploadId = randomUUID();
      const abort = () => remove(uploadId);
      const directory = conversationId ? `conv-${conversationId}` : 'misc';
      const entry = { clientId, clientSignal, abort, directory, format, width, height, bytes: Buffer.alloc(totalSize), received: 0 };
      uploads.set(uploadId, entry);
      clientSignal?.addEventListener('abort', abort, { once: true });
      refreshExpiry(uploadId, entry);
      return { uploadId };
    },
    append({ uploadId, offset, base64 }, owner) {
      const entry = ownedUpload(uploadId, owner);
      if (!entry.bytes || offset !== entry.received) throw new Error('图片分片偏移量无效');
      if (typeof base64 !== 'string' || !base64.length || base64.length > MAX_CHUNK_BASE64) throw new Error('图片分片大小无效');
      const chunk = Buffer.from(base64, 'base64');
      if (!chunk.length || chunk.length > MAX_UPLOAD_CHUNK_BYTES || chunk.toString('base64') !== base64 || offset + chunk.length > entry.bytes.length) {
        throw new Error('图片分片数据无效');
      }
      chunk.copy(entry.bytes, offset);
      entry.received += chunk.length;
      refreshExpiry(uploadId, entry);
      return { ok: true, received: entry.received };
    },
    save({ uploadId }, owner) {
      const entry = ownedUpload(uploadId, owner);
      if (!entry.bytes || entry.received !== entry.bytes.length) throw new Error('图片分片未上传完整');
      const [extension, matches] = entry.format;
      if (!matches(entry.bytes)) throw new Error('图片内容与格式不匹配');
      const dir = privateChild(rootDir(true), entry.directory, true);
      const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '_');
      const name = `hd_${stamp}_${entry.width}x${entry.height}_${uploadId}${extension}`;
      const path = join(dir, name);
      const fd = openSync(path, 'wx', 0o600);
      try {
        try { writeFileSync(fd, entry.bytes); } finally { closeSync(fd); }
      } catch (error) {
        try { unlinkSync(path); } catch {}
        throw error;
      }
      entry.name = name;
      entry.bytes = null;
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
