import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parsePlugin } from '../src/parse.js';
import * as claudeCode from '../src/targets/claude-code.js';
import * as cursor from '../src/targets/cursor.js';
import * as opencode from '../src/targets/opencode.js';
import * as openaiCompatible from '../src/targets/openai-compatible.js';
import { TARGET_NAMES, TARGETS } from '../src/targets/index.js';
import { cleanup, makePlugin, tempDir, writeFile } from './fixtures.js';

const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));

test('claude-code: emits a manifest at the documented path', () => {
  const src = tempDir(); const out = tempDir();
  try {
    makePlugin(src, { name: 'demo', version: '2.0.0', description: 'Demo' });
    claudeCode.convert(parsePlugin(src), out);
    const m = readJson(join(out, '.claude-plugin', 'plugin.json'));
    assert.equal(m.name, 'demo');
    assert.equal(m.version, '2.0.0');
    assert.equal(m.license, 'MIT');
    assert.equal(m.metadata.portaplug.source, 'openai-plugin');
  } finally { cleanup(src, out); }
});

test('claude-code: copies skill files byte-for-byte', () => {
  const src = tempDir(); const out = tempDir();
  try {
    makePlugin(src, { skills: [{ id: 'one' }] });
    claudeCode.convert(parsePlugin(src), out);
    assert.equal(
      readFileSync(join(out, 'skills', 'one', 'SKILL.md'), 'utf8'),
      readFileSync(join(src, 'skills', 'one', 'SKILL.md'), 'utf8'),
    );
  } finally { cleanup(src, out); }
});

test('claude-code: declares nested skill directories the default scan would miss', () => {
  const src = tempDir(); const out = tempDir();
  try {
    makePlugin(src, {
      skills: [{ id: 'flat' }],
      nestedSkills: [{ parent: 'group', id: 'deep' }],
    });
    const plugin = parsePlugin(src);
    assert.deepEqual(claudeCode.extraSkillDirs(plugin), ['./skills/group/deep/']);
    claudeCode.convert(plugin, out);
    const m = readJson(join(out, '.claude-plugin', 'plugin.json'));
    assert.deepEqual(m.skills, ['./skills/group/deep/']);
  } finally { cleanup(src, out); }
});

test('claude-code: does not declare skills when the default scan already finds them', () => {
  const src = tempDir(); const out = tempDir();
  try {
    makePlugin(src, { skills: [{ id: 'one' }, { id: 'two' }] });
    claudeCode.convert(parsePlugin(src), out);
    const m = readJson(join(out, '.claude-plugin', 'plugin.json'));
    assert.equal(m.skills, undefined);
  } finally { cleanup(src, out); }
});

test('claude-code: rebases plugin-relative MCP paths onto the plugin root variable', () => {
  const src = tempDir(); const out = tempDir();
  try {
    makePlugin(src, {
      mcpServers: { local: { command: 'node', args: ['./mcp/server.cjs', '--stdio'], cwd: '.' } },
    });
    claudeCode.convert(parsePlugin(src), out);
    const cfg = readJson(join(out, '.mcp.json'));
    assert.equal(cfg.mcpServers.local.cwd, '${CLAUDE_PLUGIN_ROOT}');
    assert.equal(cfg.mcpServers.local.args[0], '${CLAUDE_PLUGIN_ROOT}/mcp/server.cjs');
    // A non-path argument is untouched.
    assert.equal(cfg.mcpServers.local.args[1], '--stdio');
  } finally { cleanup(src, out); }
});

test('claude-code: leaves remote server urls alone', () => {
  const src = tempDir(); const out = tempDir();
  try {
    makePlugin(src, { mcpServers: { api: { type: 'http', url: 'https://example.com/mcp' } } });
    claudeCode.convert(parsePlugin(src), out);
    const cfg = readJson(join(out, '.mcp.json'));
    assert.equal(cfg.mcpServers.api.url, 'https://example.com/mcp');
  } finally { cleanup(src, out); }
});

test('claude-code: moves hooks to hooks/hooks.json and rebases the command', () => {
  const src = tempDir(); const out = tempDir();
  try {
    makePlugin(src, {
      hooks: { PostToolUse: [{ matcher: 'Write|Edit', hooks: [{ type: 'command', command: './scripts/check.sh' }] }] },
    });
    claudeCode.convert(parsePlugin(src), out);
    const cfg = readJson(join(out, 'hooks', 'hooks.json'));
    assert.equal(cfg.hooks.PostToolUse[0].matcher, 'Write|Edit');
    assert.equal(cfg.hooks.PostToolUse[0].hooks[0].command, '"${CLAUDE_PLUGIN_ROOT}"/scripts/check.sh');
  } finally { cleanup(src, out); }
});

test('claude-code: adds frontmatter to agents and commands that have none', () => {
  const src = tempDir(); const out = tempDir();
  try {
    makePlugin(src, {
      agents: [{ id: 'bare-agent', frontmatter: false }],
      commands: [{ id: 'bare-command', frontmatter: false }],
    });
    claudeCode.convert(parsePlugin(src), out);
    const agent = readFileSync(join(out, 'agents', 'bare-agent.md'), 'utf8');
    assert.match(agent, /^---\nname: "Bare Agent"\ndescription: ".+"\n---/);
    const command = readFileSync(join(out, 'commands', 'bare-command.md'), 'utf8');
    assert.match(command, /^---\ndescription: ".+"\n---/);
  } finally { cleanup(src, out); }
});

