import { createHash, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const MAX_DOC_BYTES = 128 * 1024 * 1024;
export const MAX_UPLOAD_CHUNK_BYTES = 1_200_000;
export const DEFAULT_INLINE_CHAR_LIMIT = 16_000;
export const INLINE_SPREADSHEET_MAX_ROWS = 150;
export const NATIVE_PDF_FALLBACK_MAX_BYTES = 4 * 1024 * 1024;
export const PDF_MIN_COMPACT_BYTES = 512 * 1024;
export const CSV_MIN_COMPACT_BYTES = 128 * 1024;

const UUID_RE = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const UPLOAD_ID_RE = /^[a-z0-9-]{8,64}$/i;
const UPLOAD_TTL_MS = 5 * 60 * 1000;

export const OFFICE_EXTENSIONS = new Set([
  '.docx', '.doc', '.docm', '.dotx', '.dotm',
  '.xlsx', '.xls', '.xlsm', '.xlsb', '.xltx', '.xltm',
  '.pptx', '.ppt', '.pptm', '.ppsx', '.ppsm', '.potx',
  '.odt', '.ods', '.odp', '.rtf', '.epub'
]);
export const TABULAR_EXTENSIONS = new Set(['.csv', '.tsv']);
export const ALL_DOC_EXTENSIONS = new Set([...OFFICE_EXTENSIONS, ...TABULAR_EXTENSIONS, '.pdf']);
const SPREADSHEET_FORMATS = new Set(['xlsx', 'ods', 'csv', 'tsv']);

const MIME_TO_EXT = Object.freeze({
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
  'image/bmp': '.bmp',
  'image/tiff': '.tif',
  'image/x-emf': '.emf',
  'image/x-wmf': '.wmf',
  'application/pdf': '.pdf'
});

let cachedAnydoc = null;
let anydocLoading = null;

async function loadAnydoc() {
  if (cachedAnydoc) return cachedAnydoc;
  if (!anydocLoading) {
    anydocLoading = (async () => {
      const vendorDir = join(import.meta.dirname, 'vendor', 'anydoc-wasm');
      const jsPath = join(vendorDir, 'anydoc_wasm.js');
      const wasmPath = join(vendorDir, 'anydoc_wasm_bg.wasm');
      const mod = await import(pathToFileURL(jsPath).href);
      mod.initSync({ module: readFileSync(wasmPath) });
      cachedAnydoc = mod;
      return mod;
    })().catch(error => {
      anydocLoading = null;
      throw error;
    });
  }
  return anydocLoading;
}

export function isSupportedDocumentName(fileName = '') {
  const ext = extname(String(fileName || '').trim()).toLowerCase();
  return ALL_DOC_EXTENSIONS.has(ext);
}

function sanitizeName(raw, fallback = 'document') {
  const base = basename(String(raw || '').replaceAll('\\', '/')).trim();
  const clean = base
    .replace(/[\x00-\x1f<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+|[. ]+$/g, '')
    .slice(0, 120);
  if (!clean || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(clean)) return fallback;
  return clean;
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${n} B`;
}

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) return `"${str.replaceAll('"', '""')}"`;
  return str;
}

function rowsToCsv(rows) {
  return rows.map(row => row.map(escapeCsvCell).join(',')).join('\n') + '\n';
}

function escapeMdCell(value) {
  return String(value ?? '').replaceAll('|', '\\|').replace(/\r?\n/g, ' ').trim();
}

function renderInlineText(inlines = []) {
  let out = '';
  for (const node of inlines) {
    if (!node || typeof node !== 'object') continue;
    if (node.kind === 'text') out += node.text || '';
    else if (node.kind === 'math') out += `$${node.text || ''}$`;
    else if (node.kind === 'lineBreak') out += '\n';
    else if (node.kind === 'link') out += renderInlineText(node.content);
    else if (node.kind === 'image') out += node.alt || '';
    else if (node.kind === 'checkbox') out += node.checked ? '[x] ' : '[ ] ';
    else if (node.kind === 'noteRef' && node.noteId) out += `[^${node.noteId}]`;
  }
  return out;
}

function renderBlocksPlain(blocks = []) {
  const parts = [];
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue;
    if (b.kind === 'paragraph' || b.kind === 'heading') {
      const txt = renderInlineText(b.content).trim();
      if (txt) parts.push(txt);
    } else if (b.kind === 'codeBlock' || b.kind === 'math') {
      if (b.text) parts.push(String(b.text).trim());
    } else if (b.kind === 'blockQuote' && Array.isArray(b.blocks)) {
      const txt = renderBlocksPlain(b.blocks);
      if (txt) parts.push(txt);
    } else if (b.kind === 'list' && Array.isArray(b.list?.items)) {
      for (const item of b.list.items) {
        const txt = renderBlocksPlain(item.blocks || []);
        if (txt) parts.push(txt);
      }
    }
  }
  return parts.join('\n');
}

function tableToRows(table) {
  const grid = Array.isArray(table?.grid) ? table.grid : [];
  const headerRows = Number.isInteger(table?.headerRows) ? table.headerRows : 0;
  const originText = new Map();
  let mergedCount = 0;

  for (let r = 0; r < grid.length; r++) {
    const row = grid[r] || [];
    for (let c = 0; c < row.length; c++) {
      const slot = row[c];
      if (slot?.kind === 'origin' && slot.cell) {
        const txt = renderBlocksPlain(slot.cell.blocks || []);
        originText.set(`${r}:${c}`, txt);
        if ((slot.cell.colSpan || 1) > 1 || (slot.cell.rowSpan || 1) > 1) mergedCount++;
      }
    }
  }

  const rows = grid.map((row, r) => (row || []).map((slot, c) => {
    if (slot?.kind === 'origin') return originText.get(`${r}:${c}`) ?? '';
    if (slot?.kind === 'covered') {
      // Carry forward merged header labels so CSV columns stay self-describing; keep body spans blank.
      if (r < Math.max(headerRows, 1) && slot.originRow != null && slot.originCol != null) {
        return originText.get(`${slot.originRow}:${slot.originCol}`) ?? '';
      }
      return '';
    }
    return '';
  }));
  return { rows, headerRows, mergedCount };
}

function parseDelimitedText(text, delimiter = '\t') {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function profileSheet(name, rows, { headerRows = 1, mergedCount = 0 } = {}) {
  const rowCount = rows.length;
  const colCount = rows.reduce((max, r) => Math.max(max, r.length), 0);
  const firstRow = rows[0] || [];
  const hasHeader = headerRows > 0 && rowCount > 0;
  const headers = Array.from({ length: colCount }, (_, c) => {
    const raw = hasHeader ? String(firstRow[c] ?? '').trim() : '';
    return raw || `Col${c + 1}`;
  });
  const dataStart = hasHeader && rowCount > 1 ? 1 : 0;
  const maxProfileCols = Math.min(colCount, 24);
  const columns = [];
  for (let c = 0; c < maxProfileCols; c++) {
    let nonEmpty = 0, ints = 0, floats = 0, dates = 0, texts = 0;
    let min = Infinity, max = -Infinity;
    for (let r = dataStart; r < rowCount; r++) {
      const val = String(rows[r]?.[c] ?? '').trim();
      if (!val) continue;
      nonEmpty++;
      const cleanNum = val.replaceAll(',', '').replace(/%$/, '');
      if (/^[+-]?\d+$/.test(cleanNum)) {
        const num = Number(cleanNum);
        if (Number.isFinite(num)) { ints++; min = Math.min(min, num); max = Math.max(max, num); continue; }
      }
      if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(cleanNum)) {
        const num = Number(cleanNum);
        if (Number.isFinite(num)) { floats++; min = Math.min(min, num); max = Math.max(max, num); continue; }
      }
      if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?$/.test(val)) {
        dates++;
        continue;
      }
      texts++;
    }
    const numeric = ints + floats;
    let type = 'empty';
    if (nonEmpty > 0) {
      if (numeric === nonEmpty) type = floats > 0 ? 'float' : 'int';
      else if (dates === nonEmpty) type = 'date';
      else if (texts === nonEmpty) type = 'text';
      else type = 'mixed';
    }
    columns.push({
      name: headers[c],
      type,
      nonEmpty,
      ...(numeric > 0 && Number.isFinite(min) ? { min, max } : {})
    });
  }
  const headRows = rows.slice(0, Math.min(12, rowCount));
  const tailRows = rowCount > 15 ? rows.slice(rowCount - 3) : [];
  return { name, rowCount, colCount, mergedCount, headers, columns, headRows, tailRows };
}

