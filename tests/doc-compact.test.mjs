import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { deflateRawSync, deflateSync } from 'node:zlib';
import {
  compactDocumentBytes,
  createDocUploadStore,
  readValidatedLocalDocFile
} from '../packages/chat-flow/doc-compactor.mjs';
import { registerModule } from '../packages/chat-flow/service.mjs';
import { CHAT_FLOW_DEFAULTS } from '../packages/chat-flow/settings.mjs';
import { createHookBus } from '../packages/core/hook-bus.mjs';
import { createSettingsStore, DEFAULT_SETTINGS, normalizeSettings } from '../lib/settings.mjs';
import { uninstallPlugin } from '../lib/lifecycle.mjs';

const REPO_ROOT = join(import.meta.dirname, '..');
const CID = '11111111-2222-3333-4444-555555555555';

// Minimal ZIP builder (store/deflate) for synthetic DOCX & XLSX test fixtures without external deps.
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const comp = deflateRawSync(raw);
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, comp);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + comp.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

function makeTinyPng() {
  const chunk = (tag, data) => {
    const tagBuf = Buffer.from(tag, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([tagBuf, data])), 0);
    return Buffer.concat([len, tagBuf, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const idat = deflateSync(Buffer.from([0, 255, 0, 0]));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

function makeDocxWithImage(pngBytes) {
  return buildZip([
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`],
    ['word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/arch.png"/>
</Relationships>`],
    ['word/media/arch.png', pngBytes],
    ['word/document.xml', `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
<w:body>
  <w:p><w:r><w:t>系统架构说明</w:t></w:r></w:p>
  <w:p><w:r><w:t>核心正文不可丢弃。</w:t></w:r></w:p>
  <w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="图1" descr="部署拓扑图"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
</w:body></w:document>`]
  ]);
}

function makeMultiSheetXlsx(rowCount = 180) {
  const rowsXml = ['<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>'];
  for (let i = 1; i <= rowCount; i++) {
    rowsXml.push(`<row r="${i + 1}"><c r="A${i + 1}" t="s"><v>3</v></c><c r="B${i + 1}"><v>${i * 10}</v></c><c r="C${i + 1}"><v>${(i * 1.5).toFixed(1)}</v></c></row>`);
  }
  return buildZip([
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="销售明细" sheetId="1" r:id="rId1"/>
    <sheet name="年度汇总" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`],
    ['xl/sharedStrings.xml', `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="5" uniqueCount="5">
  <si><t>区域</t></si><si><t>销量</t></si><si><t>收入</t></si><si><t>华东</t></si><si><t>总计</t></si>
</sst>`],
    ['xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml.join('')}</sheetData></worksheet>`],
    ['xl/worksheets/sheet2.xml', `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
  <row r="1"><c r="A1" t="s"><v>4</v></c><c r="B1"><f>SUM(销售明细!B2:B181)</f><v>162900</v></c></row>
</sheetData></worksheet>`]
  ]);
}

function makeTextPdf(lines) {
  const ops = lines.map((line, i) => `${i === 0 ? '72 720 Td' : '0 -18 Td'} (${line.replace(/[()\\]/g, '\\$&')}) Tj`).join(' ');
  const stream = Buffer.from(`BT /F1 12 Tf ${ops} ET`, 'ascii');
  const objs = [
    Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'),
    Buffer.from('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n'),
    Buffer.from('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n'),
    Buffer.concat([Buffer.from(`4 0 obj\n<< /Length ${stream.length} >>\nstream\n`), stream, Buffer.from('\nendstream\nendobj\n')]),
    Buffer.from('5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n')
  ];
  const parts = [Buffer.from('%PDF-1.4\n')];
  let pos = parts[0].length;
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(pos);
    parts.push(obj);
    pos += obj.length;
  }
  const xref = ['xref', `0 ${offsets.length}`, '0000000000 65535 f ', ...offsets.slice(1).map(o => `${String(o).padStart(10, '0')} 00000 n `)].join('\n') + '\n';
  parts.push(Buffer.from(xref));
  parts.push(Buffer.from(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${pos}\n%%EOF\n`));
  return Buffer.concat(parts);
}

test('DOCX with embedded PNG spills original, full Markdown, and exact untouched image asset', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agy-doc-docx-'));
  try {
    mkdirSync(join(home, '.gemini', 'antigravity', 'brain', CID), { recursive: true });
    const png = makeTinyPng();
    const docx = makeDocxWithImage(png);
    const res = await compactDocumentBytes({ bytes: docx, fileName: '架构方案.docx', conversationId: CID, home });

    assert.equal(res.ok, true);
    assert.equal(res.delivery, 'index_card');
    assert.equal(res.format, 'docx');
    assert.equal(res.assetCount, 1);
    assert.equal(readFileSync(res.originalPath).equals(docx), true);
    assert.equal(readFileSync(res.assets[0].path).equals(png), true);

    const md = readFileSync(res.markdownPath, 'utf8');
    assert.match(md, /系统架构说明/);
    assert.match(md, /核心正文不可丢弃/);
    assert.ok(md.includes(res.assets[0].path), 'document.md links extracted asset path');
    assert.ok(res.text.includes(res.assets[0].path), 'index card links extracted asset path');
    assert.ok(res.text.includes('部署拓扑图'), 'index card keeps embedded image alt text');
    assert.equal(existsSync(join(res.docDir, 'manifest.json')), true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('multi-sheet XLSX exports 100% lossless per-sheet CSVs with column stats and head/tail preview', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agy-doc-xlsx-'));
  try {
    mkdirSync(join(home, '.gemini', 'antigravity', 'brain', CID), { recursive: true });
    const xlsx = makeMultiSheetXlsx(180);
    const res = await compactDocumentBytes({ bytes: xlsx, fileName: '财务报表.xlsx', conversationId: CID, home });

    assert.equal(res.ok, true);
    assert.equal(res.delivery, 'index_card');
    assert.equal(res.format, 'xlsx');
    assert.equal(res.sheetCount, 2);
    assert.equal(res.totalRows, 182);
    assert.equal(readFileSync(res.originalPath).equals(xlsx), true);

    const csv1Lines = readFileSync(res.sheets[0].csvPath, 'utf8').trim().split('\n');
    assert.equal(csv1Lines.length, 181);
    assert.equal(csv1Lines[0], '区域,销量,收入');
    assert.equal(csv1Lines[1], '华东,10,1.5');
    assert.equal(csv1Lines[180], '华东,1800,270');

    const csv2 = readFileSync(res.sheets[1].csvPath, 'utf8');
    assert.match(csv2, /总计,162900/);
    assert.match(res.text, /销量\(int 10\.\.1800, n=180\)/);
    assert.match(res.text, /Tail \(last 3 rows\)/);
    assert.match(res.text, /1800/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('large CSV uses fast lossless tabular path and text/scanned PDFs route without information loss', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agy-doc-pdf-csv-'));
  try {
    mkdirSync(join(home, '.gemini', 'antigravity', 'brain', CID), { recursive: true });

    // Large CSV (>2500 rows)
    const csvRows = ['id,amount,note'];
    for (let i = 1; i <= 2500; i++) csvRows.push(`${i},${i * 2},row-${i}`);
    const csvBuf = Buffer.from(csvRows.join('\n') + '\n', 'utf8');
    const csvRes = await compactDocumentBytes({ bytes: csvBuf, fileName: 'orders.csv', conversationId: CID, home });
    assert.equal(csvRes.delivery, 'index_card');
    assert.equal(csvRes.totalRows, 2501);
    assert.equal(readFileSync(csvRes.sheets[0].csvPath, 'utf8').trim().split('\n').length, 2501);
    assert.match(csvRes.text, /amount\(int 2\.\.5000, n=2500\)/);

    // Valid text PDF -> inline full text when concise
    const pdfBuf = makeTextPdf([
      'Quarterly Revenue Report 2026',
      'Total revenue reached 42.5 million USD across all regions with 18 percent growth.',
      'Engineering delivered 14 major platform milestones on schedule.'
    ]);
    const pdfRes = await compactDocumentBytes({ bytes: pdfBuf, fileName: 'report.pdf', conversationId: CID, home });
    assert.equal(pdfRes.ok, true);
    assert.equal(pdfRes.delivery, 'inline');
    assert.match(pdfRes.text, /Quarterly Revenue Report 2026/);

    // Scanned PDF <= 4 MiB -> falls back to native upload for multimodal vision
    const fakeNeedsOcr = {
      formatFromBytes: () => 'pdf',
      formatFromPath: () => 'pdf',
      toMarkdownBytes() {
        const err = new Error('page 1 of 3 needs OCR');
        err.code = 'needsOcr';
        err.pages = [1, 2, 3];
        err.pageCount = 3;
        throw err;
      }
    };
    const smallScan = await compactDocumentBytes({
      bytes: Buffer.alloc(1024 * 600, 0x25),
      fileName: 'scan-small.pdf',
      conversationId: CID,
      home,
      anydocOverride: fakeNeedsOcr
    });
    assert.equal(smallScan.delivery, 'fallback_native');
    assert.equal(smallScan.reason, 'needs_ocr');

    // Scanned PDF > 4 MiB -> preserves original on disk + emits Scanned PDF Index Card
    const bigScan = await compactDocumentBytes({
      bytes: Buffer.alloc(4 * 1024 * 1024 + 1024, 0x25),
      fileName: 'scan-huge.pdf',
      conversationId: CID,
      home,
      anydocOverride: fakeNeedsOcr
    });
    assert.equal(bigScan.delivery, 'index_card');
    assert.equal(bigScan.reason, 'needs_ocr_large');
    assert.equal(existsSync(bigScan.originalPath), true);
    assert.match(bigScan.text, /3 of 3 page\(s\) have no extractable text layer/);

    // Remote SSH huge document cannot spill an unreachable local path -> falls back gracefully
    const sshHuge = await compactDocumentBytes({
      bytes: csvBuf,
      fileName: 'orders.csv',
      conversationId: CID,
      home,
      isRemoteSsh: true
    });
    assert.equal(sshHuge.delivery, 'fallback_native');
    assert.equal(sshHuge.reason, 'ssh_spill_unavailable');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('trust boundaries block non-document reads, symlinks, out-of-order upload chunks, and clean .agy-doc-compact on uninstall', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-doc-sec-'));
  try {
    const secretFile = join(root, '.env');
    writeFileSync(secretFile, 'API_KEY=secret', 'utf8');
    assert.throws(() => readValidatedLocalDocFile(secretFile), /不支持的文档类型/);

    const realCsv = join(root, 'data.csv');
    writeFileSync(realCsv, 'a,b\n1,2\n', 'utf8');
    const linkCsv = join(root, 'link.csv');
    symlinkSync(realCsv, linkCsv);
    assert.throws(() => readValidatedLocalDocFile(linkCsv), /常规文档文件/);
    assert.equal(readValidatedLocalDocFile(realCsv).fileName, 'data.csv');

    // Chunked upload store
    const uploads = createDocUploadStore(join(root, 'data'));
    const payload = Buffer.from('k,v\nalpha,1\nbeta,2\n', 'utf8');
    const { uploadId } = uploads.begin({ fileName: 'chunked.csv', totalSize: payload.length });
    assert.throws(() => uploads.append({ uploadId, offset: 5, base64: payload.toString('base64') }), /偏移量/);
    uploads.append({ uploadId, offset: 0, base64: payload.subarray(0, 8).toString('base64') });
    uploads.append({ uploadId, offset: 8, base64: payload.subarray(8).toString('base64') });
    const consumed = uploads.consume(uploadId);
    assert.equal(consumed.bytes.equals(payload), true);
    assert.throws(() => uploads.consume(uploadId), /不存在/);
    uploads.dispose();

    // Settings validation
    assert.equal(normalizeSettings().docCompact, true);
    assert.equal(normalizeSettings().docCompactInlineChars, 16000);
    const store = createSettingsStore(join(root, 'settings'));
    assert.equal(store.set({ docCompact: false, docCompactInlineChars: 32000 }).docCompactInlineChars, 32000);
    assert.throws(() => store.set({ docCompactInlineChars: 9999 }), /无效/);

    // Uninstall cleans .agy-doc-compact while preserving sibling scratch files
    const home = join(root, 'home');
    const scratch = join(home, '.gemini', 'antigravity', 'brain', CID, 'scratch');
    mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
    writeFileSync(join(home, '.gemini', 'config', 'config.json'), '{}', 'utf8');
    writeFileSync(join(home, '.gemini', 'config', 'hooks.json'), '{}', 'utf8');
    mkdirSync(join(scratch, '.agy-doc-compact', 'abc'), { recursive: true });
    writeFileSync(join(scratch, '.agy-doc-compact', 'abc', 'document.md'), 'indexed', 'utf8');
    writeFileSync(join(scratch, 'user-note.txt'), 'keep me', 'utf8');
    await uninstallPlugin({ home, purge: true, stop: async () => ({ stopped: 0 }), skipAgyFast: true });
    assert.equal(existsSync(join(scratch, '.agy-doc-compact')), false);
    assert.equal(readFileSync(join(scratch, 'user-note.txt'), 'utf8'), 'keep me');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('composer end-to-end: chunked XLSX drop becomes index chip even at 0 slots, small PDF passes through, send expands cleanly', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-doc-e2e-'));
  try {
    const home = join(root, 'home');
    const dataDir = join(root, 'data');
    mkdirSync(join(home, '.gemini', 'antigravity', 'brain', CID), { recursive: true });
    mkdirSync(dataDir, { recursive: true });

    const bus = createHookBus();
    const curSettings = { ...DEFAULT_SETTINGS, ...CHAT_FLOW_DEFAULTS };
    await registerModule(bus, {
      pluginRoot: REPO_ROOT,
      home,
      dataDir,
      appDir: join(home, '.gemini', 'antigravity'),
      settings: { get: () => curSettings },
      remote: { markdown: async () => '' }
    });

    const nativeAttached = [];
    const sentPayloads = [];
    const dialogs = [];
    let state = { toJSON: () => ({ root: { children: [{ type: 'paragraph', children: [] }] } }) };
    const nodes = () => state.toJSON().root.children[0].children;
    const setNodes = list => { state = { toJSON: () => ({ root: { children: [{ type: 'paragraph', children: list }] } }) }; };

    const service = {
      forkConversation() {},
      async sendUserCascadeMessage(payload) { sentPayloads.push(payload); return payload; }
    };
    const box = { getMediaAttachments: () => [], setMediaAttachments() {} };
    const editor = {
      getRootElement: () => editable,
      getEditorState: () => state,
      setEditorState: next => { state = next; },
      update(fn) {
        const list = nodes();
        editor._pendingEditorState = {
          _nodeMap: new Map(list.map((node, i) => [i, {
            getData: () => node.data,
            setData: d => { node.data = d; },
            getIndexWithinParent: () => i,
            getParent: () => ({ select: (a, b) => ({ insertRawText: text => {
              const next = [...list];
              next.splice(a, b - a, ...(text ? [{ type: 'text', text }] : []));
              setNodes(next);
            } }) })
          }]))
        };
        try { fn(); } finally { editor._pendingEditorState = null; }
      }
    };
    const fiber = value => ({ tag: 10, type: {}, memoizedProps: { value } });
    const editable = {
      isConnected: true,
      nodeType: 1,
      closest: sel => sel.includes('agent-input-box') || sel.includes('surface-composer-card') ? editable : null,
      __reactFiber$f: {
        ...fiber({ inputBoxRef: { current: box }, getLexicalEditor: () => editor }),
        return: { ...fiber(service), return: fiber({ cascadeId: CID }) }
      }
    };

    const doc = {
      title: 'Antigravity',
      activeElement: editable,
      addEventListener() {},
      removeEventListener() {},
      querySelector: () => editable,
      querySelectorAll: () => [editable],
      body: { append: d => dialogs.push(d) },
      createElement: type => ({
        type, style: {}, children: [],
        append(...kids) { this.children.push(...kids); },
        setAttribute() {}, addEventListener() {}, showModal() {}, close() {}, select() {}
      })
    };

    const ctx = vm.createContext({
      document: doc,
      location: { pathname: `/c/${CID}`, search: '' },
      File, Blob, Uint8Array, btoa, atob, TextEncoder,
      crypto: { randomUUID },
      B: { createElement: (type, props, ...children) => ({ type, props, children }) },
      pill: () => 'native-pill',
      composerMediaHook: () => ({
        handleMediaFiles: async files => { nativeAttached.push(...files); },
        handleMediaPaste: async item => { nativeAttached.push(item.getAsFile()); }
      }),
      __agyNativeBindings: {
        names: { contextScopePill: 'pill', composerMediaHandler: 'composerMediaHook' },
        Gy(_ed, item) {
          setNodes([...nodes(), {
            type: 'contextScopeItemMention',
            data: { data: JSON.stringify({ dynamicContext: item.scopeItem.value }) }
          }]);
        }
      }
    });
    vm.runInContext(readFileSync(join(REPO_ROOT, 'lib', 'native-client.js'), 'utf8'), ctx);
    vm.runInContext(readFileSync(join(REPO_ROOT, 'packages', 'chat-flow', 'native-long-paste.js'), 'utf8'), ctx);

    const adapter = ctx.__agyNativeAdapter;
    adapter.setDocCompact(true);
    ctx.__agyLongPaste.setOptions({
      mode: 'chip',
      threshold: 1000,
      language: 'zh-CN',
      docCompact: true,
      request: async (method, payload) => {
        const res = await bus.dispatchRpc(method, { ...payload, method }, { resolveHost: async () => '', sshKind: '' });
        return res.reply;
      }
    });

    // Simulate 0 remaining native slots (5/5 already full), dropping 1 XLSX + 1 small PDF
    const handler = ctx.composerMediaHook(null, 5, null, null, 5, new Map([['application/pdf', true]]));
    const xlsxFile = new File([makeMultiSheetXlsx(180)], 'sales-q4.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    const smallPdf = new File([makeTextPdf(['Short PDF'])], 'tiny.pdf', { type: 'application/pdf' });

    await handler.handleMediaFiles([xlsxFile, smallPdf]);

    // XLSX became an inline Document Chip (even at 0 native slots); small PDF passed through natively!
    assert.equal(nativeAttached.length, 1);
    assert.equal(nativeAttached[0].name, 'tiny.pdf');
    assert.equal(nodes().length, 1);

    const pillEl = ctx.pill({ item: { scopeItem: { case: 'dynamicContext', value: JSON.parse(nodes()[0].data.data).dynamicContext } } });
    assert.match(pillEl.children[0], /sales-q4\.xlsx/);

    // Send expands the chip into the lossless Index Card without attaching binary media
    const items = nodes().map(n => ({
      chunk: { case: 'item', value: { scopeItem: { case: 'dynamicContext', value: JSON.parse(n.data.data).dynamicContext } } }
    }));
    await service.sendUserCascadeMessage({ cascadeId: CID, items, media: [] });
    assert.equal(sentPayloads.length, 1);
    const outText = sentPayloads[0].items.map(i => i.chunk.value).join('');
    assert.match(outText, /\[Document #1: sales-q4\.xlsx\]/);
    assert.match(outText, /01-销售明细\.csv/);
    assert.equal(sentPayloads[0].media.length, 0);

    // Also test clicking preview dialog's "Attach original file" escape hatch on a large PDF
    const largePdfBuf = Buffer.concat([
      makeTextPdf(['Annual Report', 'Detailed breakdown of operations across regions.']),
      Buffer.alloc(520 * 1024, 0x20)
    ]);
    const largePdf = new File([largePdfBuf], 'annual.pdf', { type: 'application/pdf' });
    await handler.handleMediaFiles([largePdf]);
    assert.equal(nodes().length, 2);
    const pdfPill = ctx.pill({ item: { scopeItem: { case: 'dynamicContext', value: JSON.parse(nodes()[1].data.data).dynamicContext } } });
    pdfPill.props.onClick({ preventDefault() {}, stopPropagation() {} });
    assert.equal(dialogs.length, 1);
    const attachOrigBtn = dialogs[0].children.at(-1).children.find(el => el.textContent === '改用原文件上传');
    assert.ok(attachOrigBtn, 'Supported MIME types expose fallback native upload button');
    await attachOrigBtn.onclick();
    assert.equal(nativeAttached.some(f => f.name === 'annual.pdf'), true);

    bus.unload('chat-flow');
    adapter.dispose();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('delimited attachments preserve long cells, ragged rows and final fields through inline, index and native delivery', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agy-doc-cell-'));
  try {
    mkdirSync(join(home, '.gemini', 'antigravity', 'brain', CID), { recursive: true });
    for (const [ext, separator] of [['csv', ','], ['tsv', '\t']]) {
      const ingest = (raw, options = {}) => compactDocumentBytes({
        bytes: Buffer.from(raw), fileName: 'catalog.' + ext, home, conversationId: CID, ...options
      });
      const row = length => 'id' + separator + 'notes\n42' + separator + 'a'.repeat(length) + 'CELL_END' + separator.repeat(65) + 'FINAL_FIELD\n';
      const short = row(3000), long = row(140000);
      assert.ok((await ingest(short)).text.endsWith(short));
      const local = await ingest(long);
      assert.equal(local.delivery, 'index_card');
      assert.equal(readFileSync(local.originalPath, 'utf8'), long);
      assert.match(readFileSync(local.sheets[0].csvPath, 'utf8'), /CELL_END,+FINAL_FIELD/);
      assert.equal((await ingest(long, { isRemoteSsh: true })).delivery, 'fallback_native');
      assert.equal((await ingest(long, { conversationId: '' })).delivery, 'fallback_native');
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});
