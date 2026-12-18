/**
 * Minimal YAML frontmatter reader.
 *
 * Deliberately NOT a general YAML parser. portaplug copies skill/agent/command
 * bodies through byte-for-byte, so we only need to *read* a handful of scalar
 * keys (name, description) for reporting and naming. Anything we cannot parse
 * is reported as unknown rather than guessed at, and the original bytes are
 * preserved on disk.
 */

/** Split a document into [frontmatterText, body]. Returns null frontmatter when absent. */
export function splitFrontmatter(text) {
  // Tolerate a UTF-8 BOM and CRLF line endings.
  const src = text.replace(/^﻿/, '');
  if (!/^---\r?\n/.test(src)) return { frontmatter: null, body: src };
  const end = src.indexOf('\n---', 4);
  if (end === -1) return { frontmatter: null, body: src };
  const close = src.indexOf('\n', end + 1);
  const frontmatter = src.slice(src.indexOf('\n') + 1, end + 1);
  const body = close === -1 ? '' : src.slice(close + 1);
  return { frontmatter, body };
}

function stripQuotes(value) {
  const v = value.trim();
  if (v.length >= 2 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'")))) {
    const inner = v.slice(1, -1);
    return v[0] === '"' ? inner.replace(/\\"/g, '"').replace(/\\n/g, '\n') : inner.replace(/''/g, "'");
  }
  return v;
}

/**
 * Read top-level scalar keys from frontmatter text.
 * Handles `key: value`, block scalars (`key: |` / `key: >`), and records the
 * presence of nested/complex keys without interpreting them.
 */
export function readFrontmatter(text) {
  const { frontmatter } = splitFrontmatter(text);
  if (frontmatter === null) return { present: false, keys: [], values: {} };

  const lines = frontmatter.split(/\r?\n/);
  const values = Object.create(null);
  const keys = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    // Only top-level keys (no leading indentation).
    const m = /^([A-Za-z_][\w.-]*)\s*:(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1];
    const rest = m[2];
    keys.push(key);

    const trimmed = rest.trim();
    if (trimmed === '|' || trimmed === '>' || /^[|>][-+]?\d*$/.test(trimmed)) {
      // Block scalar: gather the indented block that follows.
      const block = [];
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].trim() === '') { block.push(''); continue; }
        if (!/^\s/.test(lines[j])) break;
        block.push(lines[j].replace(/^\s{1,4}/, ''));
        i = j;
      }
      values[key] = block.join(trimmed.startsWith('>') ? ' ' : '\n').trim();
      continue;
    }
    if (trimmed === '') {
      // Nested mapping or sequence; we record the key but do not interpret it.
      values[key] = null;
      continue;
    }
    values[key] = stripQuotes(trimmed);
  }

  return { present: true, keys, values };
}