function formatPreviewTable(rows, maxCols = 12, maxCellChars = 48) {
  if (!rows.length) return '';
  const totalCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const shownCols = Math.min(totalCols, maxCols);
  const clip = v => {
    const s = escapeMdCell(v);
    return s.length > maxCellChars ? `${s.slice(0, maxCellChars - 1)}…` : s;
  };
  const padRow = r => {
    const cells = Array.from({ length: shownCols }, (_, i) => clip(r[i] ?? ''));
    if (totalCols > shownCols) cells.push(`…(+${totalCols - shownCols} cols)`);
    return `| ${cells.join(' | ')} |`;
  };
  const colTotal = shownCols + (totalCols > shownCols ? 1 : 0);
  const lines = [
    padRow(rows[0]),
    `| ${Array(colTotal).fill('---').join(' | ')} |`,
    ...rows.slice(1).map(padRow)
  ];
  return lines.join('\n');
}

function collectImageMetadata(doc) {
  const meta = new Map();
  let currentHeading = '';
  const visitInlines = inlines => {
    for (const node of inlines || []) {
      if (!node || typeof node !== 'object') continue;
      if (node.kind === 'image' && node.source?.kind === 'asset' && Number.isInteger(node.source.assetId)) {
        if (!meta.has(node.source.assetId)) {
          meta.set(node.source.assetId, { alt: String(node.alt || '').trim(), section: currentHeading });
        }
      }
      if (node.kind === 'link') visitInlines(node.content);
    }
  };
  const visitBlocks = blocks => {
    for (const block of blocks || []) {
      if (!block || typeof block !== 'object') continue;
      if (block.kind === 'heading') {
        currentHeading = renderInlineText(block.content).trim();
        visitInlines(block.content);
      } else if (block.kind === 'paragraph') {
        visitInlines(block.content);
      } else if (block.kind === 'blockQuote') {
        visitBlocks(block.blocks);
      } else if (block.kind === 'list') {
        for (const item of block.list?.items || []) visitBlocks(item.blocks);
      } else if (block.kind === 'table') {
        for (const row of block.table?.grid || []) {
          for (const slot of row || []) {
            if (slot?.kind === 'origin' && slot.cell?.blocks) visitBlocks(slot.cell.blocks);
          }
        }
      }
    }
  };
  visitBlocks(doc?.blocks);
  for (const note of doc?.notes || []) visitBlocks(note?.blocks);
  return meta;
}

