import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const WINDOWS_REPLACE_ERRORS = new Set(['EPERM', 'EACCES', 'EBUSY']);

function renameWithRetry(srcPath, destPath) {
  for (const delay of [0, 10, 25, 50]) {
    if (delay) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    try {
      renameSync(srcPath, destPath);
      return;
    } catch (err) {
      if (process.platform !== 'win32' || !WINDOWS_REPLACE_ERRORS.has(err?.code) || delay === 50) throw err;
    }
  }
}

function writeAtomic(path, content, mode) {
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, content, { encoding: 'utf8', mode, flag: 'wx' });
    renameWithRetry(tmp, path);
  } finally {
    try { unlinkSync(tmp); } catch {}
  }
}

let DatabaseSync;
try {
  ({ DatabaseSync } = process.getBuiltinModule?.('node:sqlite')
    || (typeof import.meta?.url === 'string' && import.meta.url.startsWith('file:')
      ? createRequire(import.meta.url)('node:sqlite')
      : {}));
} catch { /* Optional SQLite sync fallback. */ }

const VALID_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
export const OUTSIDE_OF_PROJECT = 'outside-of-project';

export function normalizeProjectId(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value || value === 'standalone' || value === OUTSIDE_OF_PROJECT) return OUTSIDE_OF_PROJECT;
  if (!VALID_ID_RE.test(value)) throw new Error('目标项目 ID 无效');
  return value;
}

