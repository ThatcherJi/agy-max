import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readJsonFile, writeAtomicFile } from './settings.mjs';

const PARTITION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const MAX_PARTITIONS = 50;
const MAX_PROJECTS = 500;
const MAX_NAME_CHARS = 32;

// strict: reject bad input (save path). Lenient: drop bad entries (load path, so a hand-edited file never breaks the sidebar).
export function sanitizePartitions(raw, { strict = false } = {}) {
  const bad = message => {
    if (strict) throw new Error(message);
    return null;
  };
  if (!Array.isArray(raw)) return bad('分区数据格式无效') || [];
  if (strict && raw.length > MAX_PARTITIONS) throw new Error('分区数量超出上限');
  const seenPartitions = Object.create(null);
  const seenProjects = Object.create(null);
  const out = [];
  for (const item of raw.slice(0, MAX_PARTITIONS)) {
    const id = typeof item?.id === 'string' && PARTITION_ID_RE.test(item.id) ? item.id : '';
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    if (!id || !name || [...name].length > MAX_NAME_CHARS || CONTROL_RE.test(name)) {
      bad('分区 ID 或名称无效');
      continue;
    }
    if (seenPartitions[id]) {
      bad('分区 ID 重复');
      continue;
    }
    seenPartitions[id] = true;
    if (!Array.isArray(item.projectIds)) {
      bad('分区项目列表无效');
      continue;
    }
    const projectIds = [];
    for (const pid of item.projectIds) {
      if (typeof pid !== 'string' || !pid || pid.length > 200 || CONTROL_RE.test(pid)) {
        bad('项目 ID 无效');
        continue;
      }
      // A project belongs to one partition only; the first occurrence wins.
      if (seenProjects[pid]) continue;
      seenProjects[pid] = true;
      projectIds.push(pid);
      if (projectIds.length >= MAX_PROJECTS) break;
    }
    out.push({ id, name, collapsed: item.collapsed === true, projectIds });
  }
  return out;
}

export function createProjectPartitionStore(directory = join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-max')) {
  const filePath = join(directory, 'project-partitions.json');

  return {
    get() {
      if (!existsSync(filePath)) return { partitions: [] };
      try {
        return { partitions: sanitizePartitions(readJsonFile(filePath)?.partitions) };
      } catch {
        // Unreadable file: keep it aside for inspection instead of silently overwriting it.
        try { renameSync(filePath, `${filePath}.corrupt-${Date.now()}`); } catch {}
        return { partitions: [] };
      }
    },
    save(raw) {
      const partitions = sanitizePartitions(raw, { strict: true });
      mkdirSync(directory, { recursive: true });
      writeAtomicFile(filePath, JSON.stringify({ format: 1, partitions }, null, 2) + '\n');
      return { partitions };
    }
  };
}