function extractMarkdownOutline(markdown, maxEntries = 40) {
  const lines = markdown.split('\n');
  const headings = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = line.match(/^(#{1,4})\s+(.+?)\s*#*$/);
    if (m) headings.push({ line: i + 1, level: m[1].length, title: m[2].trim().slice(0, 120) });
  }
  return { totalLines: lines.length, totalHeadings: headings.length, headings: headings.slice(0, maxEntries) };
}

function ensureSafeSpillRoot(home, conversationId) {
  if (!UUID_RE.test(String(conversationId || ''))) return null;
  const realHome = realpathSync(home);
  const brain = join(realHome, '.gemini', 'antigravity', 'brain', conversationId);
  const scratch = join(brain, 'scratch');
  const root = join(scratch, '.agy-doc-compact');
  for (const dir of [brain, scratch, root]) {
    try { mkdirSync(dir, { recursive: false, mode: 0o700 }); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const stat = lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(dir) !== dir) {
      throw new Error('Invalid document compact directory');
    }
  }
  return root;
}

function writePrivateFile(filePath, content) {
  mkdirSync(resolve(filePath, '..'), { recursive: true, mode: 0o700 });
  if (existsSync(filePath)) {
    const st = lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) throw new Error('Unsafe spill target path');
  }
  writeFileSync(filePath, content, { mode: 0o600 });
}

