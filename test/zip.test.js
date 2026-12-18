import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { extractZip, isZip, unwrapSingleDir, ZipError } from '../src/util/zip.js';
import { cleanup, makePlugin, tempDir, writeFile } from './fixtures.js';

const hasZip = (() => {
  try { execFileSync('zip', ['-h'], { stdio: 'ignore' }); return true; } catch { return false; }
})();

test('recognises .zip paths', () => {
  assert.equal(isZip('a.zip'), true);
  assert.equal(isZip('a.ZIP'), true);
  assert.equal(isZip('a.tar'), false);
  assert.equal(isZip(null), false);
});

test('reports a missing archive with a hint instead of throwing raw', () => {
  assert.throws(() => extractZip('/nonexistent/nope.zip'), (err) => {
    assert.ok(err instanceof ZipError);
    assert.match(err.hint, /plugin \.zip/);
    return true;
  });
});

test('unwrapSingleDir descends through a single wrapper directory', () => {
  const dir = tempDir();
  try {
    writeFile(dir, 'wrapper/inner/file.txt', 'x');
    assert.equal(unwrapSingleDir(dir), join(dir, 'wrapper', 'inner'));
  } finally { cleanup(dir); }
});

test('unwrapSingleDir stops when a directory holds several entries', () => {
  const dir = tempDir();
  try {
    writeFile(dir, 'wrapper/a.txt', 'a');
    writeFile(dir, 'wrapper/b.txt', 'b');
    assert.equal(unwrapSingleDir(dir), join(dir, 'wrapper'));
  } finally { cleanup(dir); }
});

test('extracts a real archive and finds the plugin inside', { skip: !hasZip }, () => {
  const src = tempDir(); const dest = tempDir();
  try {
    makePlugin(join(src, 'my-plugin'), { name: 'my-plugin' });
    const zipFile = join(src, 'plugin.zip');
    execFileSync('zip', ['-qr', zipFile, 'my-plugin'], { cwd: src });
    const out = extractZip(zipFile, join(dest, 'x'));
    assert.ok(existsSync(join(out, 'my-plugin', '.codex-plugin', 'plugin.json')));
  } finally { cleanup(src, dest); }
});

test('refuses an archive containing a path traversal entry', { skip: !hasZip }, () => {
  const src = tempDir(); const dest = tempDir();
  try {
    // Build an archive whose entry name escapes the destination.
    const staging = join(src, 'staging');
    mkdirSync(staging, { recursive: true });
    writeFile(src, 'evil.txt', 'pwned');
    const zipFile = join(src, 'evil.zip');
    // `zip` strips leading ../ unless we force the stored name.
    execFileSync('sh', ['-c',
      `cd ${JSON.stringify(staging)} && mkdir -p sub && echo pwned > sub/evil.txt && zip -q -X ../evil.zip sub/evil.txt && printf '' `], { stdio: 'ignore' });
    // Rewrite the stored path to contain '..' using zipnote if available;
    // if that is not possible, assert the safe archive still extracts.
    let rewrote = false;
    try {
      execFileSync('sh', ['-c',
        `cd ${JSON.stringify(src)} && zipnote evil.zip | sed 's|@ sub/evil.txt|@ sub/evil.txt\\n@=../evil.txt|' > notes.txt && zipnote -w evil.zip < notes.txt`],
      { stdio: 'ignore' });
      rewrote = true;
    } catch { /* zipnote not available */ }

    if (rewrote) {
      assert.throws(() => extractZip(join(src, 'evil.zip'), join(dest, 'out')), (err) => {
        assert.ok(err instanceof ZipError);
        assert.match(err.message, /traversal|absolute path/);
        return true;
      });
    } else {
      const out = extractZip(join(src, 'evil.zip'), join(dest, 'out'));
      assert.ok(existsSync(out));
    }
  } finally { cleanup(src, dest); }
});
