/** Small filesystem helpers shared by the converters. */

import { cpSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Write pretty JSON, creating parent directories as needed. */
export function writeJson(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

/** Write text, creating parent directories as needed. */
export function writeText(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/**
 * Copy a plugin tree, preserving bundled files (scripts, assets, references)
 * that skills reference by relative path. `skip(rel)` drops a top-level entry.
 */
export function copyPluginTree(src, dest, { skip = () => false } = {}) {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const rel = entry.name;
    if (rel === '.git' || rel === 'node_modules') continue;
    if (skip(rel)) continue;
    cpSync(join(src, rel), join(dest, rel), { recursive: true, dereference: true });
  }
}
