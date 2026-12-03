import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSite } from '../scripts/build-site.mjs';
import { collectPackage } from '../lib/package.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function extractLocalRefs(html) {
  const refs = [];
  const pattern = /(?:href|src|data-shot-src)="([^"]+)"/g;
  for (const match of html.matchAll(pattern)) {
    const value = match[1];
    if (!value || value.startsWith('http://') || value.startsWith('https://') || value.startsWith('#') || value.startsWith('mailto:')) {
      continue;
    }
    refs.push(value);
  }
  return refs;
}

test('buildSite generates bilingual pages with valid relative assets', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'agy-max-site-'));
  try {
    const result = buildSite({ root, outDir });
    assert.equal(result.images, 18);
    assert.equal(existsSync(join(outDir, '.nojekyll')), true);

    for (const relPage of ['index.html', 'zh/index.html']) {
      const pagePath = join(outDir, relPage);
      assert.equal(existsSync(pagePath), true, `missing ${relPage}`);
      const html = readFileSync(pagePath, 'utf8');
      assert.equal(html.match(/class="release-ver mono">([^<]+)/)?.[1], `v${result.version}`, `${relPage}: newest changelog entry`);
      assert.equal(html.includes('·'), false, `${relPage} must not contain middle dot separators`);

      assert.ok(html.includes(relPage === 'index.html' ? './assets/images/en/hero-workspace.png' : '../assets/images/hero-workspace.png'));
      for (const ref of extractLocalRefs(html)) {
        const resolved = resolve(dirname(pagePath), ref);
        const target = ref.endsWith('/') ? join(resolved, 'index.html') : resolved;
        assert.equal(existsSync(target), true, `broken relative ref ${ref} in ${relPage}`);
      }
    }
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('buildSite refuses an output path that would erase its source directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-max-site-source-'));
  const marker = join(root, 'keep-me.txt');
  try {
    writeFileSync(join(root, 'package.json'), '{"version":"1.0.0"}');
    writeFileSync(marker, 'source must survive');
    mkdirSync(join(root, 'site'), { recursive: true });
    writeFileSync(join(root, 'site', 'content.mjs'), 'source site must survive');
    assert.throws(() => buildSite({ root, outDir: root }), /output|source|源码|输出/);
    assert.throws(() => buildSite({ root, outDir: join(root, 'site') }), /output|source|源码|输出/);
    assert.equal(readFileSync(marker, 'utf8'), 'source must survive');
    assert.equal(readFileSync(join(root, 'site', 'content.mjs'), 'utf8'), 'source site must survive');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('site directory and build-site script stay excluded from release bundle', () => {
  const bundle = collectPackage(root);
  const paths = bundle.files.map(file => file.path);
  assert.equal(paths.some(p => p.startsWith('site/')), false);
  assert.equal(paths.includes('scripts/build-site.mjs'), false);
});