function buildIndexCard({
  fileName,
  format,
  rawBytes,
  docDir,
  originalPath,
  markdownPath,
  markdownChars,
  totalLines,
  outline,
  sheets,
  savedAssets,
  previewText,
  notes = []
}) {
  const lines = [
    `[Document: ${fileName} | ${format.toUpperCase()} | ${formatBytes(rawBytes)} -> Lossless local index (${markdownChars.toLocaleString('en-US')} chars, ${totalLines.toLocaleString('en-US')} lines)]`,
    `- Full extracted Markdown: \`${markdownPath}\``,
    `- Untouched original file: \`${originalPath}\``,
    `- Index directory: \`${docDir}\``
  ];
  for (const note of notes) lines.push(`- Advisory: ${note}`);

  if (sheets.length) {
    lines.push('', `### Spreadsheets (${sheets.length} sheet${sheets.length > 1 ? 's' : ''})`);
    lines.push('| # | Sheet | Size | CSV Path (100% full rows) |');
    lines.push('| --- | --- | --- | --- |');
    for (let i = 0; i < sheets.length; i++) {
      const s = sheets[i];
      const mergedNote = s.mergedCount ? `, ${s.mergedCount} merged` : '';
      lines.push(`| ${i + 1} | ${escapeMdCell(s.name)} | ${s.rowCount}×${s.colCount}${mergedNote} | \`${s.csvPath}\` |`);
    }
    const previewSheets = sheets.slice(0, 3);
    for (const s of previewSheets) {
      lines.push('', `#### Sheet: ${s.name} (${s.rowCount} rows × ${s.colCount} cols)`);
      if (s.columns.length) {
        const colSummary = s.columns
          .map(col => `${col.name}(${col.type}${col.min != null ? ` ${col.min}..${col.max}` : ''}, n=${col.nonEmpty})`)
          .join('; ');
        lines.push(`Columns: ${colSummary}${s.colCount > s.columns.length ? `; …(+${s.colCount - s.columns.length} more)` : ''}`);
      }
      if (s.headRows.length) {
        lines.push(`Preview (first ${s.headRows.length} rows):`);
        lines.push(formatPreviewTable(s.headRows));
      }
      if (s.tailRows.length) {
        lines.push(`Tail (last ${s.tailRows.length} rows):`);
        lines.push(formatPreviewTable([s.headers, ...s.tailRows]));
      }
    }
    if (sheets.length > previewSheets.length) {
      lines.push('', `(${sheets.length - previewSheets.length} additional sheet(s) omitted from preview; inspect their CSV paths above.)`);
    }
  } else if (outline.headings.length) {
    lines.push('', `### Document Outline (${outline.totalHeadings} headings in \`${markdownPath}\`)`);
    for (const h of outline.headings) {
      lines.push(`${'  '.repeat(h.level - 1)}- L${h.line}: ${h.title}`);
    }
    if (outline.totalHeadings > outline.headings.length) {
      lines.push(`- …(${outline.totalHeadings - outline.headings.length} more headings in document.md)`);
    }
  }

  if (savedAssets.length) {
    lines.push('', `### Embedded Images & Assets (${savedAssets.length} extracted intact)`);
    lines.push('| # | Origin | Section / Alt | Type | Local Path |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const a of savedAssets.slice(0, 25)) {
      const desc = [a.section, a.alt].filter(Boolean).join(' / ') || '-';
      lines.push(`| ${a.index} | ${escapeMdCell(a.originPart)} | ${escapeMdCell(desc)} | ${a.mediaType} (${formatBytes(a.bytes)}) | \`${a.path}\` |`);
    }
    if (savedAssets.length > 25) {
      lines.push(`| … | +${savedAssets.length - 25} more assets | see manifest.json | | \`${join(docDir, 'manifest.json')}\` |`);
    }
  }

  if (!sheets.length && previewText) {
    lines.push('', '### Excerpt (opening preview)');
    lines.push(previewText);
  }

  lines.push(
    '',
    'NOTE: The block above is a structural index and preview, NOT the full document. Full lossless content is preserved on disk at the paths above — use `read_file` with `StartLine`/`EndLine` on `document.md` / `sheets/*.csv`, `read_file` on extracted image paths in `assets/`, or scripts on `original/` when exact formulas/visuals/full rows are needed.'
  );
  return lines.join('\n');
}

function buildScannedPdfIndexCard({ fileName, rawBytes, originalPath, docDir, pageCount, pages }) {
  const pageList = pages.length > 20 ? `${pages.slice(0, 20).join(', ')}, … (${pages.length} pages total)` : pages.join(', ');
  return [
    `[Document: ${fileName} | PDF (Scanned / Image-Only) | ${formatBytes(rawBytes)} -> Preserved on disk]`,
    `- Untouched original PDF: \`${originalPath}\``,
    `- Index directory: \`${docDir}\``,
    `- Scan detection: ${pages.length} of ${pageCount} page(s) have no extractable text layer (pages: ${pageList || 'all'}).`,
    '',
    'NOTE: This PDF is larger than the safe inline upload limit and requires visual/OCR inspection. The exact original PDF is saved above; inspect specific pages on demand or run local OCR/rendering tools without loading the full binary into every turn.'
  ].join('\n');
}