function encodeVarint(num) {
  const bytes = [];
  let v = num >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

// Field 18 on CortexTrajectoryMetadata is project_id (string, wire type 2).
// Strict: throws on truncated varints, overrunning fields, or unknown wire types, so a malformed blob is never rewritten.
function readVarintAt(src, pos) {
  let value = 0;
  for (let shift = 0; shift < 63; shift += 7) {
    if (pos >= src.length) throw new Error('protobuf: truncated varint');
    const b = src[pos++];
    value += (b & 0x7f) * 2 ** shift;
    if (!(b & 0x80)) return { value, pos };
  }
  throw new Error('protobuf: varint too long');
}

export function stripProtoFields(buffer, fieldNumbers) {
  const src = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  const drop = fieldNumbers instanceof Set ? fieldNumbers : new Set(Array.isArray(fieldNumbers) ? fieldNumbers : [fieldNumbers]);
  const chunks = [];
  let i = 0;
  while (i < src.length) {
    const start = i;
    const tag = readVarintAt(src, i);
    i = tag.pos;
    const fn = Math.floor(tag.value / 8);
    const wt = tag.value % 8;
    if (fn === 0) throw new Error('protobuf: invalid field number 0');
    if (wt === 0) i = readVarintAt(src, i).pos;
    else if (wt === 1) i += 8;
    else if (wt === 5) i += 4;
    else if (wt === 2) {
      const len = readVarintAt(src, i);
      i = len.pos + len.value;
    } else throw new Error(`protobuf: unsupported wire type ${wt}`);
    if (i > src.length) throw new Error('protobuf: field overruns buffer');
    if (!drop.has(fn)) chunks.push(src.subarray(start, i));
  }
  return Buffer.concat(chunks);
}

export function patchProtoBytesField(buffer, fieldNumber, nextBytes) {
  const kept = stripProtoFields(buffer, fieldNumber);
  const payload = nextBytes && nextBytes.length > 0
    ? (Buffer.isBuffer(nextBytes) ? nextBytes : Buffer.from(nextBytes))
    : null;
  if (!payload) return kept;
  return Buffer.concat([kept, encodeVarint((fieldNumber << 3) | 2), encodeVarint(payload.length), payload]);
}

export function transformProtoMessageField(buffer, fieldNumber, transformFn) {
  const src = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  const chunks = [];
  let i = 0;
  while (i < src.length) {
    const start = i;
    const tag = readVarintAt(src, i);
    i = tag.pos;
    const fn = Math.floor(tag.value / 8);
    const wt = tag.value % 8;
    if (fn === 0) throw new Error('protobuf: invalid field number 0');
    if (wt === 0) i = readVarintAt(src, i).pos;
    else if (wt === 1) i += 8;
    else if (wt === 5) i += 4;
    else if (wt === 2) {
      const len = readVarintAt(src, i);
      const valStart = len.pos;
      i = valStart + len.value;
      if (i > src.length) throw new Error('protobuf: field overruns buffer');
      if (fn === fieldNumber) {
        const nextSub = transformFn(src.subarray(valStart, i));
        const subBuf = Buffer.isBuffer(nextSub) ? nextSub : Buffer.from(nextSub || []);
        chunks.push(encodeVarint((fieldNumber << 3) | 2), encodeVarint(subBuf.length), subBuf);
        continue;
      }
    } else throw new Error(`protobuf: unsupported wire type ${wt}`);
    if (i > src.length) throw new Error('protobuf: field overruns buffer');
    chunks.push(src.subarray(start, i));
  }
  return Buffer.concat(chunks);
}

export function patchProtoStringField(buffer, fieldNumber, nextValue) {
  const encoded = typeof nextValue === 'string' && nextValue.length > 0 ? Buffer.from(nextValue, 'utf8') : null;
  return patchProtoBytesField(buffer, fieldNumber, encoded);
}

function normalizeLocalFolderUri(raw) {
  const val = typeof raw === 'string' ? raw.trim() : '';
  if (!val || !val.startsWith('file://')) return '';
  const low = val.toLowerCase();
  if (low.includes('/ssh-projects/') || low.includes('\\ssh-projects\\') || low.includes('/sidecar_data/') || low.includes('\\sidecar_data\\')) {
    return '';
  }
  return val;
}

export function encodeWorkspaceMetadata(folderUri) {
  const clean = normalizeLocalFolderUri(folderUri);
  if (!clean) return Buffer.alloc(0);
  const wsUri = clean.replace(/^(file:\/\/\/[a-zA-Z])%3[aA]/, '$1:');
  const uriBytes = Buffer.from(wsUri, 'utf8');
  return Buffer.concat([
    encodeVarint((1 << 3) | 2), encodeVarint(uriBytes.length), uriBytes,
    encodeVarint((3 << 3) | 2), encodeVarint(0)
  ]);
}

export function patchTrajectoryMetadataForProject(buffer, projectId, folderUri = '') {
  const isOutside = projectId === OUTSIDE_OF_PROJECT;
  const cleanFolder = isOutside ? '' : normalizeLocalFolderUri(folderUri);
  if (isOutside) {
    return patchProtoStringField(stripProtoFields(buffer, [1, 7]), 18, OUTSIDE_OF_PROJECT);
  }
  let next = patchProtoStringField(buffer, 18, projectId);
  if (cleanFolder) {
    next = patchProtoBytesField(next, 1, encodeWorkspaceMetadata(cleanFolder));
    next = patchProtoStringField(next, 7, cleanFolder);
  }
  return next;
}

export function patchRawSummaryForProject(buffer, projectId, folderUri = '') {
  const isOutside = projectId === OUTSIDE_OF_PROJECT;
  const cleanFolder = isOutside ? '' : normalizeLocalFolderUri(folderUri);
  let next = isOutside
    ? stripProtoFields(buffer, 9)
    : (cleanFolder ? patchProtoBytesField(buffer, 9, encodeWorkspaceMetadata(cleanFolder)) : (Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || [])));
  next = transformProtoMessageField(next, 17, metaBuf => patchTrajectoryMetadataForProject(metaBuf, projectId, cleanFolder));
  return next;
}

