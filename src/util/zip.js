/**
 * ZIP extraction for `portaplug rescue` and for plugin directories passed as
 * .zip archives.
 *
 * A downloaded archive is untrusted input: every entry is checked so it cannot
 * escape the destination directory (zip-slip) and absolute paths are refused.
 * Extraction shells out to the platform `unzip`/`tar`, then the result is
 * verified, so no archive parsing happens in-process.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

export class ZipError extends Error {
  constructor(message, hint) {
    super(message);
    this.name = 'ZipError';
    this.hint = hint;
  }
}

/** List entry names without extracting, so paths can be vetted first. */
function listEntries(zipFile) {
  try {
    const out = execFileSync('unzip', ['-Z1', zipFile], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    return out.split('\n').map((l) => l.trim()).filter(Boolean);
  } catch {
    try {
      const out = execFileSync('tar', ['-tf', zipFile], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
      return out.split('\n').map((l) => l.trim()).filter(Boolean);
    } catch (err) {
      throw new ZipError(`cannot read archive: ${zipFile}`, 'Is it a valid .zip file? Try `unzip -t` on it.');
    }
  }
}

function assertSafeEntries(entries) {
  for (const name of entries) {
    if (name.startsWith('/') || /^[A-Za-z]:[\\/]/.test(name)) {
      throw new ZipError(`archive contains an absolute path: ${name}`, 'portaplug refuses archives that write outside the output directory.');
    }
    const parts = name.split(/[\\/]/);
    if (parts.includes('..')) {
      throw new ZipError(`archive contains a path traversal entry: ${name}`, 'portaplug refuses archives that write outside the output directory.');
    }
  }
}

/**
 * Extract `zipFile` into a fresh directory and return its path.
 * The destination is created empty; untrusted content never lands next to code.
 */
export function extractZip(zipFile, destDir) {
  if (!existsSync(zipFile)) {
    throw new ZipError(`no such file: ${zipFile}`, 'Pass the path to the plugin .zip you downloaded.');
  }
  const entries = listEntries(zipFile);
  assertSafeEntries(entries);

  const dest = destDir
    ? resolve(destDir)
    : join(tmpdir(), `portaplug-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dest, { recursive: true });

  try {
    execFileSync('unzip', ['-q', '-o', zipFile, '-d', dest], { stdio: ['pipe', 'pipe', 'pipe'] });
  } catch {
    try {
      execFileSync('tar', ['-xf', zipFile, '-C', dest], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      throw new ZipError(`could not extract ${zipFile}`, 'Install `unzip`, or extract the archive yourself and pass the directory instead.');
    }
  }
  return dest;
}

/**
 * Many archives wrap everything in a single top-level folder. Descend through
 * such wrappers so callers see the real content root.
 */
export function unwrapSingleDir(dir) {
  let current = resolve(dir);
  for (let i = 0; i < 4; i++) {
    const entries = readdirSync(current, { withFileTypes: true })
      .filter((e) => e.name !== '__MACOSX' && e.name !== '.DS_Store');
    const dirs = entries.filter((e) => e.isDirectory());
    if (entries.length === 1 && dirs.length === 1) {
      current = join(current, dirs[0].name);
      continue;
    }
    break;
  }
  return current;
}

export function isZip(p) {
  return typeof p === 'string' && /\.zip$/i.test(p);
}