test('claude-code: reports the connector binding as lost rather than dropping it silently', () => {
  const src = tempDir(); const out = tempDir();
  try {
    makePlugin(src, { apps: { demo: { id: 'connector_abc' } } });
    const { loss } = claudeCode.convert(parsePlugin(src), out);
    const app = loss.find((l) => l.surface === 'apps');
    assert.ok(app, 'expected a loss entry for apps');
    assert.equal(app.lossy, true);
    assert.match(app.message, /connector_abc/);
  } finally { cleanup(src, out); }
});

test('claude-code: keeps bundled files that skills reference', () => {
  const src = tempDir(); const out = tempDir();
  try {
    makePlugin(src, { skills: [{ id: 'one' }] });
    writeFile(src, 'scripts/helper.sh', '#!/bin/sh\necho hi\n');
    writeFile(src, 'assets/logo.png', 'not-really-a-png');
    claudeCode.convert(parsePlugin(src), out);
    assert.ok(existsSync(join(out, 'scripts', 'helper.sh')));
    assert.ok(existsSync(join(out, 'assets', 'logo.png')));
  } finally { cleanup(src, out); }
});

test('claude-code: does not copy the source manifest directory', () => {
  const src = tempDir(); const out = tempDir();
  try {
    makePlugin(src);
    claudeCode.convert(parsePlugin(src), out);
    assert.equal(existsSync(join(out, '.codex-plugin')), false);
  } finally { cleanup(src, out); }
});

test('cursor: writes .mdc rules and an mcp.json', () => {
  const src = tempDir(); const out = tempDir();
  try {
    makePlugin(src, {
      name: 'demo',
      skills: [{ id: 'one', description: 'Use when demoing.' }],
      mcpServers: { api: { type: 'http', url: 'https://example.com/mcp' } },
    });
    cursor.convert(parsePlugin(src), out);
    const rule = readFileSync(join(out, '.cursor', 'rules', 'demo-skill-one.mdc'), 'utf8');
    assert.match(rule, /^---\ndescription: "Use when demoing\."\nalwaysApply: false\n---/);
    assert.ok(existsSync(join(out, '.cursor', 'mcp.json')));
  } finally { cleanup(src, out); }
});

test('cursor: reports hooks as dropped', () => {
  const src = tempDir(); const out = tempDir();
  try {
    makePlugin(src, {
      hooks: { PostToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: './s.sh' }] }] },
    });
    const { loss } = cursor.convert(parsePlugin(src), out);
    assert.ok(loss.some((l) => l.surface === 'hooks' && l.lossy));
  } finally { cleanup(src, out); }
});

test('opencode: maps stdio to local and http to remote', () => {
  const src = tempDir(); const out = tempDir();
  try {
    makePlugin(src, {
      mcpServers: {
        local: { command: 'node', args: ['server.js'] },
        remote: { type: 'http', url: 'https://example.com/mcp' },
      },
    });
    opencode.convert(parsePlugin(src), out);
    const cfg = readJson(join(out, 'opencode.json'));
    assert.deepEqual(cfg.mcp.servers.local.command, ['node', 'server.js']);
    assert.equal(cfg.mcp.servers.local.type, 'local');
    assert.equal(cfg.mcp.servers.remote.type, 'remote');
    assert.equal(cfg.mcp.servers.remote.url, 'https://example.com/mcp');
  } finally { cleanup(src, out); }
});

test('opencode: places skills where opencode scans for them', () => {
  const src = tempDir(); const out = tempDir();
  try {
    makePlugin(src, { skills: [{ id: 'one' }] });
    opencode.convert(parsePlugin(src), out);
    assert.ok(existsSync(join(out, '.opencode', 'skills', 'one', 'SKILL.md')));
  } finally { cleanup(src, out); }
});

test('openai-compatible: builds a system prompt listing every skill', () => {
  const src = tempDir(); const out = tempDir();
  try {
    makePlugin(src, {
      skills: [{ id: 'alpha', description: 'Use for alpha.' }, { id: 'beta', description: 'Use for beta.' }],
    });
    openaiCompatible.convert(parsePlugin(src), out);
    const sys = readFileSync(join(out, 'system.md'), 'utf8');
    assert.match(sys, /alpha/);
    assert.match(sys, /Use for beta\./);
    const index = readJson(join(out, 'portaplug.json'));
    assert.equal(index.skills.length, 2);
  } finally { cleanup(src, out); }
});

test('every target converts a plugin that has every surface', () => {
  const src = tempDir();
  const outs = [];
  try {
    makePlugin(src, {
      name: 'full',
      skills: [{ id: 'one' }],
      nestedSkills: [{ parent: 'g', id: 'deep' }],
      commands: [{ id: 'go' }, { id: 'bare', frontmatter: false }],
      agents: [{ id: 'bot' }, { id: 'bare-bot', frontmatter: false }],
      mcpServers: { local: { command: 'node', args: ['./s.js'], cwd: '.' } },
      hooks: { PostToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: './h.sh' }] }] },
      apps: { full: { id: 'connector_x' } },
    });
    const plugin = parsePlugin(src);
    for (const name of TARGET_NAMES) {
      const out = tempDir();
      outs.push(out);
      const res = TARGETS[name].convert(plugin, out);
      assert.ok(res.verdict, `${name} returned no verdict`);
      assert.ok(Array.isArray(res.loss), `${name} returned no loss report`);
    }
  } finally { cleanup(src, ...outs); }
});