// Unescapes Go/C++ protobuf text-format strings (both raw UTF-8 and \ooo octal byte runs).
export function unescapePbtxtString(raw) {
  if (typeof raw !== 'string' || !raw.includes('\\')) return raw || '';
  const bytes = [];
  let out = '';
  const flushBytes = () => {
    if (bytes.length) {
      out += Buffer.from(bytes).toString('utf8');
      bytes.length = 0;
    }
  };
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== '\\' || i + 1 >= raw.length) {
      flushBytes();
      out += raw[i];
      continue;
    }
    const next = raw[i + 1];
    if (next >= '0' && next <= '7') {
      let oct = next;
      let step = 1;
      while (step < 3 && i + 1 + step < raw.length && raw[i + 1 + step] >= '0' && raw[i + 1 + step] <= '7') {
        oct += raw[i + 1 + step];
        step++;
      }
      bytes.push(parseInt(oct, 8) & 0xff);
      i += step;
      continue;
    }
    if (next === 'x' && i + 3 < raw.length && /^[0-9a-fA-F]{2}$/.test(raw.slice(i + 2, i + 4))) {
      bytes.push(parseInt(raw.slice(i + 2, i + 4), 16));
      i += 3;
      continue;
    }
    flushBytes();
    i++;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else out += next;
  }
  flushBytes();
  return out;
}

export function parseAnnotationPbtxt(text) {
  const src = String(text || '');
  let title = '';
  const topTitleMatch = src.match(/(?:^|\s)title:\s*"((?:\\.|[^"\\])*)"/);
  if (topTitleMatch) title = unescapePbtxtString(topTitleMatch[1]).trim();

  const sideQuestionIds = [];
  for (const m of src.matchAll(/side_question_cascade_ids:\s*"((?:\\.|[^"\\])*)"/g)) {
    const id = unescapePbtxtString(m[1]).trim();
    if (VALID_ID_RE.test(id) && !sideQuestionIds.includes(id)) sideQuestionIds.push(id);
  }

  const sideQuestionTitles = {};
  for (const m of src.matchAll(/side_question_titles:\s*\{\s*key:\s*"((?:\\.|[^"\\])*)"\s+value:\s*"((?:\\.|[^"\\])*)"\s*\}/g)) {
    const id = unescapePbtxtString(m[1]).trim();
    const val = unescapePbtxtString(m[2]).replace(/\s+/g, ' ').trim();
    if (VALID_ID_RE.test(id) && val) sideQuestionTitles[id] = val;
  }

  return { title, sideQuestionIds, sideQuestionTitles };
}

function readSideQuestionDbStats(appDir, sqId, proto) {
  if (!DatabaseSync || !appDir || !VALID_ID_RE.test(sqId)) return null;
  const dbPath = join(appDir, 'conversations', `${sqId}.db`);
  if (!existsSync(dbPath)) return null;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=800;');
    const cols = db.prepare('PRAGMA table_info(steps)').all().map(c => c.name);
    if (!cols.includes('idx') || !cols.includes('metadata')) return null;
    const hasPayload = cols.includes('step_payload');
    const hasType = cols.includes('step_type');
    const rows = db.prepare(
      `SELECT idx, metadata${hasType ? ', step_type' : ''}${hasPayload ? ', step_payload' : ''} FROM steps ORDER BY idx`
    ).all();
    let createdAtSec = 0;
    let updatedAtSec = 0;
    let lastUserPrompt = '';
    if (proto) {
      const { fields, first, milliseconds, nested, string } = proto;
      for (const row of rows) {
        if (row.metadata) {
          try {
            const f = fields(row.metadata);
            const cMs = milliseconds(first(f, 1)) || 0;
            const fMs = milliseconds(first(f, 7)) || milliseconds(first(f, 8)) || milliseconds(first(f, 6)) || cMs;
            if (cMs > 0 && (!createdAtSec || cMs / 1000 < createdAtSec)) createdAtSec = Math.floor(cMs / 1000);
            if (fMs > 0 && fMs / 1000 > updatedAtSec) updatedAtSec = Math.floor(fMs / 1000);
          } catch {}
        }
        // Fallback prompt snippet if backend AI title has not written side_question_titles yet
        if (hasPayload && row.step_payload && (!hasType || row.step_type === 14 || row.step_type === 1)) {
          try {
            const p = fields(row.step_payload);
            const userStep = p.has(14) ? nested(p, 14) : p;
            for (const itemBytes of userStep.get(1) || []) {
              const item = fields(itemBytes);
              const txt = string(item, 1).replace(/^\/btw\b\s*/i, '').replace(/\s+/g, ' ').trim();
              if (txt) lastUserPrompt = txt.slice(0, 64);
            }
          } catch {}
        }
      }
    }
    return {
      stepCount: rows.length || 1,
      createdAtSec,
      updatedAtSec: updatedAtSec || createdAtSec,
      fallbackPrompt: lastUserPrompt
    };
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch {}
  }
}