function extractSheetsFromDocument(doc, fallbackName) {
  const sheets = [];
  let pendingHeading = '';
  for (const block of doc?.blocks || []) {
    if (block?.kind === 'heading') {
      pendingHeading = renderInlineText(block.content).trim();
    } else if (block?.kind === 'table') {
      const sheetName = pendingHeading || (sheets.length === 0 ? fallbackName : `Sheet ${sheets.length + 1}`);
      pendingHeading = '';
      const { rows, headerRows, mergedCount } = tableToRows(block.table);
      sheets.push({ name: sheetName, rows, headerRows, mergedCount });
    }
  }
  return sheets;
}

export async function compactDocumentBytes({
  bytes,
  fileName = 'document',
  mimeType = '',
  conversationId = '',
  home = homedir(),
  inlineCharLimit = DEFAULT_INLINE_CHAR_LIMIT,
  isRemoteSsh = false,
  anydocOverride = null
} = {}) {
  const buf = bytes instanceof Uint8Array ? bytes : Buffer.from(bytes || []);
  if (!buf.length) throw new Error('文档内容为空');
  if (buf.length > MAX_DOC_BYTES) {
    throw new Error(`文档体积超过上限 (${formatBytes(MAX_DOC_BYTES)})`);
  }

  const safeFileName = sanitizeName(fileName, 'document');
  const ext = extname(safeFileName).toLowerCase();
  const stem = safeFileName.slice(0, ext ? -ext.length : undefined) || 'document';
  const anydoc = anydocOverride || await loadAnydoc();

  const detected = anydoc.formatFromBytes(buf)
    || (ext === '.tsv' ? 'tsv' : anydoc.formatFromPath(safeFileName))
    || (mimeType === 'application/pdf' ? 'pdf' : mimeType === 'text/csv' ? 'csv' : mimeType === 'text/tab-separated-values' ? 'tsv' : undefined);

  if (!detected) {
    return { ok: true, delivery: 'fallback_native', reason: 'unsupported' };
  }

  const normalizedLimit = Number.isInteger(inlineCharLimit) && inlineCharLimit >= 2000 && inlineCharLimit <= 120_000
    ? inlineCharLimit
    : DEFAULT_INLINE_CHAR_LIMIT;
  const canSpill = !isRemoteSsh && UUID_RE.test(String(conversationId || ''));
  const sha256 = createHash('sha256').update(buf).digest('hex');
  const hash12 = sha256.slice(0, 12);

  let markdown = '';
  let markdownTruncatedForSpill = false;
  let docModel = null;
  let sheetsRaw = [];
  const notes = [];

  if (detected === 'tsv' || detected === 'csv') {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
    const rows = parseDelimitedText(text, detected === 'tsv' ? '\t' : ',');
    sheetsRaw = [{ name: stem, rows, headerRows: 1, mergedCount: 0 }];
    if (rows.length <= 2000) {
      markdown = rows.length ? `## ${stem}\n\n${formatPreviewTable(rows, Math.max(rows[0]?.length || 1, 64), 2000)}\n` : '';
    } else {
      markdownTruncatedForSpill = true;
      const sample = [...rows.slice(0, 50), ...rows.slice(-10)];
      markdown = `## ${stem}\n\n(Full ${rows.length} rows preserved in sheets CSV and original file; showing first 50 and last 10 rows.)\n\n${formatPreviewTable(sample, Math.max(rows[0]?.length || 1, 64), 2000)}\n`;
    }
  } else if (detected === 'pdf') {
    try {
      markdown = String(anydoc.toMarkdownBytes(buf, 'pdf') || '').replace(/\r\n/g, '\n');
    } catch (error) {
      const code = error?.code || '';
      if (code === 'needsOcr') {
        const pages = Array.isArray(error.pages) ? error.pages : [];
        const pageCount = Number.isInteger(error.pageCount) ? error.pageCount : pages.length;
        if (buf.length <= NATIVE_PDF_FALLBACK_MAX_BYTES || !canSpill) {
          return { ok: true, delivery: 'fallback_native', reason: 'needs_ocr', format: 'pdf', pages, pageCount };
        }
        const root = ensureSafeSpillRoot(home, conversationId);
        const docDir = join(root, hash12);
        mkdirSync(docDir, { recursive: true, mode: 0o700 });
        const originalPath = join(docDir, 'original', safeFileName);
        writePrivateFile(originalPath, buf);
        const manifest = {
          version: 1, sha256, fileName: safeFileName, format: 'pdf', rawBytes: buf.length,
          status: 'needs_ocr', pageCount, pages, originalPath
        };
        writePrivateFile(join(docDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
        const indexCard = buildScannedPdfIndexCard({ fileName: safeFileName, rawBytes: buf.length, originalPath, docDir, pageCount, pages });
        return {
          ok: true,
          delivery: 'index_card',
          reason: 'needs_ocr_large',
          format: 'pdf',
          fileName: safeFileName,
          rawBytes: buf.length,
          text: indexCard,
          summary: `${pageCount} 页扫描件 PDF，原件已落盘`,
          docDir,
          originalPath,
          pages,
          pageCount
        };
      }
      if (code === 'encrypted') {
        if (buf.length <= NATIVE_PDF_FALLBACK_MAX_BYTES) {
          return { ok: true, delivery: 'fallback_native', reason: 'encrypted', format: 'pdf' };
        }
        return { ok: false, code: 'encrypted', error: 'PDF 已加密，无法本地解析' };
      }
      if (buf.length <= NATIVE_PDF_FALLBACK_MAX_BYTES) {
        return { ok: true, delivery: 'fallback_native', reason: code || 'parse_error', format: 'pdf' };
      }
      throw error;
    }
    if (buf.length >= 1.5 * 1024 * 1024 && markdown.trim().length < 800) {
      notes.push('PDF has large binary size relative to extracted text — likely contains embedded diagrams or figures; check the original PDF if visual details are referenced.');
    }
  } else {
    try {
      markdown = String(anydoc.toMarkdownBytes(buf, detected) || '').replace(/\r\n/g, '\n');
    } catch (error) {
      if (error?.code === 'encrypted') {
        return { ok: false, code: 'encrypted', error: '文档已加密，请先解除密码后再拖入' };
      }
      throw error;
    }
    try {
      docModel = anydoc.toDocument(buf, detected);
    } catch {
      docModel = null;
    }
    if (SPREADSHEET_FORMATS.has(detected) && docModel) {
      sheetsRaw = extractSheetsFromDocument(docModel, stem);
    }
  }

  const assets = Array.isArray(docModel?.assets) ? docModel.assets : [];
  const totalSheetRows = sheetsRaw.reduce((sum, s) => sum + s.rows.length, 0);
  const sparseVisualPdf = detected === 'pdf' && notes.length > 0;

  const mustSpill = Boolean(
    markdown.length > normalizedLimit
    || assets.length > 0
    || totalSheetRows > INLINE_SPREADSHEET_MAX_ROWS
    || sparseVisualPdf
  );

  // If remote SSH or no valid conversation UUID, we cannot safely expose a local scratch path to the agent.
  if (mustSpill && !canSpill) {
    if (detected === 'pdf' && buf.length <= NATIVE_PDF_FALLBACK_MAX_BYTES) {
      return { ok: true, delivery: 'fallback_native', reason: 'no_local_spill', format: 'pdf' };
    }
    if (!markdownTruncatedForSpill && totalSheetRows <= INLINE_SPREADSHEET_MAX_ROWS && markdown.length <= 48_000 && !sparseVisualPdf) {
      const header = `[Document: ${safeFileName} | ${detected.toUpperCase()} | ${formatBytes(buf.length)} -> ${markdown.length.toLocaleString('en-US')} chars Markdown | Full text included]`;
      const assetWarn = assets.length ? `\n(Note: ${assets.length} embedded image(s) could not be spilled in remote/unscoped mode.)` : '';
      return {
        ok: true,
        delivery: 'inline',
        format: detected,
        fileName: safeFileName,
        rawBytes: buf.length,
        markdownChars: markdown.length,
        text: `${header}${assetWarn}\n\n${markdown}`,
        summary: `${detected.toUpperCase()} 全文 (${markdown.length} 字)`
      };
    }
    return {
      ok: true,
      delivery: 'fallback_native',
      reason: isRemoteSsh ? 'ssh_spill_unavailable' : 'no_conversation_id',
      format: detected
    };
  }

  if (!mustSpill) {
    const header = `[Document: ${safeFileName} | ${detected.toUpperCase()} | ${formatBytes(buf.length)} -> ${markdown.length.toLocaleString('en-US')} chars Markdown | Full text included]`;
    return {
      ok: true,
      delivery: 'inline',
      format: detected,
      fileName: safeFileName,
      rawBytes: buf.length,
      markdownChars: markdown.length,
      text: `${header}\n\n${markdown}`,
      summary: `${detected.toUpperCase()} 已转全文 (${markdown.length} 字)`
    };
  }

  // Lossless local spill: save untouched original + full Markdown + per-sheet full CSVs + embedded assets
  const root = ensureSafeSpillRoot(home, conversationId);
  const docDir = join(root, hash12);
  mkdirSync(docDir, { recursive: true, mode: 0o700 });

  const originalPath = join(docDir, 'original', safeFileName);
  writePrivateFile(originalPath, buf);

  const imageMeta = docModel ? collectImageMetadata(docModel) : new Map();
  const savedAssets = [];
  for (let i = 0; i < assets.length; i++) {
    const asset = assets[i];
    const data = asset?.data instanceof Uint8Array ? asset.data : Buffer.from(asset?.data || []);
    if (!data.length) continue;
    const mediaType = String(asset.mediaType || 'application/octet-stream').toLowerCase();
    const assetExt = MIME_TO_EXT[mediaType] || extname(String(asset.originPart || '')).toLowerCase() || '.bin';
    const assetName = `asset-${String(i + 1).padStart(3, '0')}${assetExt}`;
    const assetPath = join(docDir, 'assets', assetName);
    writePrivateFile(assetPath, data);
    const meta = imageMeta.get(asset.id) || {};
    savedAssets.push({
      index: i + 1,
      id: asset.id,
      originPart: String(asset.originPart || assetName),
      mediaType,
      bytes: data.length,
      alt: meta.alt || '',
      section: meta.section || '',
      path: assetPath
    });
  }

  const sheetEntries = [];
  for (let i = 0; i < sheetsRaw.length; i++) {
    const s = sheetsRaw[i];
    const sheetSlug = sanitizeName(s.name, `sheet-${i + 1}`).replaceAll(' ', '_');
    const csvName = `${String(i + 1).padStart(2, '0')}-${sheetSlug}.csv`;
    const csvPath = join(docDir, 'sheets', csvName);
    writePrivateFile(csvPath, rowsToCsv(s.rows));
    const profile = profileSheet(s.name, s.rows, { headerRows: s.headerRows, mergedCount: s.mergedCount });
    sheetEntries.push({ ...profile, csvPath });
  }

  let fullMarkdown = markdown;
  if (savedAssets.length) {
    const assetSection = [
      '',
      '---',
      '',
      `## Embedded Assets (${savedAssets.length})`,
      '| # | Origin | Section / Alt | Type | Local Path |',
      '| --- | --- | --- | --- | --- |',
      ...savedAssets.map(a => `| ${a.index} | ${escapeMdCell(a.originPart)} | ${escapeMdCell([a.section, a.alt].filter(Boolean).join(' / ') || '-')} | ${a.mediaType} | \`${a.path}\` |`)
    ].join('\n');
    fullMarkdown = `${fullMarkdown.trimEnd()}\n${assetSection}\n`;
  }

  const markdownPath = join(docDir, 'document.md');
  writePrivateFile(markdownPath, fullMarkdown);

  const outline = extractMarkdownOutline(fullMarkdown);
  const previewText = fullMarkdown.slice(0, 1200).trim();
  const indexCard = buildIndexCard({
    fileName: safeFileName,
    format: detected,
    rawBytes: buf.length,
    docDir,
    originalPath,
    markdownPath,
    markdownChars: fullMarkdown.length,
    totalLines: outline.totalLines,
    outline,
    sheets: sheetEntries,
    savedAssets,
    previewText,
    notes
  });

  const manifest = {
    version: 1,
    sha256,
    fileName: safeFileName,
    format: detected,
    rawBytes: buf.length,
    markdownChars: fullMarkdown.length,
    totalLines: outline.totalLines,
    originalPath,
    markdownPath,
    sheets: sheetEntries.map(({ name, rowCount, colCount, mergedCount, csvPath }) => ({ name, rowCount, colCount, mergedCount, csvPath })),
    assets: savedAssets
  };
  writePrivateFile(join(docDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

  const summaryParts = [];
  if (sheetEntries.length) summaryParts.push(`${sheetEntries.length}表/${totalSheetRows}行`);
  else summaryParts.push(`${outline.totalLines}行`);
  if (savedAssets.length) summaryParts.push(`${savedAssets.length}图`);

  return {
    ok: true,
    delivery: 'index_card',
    format: detected,
    fileName: safeFileName,
    rawBytes: buf.length,
    markdownChars: fullMarkdown.length,
    totalLines: outline.totalLines,
    sheetCount: sheetEntries.length,
    totalRows: totalSheetRows,
    assetCount: savedAssets.length,
    text: indexCard,
    summary: `索引卡 (${summaryParts.join(', ')})`,
    docDir,
    originalPath,
    markdownPath,
    sheets: manifest.sheets,
    assets: savedAssets
  };
}

export function readValidatedLocalDocFile(filePath) {
  if (typeof filePath !== 'string' || !isAbsolute(filePath) || filePath.includes('\0')) {
    throw new Error('文档路径无效');
  }
  const normalized = resolve(filePath);
  if (!isSupportedDocumentName(normalized)) {
    throw new Error('不支持的文档类型');
  }
  const stat = lstatSync(normalized);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error('仅支持读取本地常规文档文件');
  }
  if (stat.size <= 0) throw new Error('文档为空');
  if (stat.size > MAX_DOC_BYTES) throw new Error(`文档体积超过上限 (${formatBytes(MAX_DOC_BYTES)})`);
  return { bytes: readFileSync(normalized), fileName: basename(normalized) };
}

export function createDocUploadStore(dataDir) {
  const dir = join(dataDir, 'tmp-doc-uploads');
  const active = new Map();

  function removeEntry(id) {
    const entry = active.get(id);
    if (!entry) return;
    active.delete(id);
    try { unlinkSync(entry.path); } catch {}
  }

  function pruneExpired() {
    const now = Date.now();
    for (const [id, entry] of active) {
      if (now - entry.updatedAt > UPLOAD_TTL_MS) removeEntry(id);
    }
  }

  return {
    begin({ fileName, mimeType = '', totalSize }) {
      pruneExpired();
      const safeName = sanitizeName(fileName, 'document');
      if (!isSupportedDocumentName(safeName)) throw new Error('不支持的文档类型');
      if (!Number.isInteger(totalSize) || totalSize <= 0 || totalSize > MAX_DOC_BYTES) {
        throw new Error(`文档体积超出允许范围 (最大 ${formatBytes(MAX_DOC_BYTES)})`);
      }
      if (active.size >= 8) throw new Error('并发文档解析任务过多，请稍后重试');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const uploadId = randomUUID();
      const filePath = join(dir, `${uploadId}.bin`);
      writeFileSync(filePath, Buffer.alloc(0), { mode: 0o600, flag: 'wx' });
      active.set(uploadId, { path: filePath, fileName: safeName, mimeType: String(mimeType || ''), totalSize, received: 0, updatedAt: Date.now() });
      return { uploadId };
    },
    append({ uploadId, offset, base64 }) {
      pruneExpired();
      if (!UPLOAD_ID_RE.test(String(uploadId || ''))) throw new Error('上传标识无效');
      const entry = active.get(uploadId);
      if (!entry) throw new Error('上传会话不存在或已过期');
      if (offset !== entry.received) throw new Error('分片偏移量不匹配');
      if (typeof base64 !== 'string' || !base64.length) throw new Error('分片数据无效');
      const chunk = Buffer.from(base64, 'base64');
      if (!chunk.length || chunk.length > MAX_UPLOAD_CHUNK_BYTES) throw new Error('分片大小超限');
      if (entry.received + chunk.length > entry.totalSize) throw new Error('分片总大小超出声明长度');
      appendFileSync(entry.path, chunk, { mode: 0o600 });
      entry.received += chunk.length;
      entry.updatedAt = Date.now();
      return { ok: true, received: entry.received };
    },
    consume(uploadId) {
      if (!UPLOAD_ID_RE.test(String(uploadId || ''))) throw new Error('上传标识无效');
      const entry = active.get(uploadId);
      if (!entry) throw new Error('上传会话不存在或已过期');
      try {
        if (entry.received !== entry.totalSize) throw new Error('文档分片未上传完整');
        return { bytes: readFileSync(entry.path), fileName: entry.fileName, mimeType: entry.mimeType };
      } finally {
        removeEntry(uploadId);
      }
    },
    abort(uploadId) {
      if (UPLOAD_ID_RE.test(String(uploadId || ''))) removeEntry(uploadId);
      return { ok: true };
    },
    dispose() {
      for (const id of [...active.keys()]) removeEntry(id);
      try {
        if (existsSync(dir)) {
          for (const name of readdirSync(dir)) {
            if (name.endsWith('.bin')) try { unlinkSync(join(dir, name)); } catch {}
          }
          rmSync(dir, { recursive: true, force: true });
        }
      } catch {}
    }
  };
}
