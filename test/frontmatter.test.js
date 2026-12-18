import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFrontmatter, splitFrontmatter } from '../src/util/frontmatter.js';

test('reads simple scalar keys', () => {
  const fm = readFrontmatter('---\nname: triage\ndescription: Sort an inbox\n---\n\nbody\n');
  assert.equal(fm.present, true);
  assert.equal(fm.values.name, 'triage');
  assert.equal(fm.values.description, 'Sort an inbox');
});

test('reports absent frontmatter rather than guessing', () => {
  const fm = readFrontmatter('# Just a heading\n\ntext\n');
  assert.equal(fm.present, false);
  assert.deepEqual(fm.keys, []);
});

test('strips quotes and unescapes double-quoted values', () => {
  const fm = readFrontmatter('---\ndescription: "Use when the user says \\"ship it\\""\n---\n');
  assert.equal(fm.values.description, 'Use when the user says "ship it"');
});

test('handles block scalars, which real plugins use for long descriptions', () => {
  const text = '---\nname: x\ndescription: |\n  First line.\n  Second line.\n---\nbody\n';
  const fm = readFrontmatter(text);
  assert.equal(fm.values.description, 'First line.\nSecond line.');
});

test('folds a > block scalar onto one line', () => {
  const fm = readFrontmatter('---\ndescription: >\n  folded one\n  folded two\n---\n');
  assert.equal(fm.values.description, 'folded one folded two');
});

test('records nested keys without interpreting them', () => {
  const fm = readFrontmatter('---\nname: x\nmetadata:\n  category: test\n  nested: 1\n---\n');
  assert.ok(fm.keys.includes('metadata'));
  assert.equal(fm.values.metadata, null);
  // A nested key must not leak out as a top-level key.
  assert.ok(!fm.keys.includes('category'));
});

test('tolerates CRLF and a BOM', () => {
  const fm = readFrontmatter('﻿---\r\nname: crlf\r\ndescription: works\r\n---\r\nbody\r\n');
  assert.equal(fm.values.name, 'crlf');
  assert.equal(fm.values.description, 'works');
});

test('splitFrontmatter preserves the body byte-for-byte', () => {
  const body = '# Title\n\nSome *markdown* with --- dashes inside.\n';
  const { body: out } = splitFrontmatter(`---\nname: x\n---\n${body}`);
  assert.equal(out, body);
});

test('an unterminated frontmatter block is treated as body, not parsed', () => {
  const text = '---\nname: broken\nno closing delimiter\n';
  const fm = readFrontmatter(text);
  assert.equal(fm.present, false);
});