// Parsed annotations per directory, keyed by file name and reused while the file's mtime and size are unchanged.
const annotationCache = new Map();

function readAnnotations(annDir, files) {
  let cache = annotationCache.get(annDir);
  if (!cache) annotationCache.set(annDir, cache = new Map());
  const seen = new Set();
  const parsedById = new Map();
  for (const file of files) {
    if (!file.endsWith('.pbtxt')) continue;
    const cid = file.slice(0, -6);
    if (!VALID_ID_RE.test(cid)) continue;
    seen.add(file);
    try {
      const path = join(annDir, file);
      const st = statSync(path);
      let entry = cache.get(file);
      if (!entry || entry.mtimeMs !== st.mtimeMs || entry.size !== st.size) {
        const text = readFileSync(path, 'utf8');
        const relevant = text.includes('side_question_') || text.includes('title:');
        entry = { mtimeMs: st.mtimeMs, size: st.size, parsed: relevant ? parseAnnotationPbtxt(text) : null };
        cache.set(file, entry);
      }
      if (entry.parsed) parsedById.set(cid, entry.parsed);
    } catch { cache.delete(file); }
  }
  for (const file of cache.keys()) if (!seen.has(file)) cache.delete(file);
  return parsedById;
}

export function pruneSideQuestionFromPbtxtText(text, sqId) {
  const src = String(text || '');
  if (!src || !sqId) return src;
  const escaped = sqId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const idRe = new RegExp(`\\s*side_question_cascade_ids:\\s*"${escaped}"`, 'g');
  const titleRe = new RegExp(`\\s*side_question_titles:\\s*\\{\\s*key:\\s*"${escaped}"\\s+value:\\s*"(?:\\\\.|[^"\\\\])*"\\s*\\}`, 'g');
  const next = src.replace(idRe, '').replace(titleRe, '');
  if (next === src) return src;
  return next.trim() ? `${next.trim()}\n` : '';
}

export function removeAsideFromAppDir(appDir, sqId, parentId = '') {
  if (!appDir || !VALID_ID_RE.test(sqId)) return false;
  let touched = false;
  const convDir = join(appDir, 'conversations');
  for (const suffix of ['.db', '.db-wal', '.db-shm']) {
    const p = join(convDir, `${sqId}${suffix}`);
    if (existsSync(p)) {
      try { unlinkSync(p); touched = true; } catch {}
    }
  }
  const annDir = join(appDir, 'annotations');
  if (existsSync(annDir)) {
    const ownAnn = join(annDir, `${sqId}.pbtxt`);
    if (existsSync(ownAnn)) {
      try { unlinkSync(ownAnn); touched = true; } catch {}
    }
    let files = [];
    try { files = readdirSync(annDir).filter(f => f.endsWith('.pbtxt')); } catch {}
    const ordered = parentId && VALID_ID_RE.test(parentId)
      ? [`${parentId}.pbtxt`, ...files.filter(f => f !== `${parentId}.pbtxt`)]
      : files;
    for (const file of ordered) {
      const fullPath = join(annDir, file);
      if (!existsSync(fullPath)) continue;
      try {
        const raw = readFileSync(fullPath, 'utf8');
        if (!raw.includes(sqId)) continue;
        const next = pruneSideQuestionFromPbtxtText(raw, sqId);
        if (next !== raw) {
          writeAtomic(fullPath, next);
          touched = true;
        }
      } catch {}
    }
    annotationCache.delete(annDir);
  }
  return touched;
}

