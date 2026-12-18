import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { discoverPlugins, isPluginDir, parsePlugin, PluginParseError, surfaceCounts } from '../src/parse.js';
import { cleanup, makePlugin, tempDir, writeFile } from './fixtures.js';

test('parses a plugin and counts its surfaces', () => {
  const dir = tempDir();
  try {
    makePlugin(dir, {
      name: 'demo',
      skills: [{ id: 'one' }, { id: 'two' }],
      commands: [{ id: 'go' }],
      agents: [{ id: 'bot' }],
      mcpServers: { api: { type: 'http', url: 'https://example.com/mcp' } },
      hooks: { PostToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: './s.sh' }] }] },
      apps: { demo: { id: 'connector_abc' } },
    });
    const p = parsePlugin(dir);
    assert.equal(p.name, 'demo');
    assert.deepEqual(surfaceCounts(p), {
      skills: 2, commands: 1, agents: 1, mcpServers: 1, hooks: 1, apps: 1,
    });
    assert.equal(p.mcp.servers[0].transport, 'http');
  } finally { cleanup(dir); }
});

test('refuses a directory with no manifest, and says what to do', () => {
  const dir = tempDir();
  try {
    writeFile(dir, 'README.md', 'not a plugin');
    assert.throws(() => parsePlugin(dir), (err) => {
      assert.ok(err instanceof PluginParseError);
      assert.equal(err.code, 'NO_MANIFEST');
      assert.match(err.hint, /plugin\.json/);
      return true;
    });
  } finally { cleanup(dir); }
});

test('reports invalid JSON instead of crashing', () => {
  const dir = tempDir();
  try {
    writeFile(dir, '.codex-plugin/plugin.json', '{ "name": "x", }');
    assert.throws(() => parsePlugin(dir), (err) => {
      assert.equal(err.code, 'BAD_JSON');
      return true;
    });
  } finally { cleanup(dir); }
});

test('requires a name', () => {
  const dir = tempDir();
  try {
    writeFile(dir, '.codex-plugin/plugin.json', '{"version":"1.0.0"}');
    assert.throws(() => parsePlugin(dir), (err) => {
      assert.equal(err.code, 'NO_NAME');
      return true;
    });
  } finally { cleanup(dir); }
});

test('infers stdio transport from a command, http from a url', () => {
  const dir = tempDir();
  try {
    makePlugin(dir, {
      mcpServers: {
        local: { command: 'node', args: ['./server.js'] },
        remote: { url: 'https://example.com/mcp' },
      },
    });
    const p = parsePlugin(dir);
    const byName = Object.fromEntries(p.mcp.servers.map((s) => [s.name, s]));
    assert.equal(byName.local.transport, 'stdio');
    assert.equal(byName.remote.transport, 'http');
  } finally { cleanup(dir); }
});

test('finds skills nested deeper than one level', () => {
  const dir = tempDir();
  try {
    makePlugin(dir, {
      skills: [{ id: 'flat' }],
      nestedSkills: [{ parent: 'group', id: 'deep' }],
    });
    const p = parsePlugin(dir);
    const ids = p.skills.map((s) => s.id).sort();
    assert.deepEqual(ids, ['deep', 'flat']);
  } finally { cleanup(dir); }
});

test('refuses a manifest path that escapes the plugin directory', () => {
  const dir = tempDir();
  try {
    makePlugin(dir, { manifest: { skills: '../outside/' } });
    const p = parsePlugin(dir);
    // The escape is reported, not followed.
    assert.ok(p.warnings.some((w) => /escapes the plugin directory/.test(w)));
  } finally { cleanup(dir); }
});

test('records manifest keys it does not know', () => {
  const dir = tempDir();
  try {
    makePlugin(dir, { manifest: { codexSecurity: { level: 'high' } } });
    const p = parsePlugin(dir);
    assert.deepEqual(p.unknownKeys, ['codexSecurity']);
  } finally { cleanup(dir); }
});

test('discovers plugins inside a repository-shaped directory', () => {
  const dir = tempDir();
  try {
    makePlugin(join(dir, 'plugins', 'a'), { name: 'a' });
    makePlugin(join(dir, 'plugins', 'b'), { name: 'b' });
    const found = discoverPlugins(dir);
    assert.equal(found.length, 2);
    assert.ok(found.every(isPluginDir));
  } finally { cleanup(dir); }
});

test('a plugin directory is discovered as itself, not scanned for children', () => {
  const dir = tempDir();
  try {
    makePlugin(dir, { name: 'solo' });
    assert.deepEqual(discoverPlugins(dir).length, 1);
  } finally { cleanup(dir); }
});