export function readBtwMetadata(appDir, excludedIds = [], proto = null) {
  const btwMeta = {};
  if (!appDir) return btwMeta;
  const annDir = join(appDir, 'annotations');
  if (!existsSync(annDir)) return btwMeta;
  const excluded = new Set(Array.isArray(excludedIds) ? excludedIds : []);

  let files = [];
  try { files = readdirSync(annDir); } catch { return btwMeta; }
  const parsedById = readAnnotations(annDir, files);

  for (const [parentId, parsed] of parsedById.entries()) {
    if (!parsed.sideQuestionIds.length) continue;
    for (const sqId of parsed.sideQuestionIds) {
      if (excluded.has(sqId)) continue;
      const ownAnn = parsedById.get(sqId);
      const dbStats = readSideQuestionDbStats(appDir, sqId, proto);
      // Only include side questions whose trajectory still exists on disk or has a recorded title
      if (!dbStats && !ownAnn && !parsed.sideQuestionTitles[sqId]) continue;
      const hasBackendSummary = Boolean(ownAnn?.title || parsed.sideQuestionTitles[sqId]);
      const title = ownAnn?.title || parsed.sideQuestionTitles[sqId] || dbStats?.fallbackPrompt || '';
      btwMeta[sqId] = {
        parentId,
        title,
        hasBackendSummary,
        stepCount: dbStats?.stepCount || 1,
        createdAtSec: dbStats?.createdAtSec || 0,
        updatedAtSec: dbStats?.updatedAtSec || 0
      };
    }
  }
  return btwMeta;
}

function persistLocalSqliteProjectMove(appDir, cid, projectId, folderUri, saveState) {
  const convPath = join(appDir, 'conversations', cid + '.db');
  const summaryPath = join(appDir, 'conversation_summaries.db');
  const hasConv = Boolean(appDir && existsSync(convPath));
  const hasSummary = Boolean(appDir && existsSync(summaryPath));
  if (!hasConv && !hasSummary) {
    saveState();
    return false;
  }
  if (!DatabaseSync) throw new Error('SQLite 不可用，无法更新会话归属');
  const outside = projectId === OUTSIDE_OF_PROJECT;
  const folder = outside ? '' : normalizeLocalFolderUri(folderUri);
  const db = new DatabaseSync(hasConv ? convPath : summaryPath);
  const summarySchema = hasConv ? 'summary' : 'main';
  const summaryTable = summarySchema + '.conversation_summaries';
  let touched = false;
  try {
    db.exec('PRAGMA busy_timeout=1000');
    if (hasConv && hasSummary) db.prepare('ATTACH DATABASE ? AS summary').run(summaryPath);
    // Acquire both write locks before changing either the native metadata or the plugin index.
    db.exec('BEGIN IMMEDIATE');
    if (hasSummary) {
      const cols = db.prepare(`PRAGMA ${summarySchema}.table_info(conversation_summaries)`).all().map(c => c.name);
      if (!cols.includes('project_id')) throw new Error('会话摘要数据库结构暂不支持，请重试');
      const selected = ['project_id', 'status', 'not_fully_idle', 'killed', 'raw_summary'].filter(k => cols.includes(k));
      const row = db.prepare(`SELECT ${selected.join(', ')} FROM ${summaryTable} WHERE conversation_id = ?`).get(cid);
      if (row) {
        if (!Number(row.killed) && (Number(row.not_fully_idle) || [2, 4].includes(Number(row.status)) || /RUNNING|CANCELLING/i.test(row.status || ''))) {
          throw new Error('会话正在运行中，请等待当前回复完成后再移出或切换项目');
        }
        const sets = ['project_id = ?'], values = [projectId];
        if (cols.includes('workspace_uris') && (outside || folder)) {
          sets.push('workspace_uris = ?');
          values.push(outside ? '' : JSON.stringify([folder]));
        }
        if (row.raw_summary?.length) {
          sets.push('raw_summary = ?');
          values.push(patchRawSummaryForProject(row.raw_summary, projectId, folder));
        }
        db.prepare(`UPDATE ${summaryTable} SET ${sets.join(', ')} WHERE conversation_id = ?`).run(...values, cid);
        touched = true;
      }
    }
    if (hasConv) {
      const row = db.prepare('SELECT id, data FROM main.trajectory_metadata_blob LIMIT 1').get();
      if (!row?.data) throw new Error('会话元数据尚未就绪，请稍后重试');
      const data = patchTrajectoryMetadataForProject(row.data, projectId, folder);
      db.prepare('UPDATE main.trajectory_metadata_blob SET data = ? WHERE id = ?').run(data, row.id);
      touched = true;
    }
    saveState();
    db.exec('COMMIT');
    return touched;
  } finally {
    db.close(); // SQLite rolls back an uncommitted transaction on close.
  }
}

function cleanMergedUserText(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  const reqMatch = s.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  if (reqMatch) s = reqMatch[1].trim();
  s = s.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '').trim();
  s = s.replace(/^\/btw\b\s*/i, '').trim();
  return s;
}

export function readSideChatMergeTurns(appDir, conversationId, proto, { maxChars = 12000 } = {}) {
  const cid = String(conversationId || '').trim();
  const empty = { turns: [], turnCount: 0, isSideQuestion: false, truncated: false };
  if (!DatabaseSync || !proto || !appDir || !VALID_ID_RE.test(cid)) return empty;
  const path = join(appDir, 'conversations', cid + '.db');
  if (!existsSync(path)) return empty;
  const statements = [];
  let db;
  function rows(sql, ...args) {
    const statement = db.prepare(sql);
    statements.push(statement); // Node 22.13 needs the statement alive during iteration.
    return statement.iterate(...args);
  }
  try {
    db = new DatabaseSync(path, { readOnly: true });
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=800; BEGIN');
    let boundary = null;
    for (const row of rows('SELECT idx, step_payload FROM steps WHERE step_type IN (101, 0) ORDER BY idx DESC')) {
      if (!row.step_payload) continue;
      const sys = proto.nested(proto.fields(row.step_payload), 114);
      if (proto.string(sys, 3) === 'side_question_boundary' || /what follows is a side question\s*\(\/btw\)/i.test(proto.string(sys, 1))) {
        boundary = row.idx;
        break;
      }
    }
    if (boundary === null) return empty;

    let remaining = Math.max(1, Math.min(12000, Math.floor(Number(maxChars)) || 12000));
    let truncated = false;
    const turns = [];
    for (const row of rows('SELECT step_type, step_payload FROM steps WHERE idx > ? AND step_type IN (14, 15) ORDER BY idx DESC', boundary)) {
      if (!row.step_payload) continue;
      const f = proto.fields(row.step_payload);
      const role = row.step_type === 14 ? 'user' : 'assistant';
      let text;
      if (role === 'user') {
        const u = f.has(19) ? proto.nested(f, 19) : (f.has(14) ? proto.nested(f, 14) : f);
        const parts = u.get(3) || u.get(1) || [];
        text = cleanMergedUserText(proto.string(u, 2) || parts.map(b => proto.string(proto.fields(b), 1)).join(''));
      } else {
        const reply = f.has(20) ? proto.nested(f, 20) : f;
        text = (proto.string(reply, 8) || proto.string(reply, 1)).trim();
      }
      if (!text) continue;
      if (text.length > remaining) {
        if (remaining) turns.push({ role, text: text.slice(-remaining) });
        truncated = true;
        break;
      }
      remaining -= text.length;
      turns.push({ role, text });
    }
    return { turns: turns.reverse(), turnCount: turns.filter(t => t.role === 'user').length || Number(Boolean(turns.length)), isSideQuestion: true, truncated };
  } catch {
    return empty;
  } finally {
    db?.close();
    statements.length = 0;
  }
}

function sanitizeState(raw) {
  const projectOverrides = {};
  if (raw?.projectOverrides && typeof raw.projectOverrides === 'object' && !Array.isArray(raw.projectOverrides)) {
    for (const [cid, pid] of Object.entries(raw.projectOverrides)) {
      if (!VALID_ID_RE.test(cid) || typeof pid !== 'string') continue;
      try { projectOverrides[cid] = normalizeProjectId(pid); } catch {}
    }
  }
  const cleanIdList = list => [...new Set((Array.isArray(list) ? list : []).filter(id => typeof id === 'string' && VALID_ID_RE.test(id)))];
  return {
    projectOverrides,
    foldedAsides: cleanIdList(raw?.foldedAsides),
    detachedAsides: cleanIdList(raw?.detachedAsides),
    archivedAsides: cleanIdList(raw?.archivedAsides),
    deletedAsides: cleanIdList(raw?.deletedAsides)
  };
}

export function createChatTreeStore(dataDir, { appDir = '', proto = null } = {}) {
  const filePath = join(dataDir, 'chat-flow-tree.json');
  let cached = null;

  // Writers call readState() and may throw; readers use readStateSafe(), which never caches a failed read.
  function readState() {
    if (cached) return cached;
    let raw;
    try {
      raw = readFileSync(filePath, 'utf8');
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
      cached = sanitizeState({});
      return cached;
    }
    try {
      cached = sanitizeState(JSON.parse(raw));
    } catch {
      try { renameSync(filePath, `${filePath}.corrupt-${Date.now()}`); } catch {}
      cached = sanitizeState({});
    }
    return cached;
  }

  function readStateSafe() {
    try { return readState(); } catch { return sanitizeState({}); }
  }

  // Commit to the in-memory cache only after the file is written, so a failed save never leaks into the next one.
  function writeState(next) {
    const clean = sanitizeState(next);
    mkdirSync(dirname(filePath), { recursive: true });
    writeAtomic(filePath, JSON.stringify(clean, null, 2) + '\n', 0o600);
    cached = clean;
    return cached;
  }

  function commitProjectMove(cid, projectId, folderUri, previous, next) {
    let saved = false;
    try {
      return persistLocalSqliteProjectMove(appDir, cid, projectId, folderUri, () => {
        writeState(next);
        saved = true;
      });
    } catch (error) {
      if (saved) writeState(previous);
      throw error;
    }
  }

  return {
    get() {
      const state = readStateSafe();
      const excluded = [...state.detachedAsides, ...state.deletedAsides];
      return {
        projectOverrides: { ...state.projectOverrides },
        foldedAsides: [...state.foldedAsides],
        detachedAsides: [...state.detachedAsides],
        archivedAsides: [...state.archivedAsides],
        deletedAsides: [...state.deletedAsides],
        btwMeta: readBtwMetadata(appDir, excluded, proto)
      };
    },
    projectOverride(conversationId) {
      const overrides = readStateSafe().projectOverrides;
      return Object.hasOwn(overrides, conversationId) ? overrides[conversationId] : '';
    },
    btwMeta() {
      const state = readStateSafe();
      return { btwMeta: readBtwMetadata(appDir, [...state.detachedAsides, ...state.deletedAsides], proto) };
    },
    moveProject(conversationId, rawProjectId, options = {}) {
      const cid = String(conversationId || '').trim();
      if (!VALID_ID_RE.test(cid)) throw new Error('会话 ID 无效');
      const projectId = normalizeProjectId(rawProjectId);
      if (options?.isRunning) {
        throw new Error('会话正在运行中，请等待当前回复完成后再移出或切换项目');
      }
      const folderUri = typeof options?.folderUri === 'string' ? options.folderUri : '';
      const cur = readState();
      const next = { ...cur, projectOverrides: { ...cur.projectOverrides, [cid]: projectId } };
      const sqliteUpdated = commitProjectMove(cid, projectId, folderUri, cur, next);
      return {
        ok: true,
        conversationId: cid,
        projectId,
        workspaceDetached: projectId === OUTSIDE_OF_PROJECT && Boolean(sqliteUpdated),
        projectOverrides: { ...next.projectOverrides }
      };
    },
    setFolded(parentConversationId, folded) {
      const pid = String(parentConversationId || '').trim();
      if (!VALID_ID_RE.test(pid)) throw new Error('主会话 ID 无效');
      const cur = readState();
      const set = new Set(cur.foldedAsides);
      const shouldFold = typeof folded === 'boolean' ? folded : !set.has(pid);
      if (shouldFold) set.add(pid);
      else set.delete(pid);
      const next = writeState({ ...cur, foldedAsides: [...set] });
      return { ok: true, parentConversationId: pid, folded: shouldFold, foldedAsides: [...next.foldedAsides] };
    },
    detachAside(conversationId, { newConversationId, projectId } = {}) {
      const cid = String(conversationId || '').trim();
      if (!VALID_ID_RE.test(cid)) throw new Error('侧边会话 ID 无效');
      const inheritsProject = newConversationId !== undefined || projectId !== undefined;
      if (inheritsProject && (typeof newConversationId !== 'string' || !VALID_ID_RE.test(newConversationId)
        || typeof projectId !== 'string' || !projectId.trim())) throw new Error('独立侧边会话的项目归属无效');
      const inheritedProjectId = inheritsProject ? normalizeProjectId(projectId) : '';
      const cur = readState();
      const set = new Set(cur.detachedAsides);
      set.add(cid);
      const projectOverrides = inheritsProject ? { ...cur.projectOverrides, [newConversationId]: inheritedProjectId } : cur.projectOverrides;
      const next = { ...cur, detachedAsides: [...set], projectOverrides };
      if (inheritsProject) commitProjectMove(newConversationId, inheritedProjectId, '', cur, next);
      else writeState(next);
      return { ok: true, conversationId: cid, detachedAsides: [...next.detachedAsides], projectId: inheritedProjectId };
    },
    setAsideArchived(conversationId, archived = true) {
      const cid = String(conversationId || '').trim();
      if (!VALID_ID_RE.test(cid)) throw new Error('侧边会话 ID 无效');
      const cur = readState();
      const set = new Set(cur.archivedAsides);
      const nextArchived = Boolean(archived);
      if (nextArchived) set.add(cid);
      else set.delete(cid);
      const next = writeState({ ...cur, archivedAsides: [...set] });
      return { ok: true, conversationId: cid, archived: nextArchived, archivedAsides: [...next.archivedAsides] };
    },
    deleteAside(conversationId, parentConversationId = '') {
      const cid = String(conversationId || '').trim();
      if (!VALID_ID_RE.test(cid)) throw new Error('侧边会话 ID 无效');
      const pid = String(parentConversationId || '').trim();
      const cur = readState();
      const deleted = new Set(cur.deletedAsides);
      deleted.add(cid);
      const archived = cur.archivedAsides.filter(x => x !== cid);
      const detached = cur.detachedAsides.filter(x => x !== cid);
      const nextOverrides = { ...cur.projectOverrides };
      delete nextOverrides[cid];
      const next = writeState({
        ...cur,
        projectOverrides: nextOverrides,
        detachedAsides: detached,
        archivedAsides: archived,
        deletedAsides: [...deleted]
      });
      removeAsideFromAppDir(appDir, cid, pid);
      return { ok: true, conversationId: cid, deletedAsides: [...next.deletedAsides], archivedAsides: [...next.archivedAsides] };
    },
    readMergeContext(conversationId, options = {}) {
      const cid = String(conversationId || '').trim();
      if (!VALID_ID_RE.test(cid)) throw new Error('会话 ID 无效');
      return readSideChatMergeTurns(appDir, cid, proto, options);
    }
  };
}
