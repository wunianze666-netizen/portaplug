/** Builds throwaway plugin directories for the tests. */

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export function tempDir(prefix = 'portaplug-test-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function writeFile(dir, rel, content) {
  const file = join(dir, rel);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, content);
  return file;
}

/**
 * Create a plugin in the OpenAI/Codex format.
 * Shapes mirror what github.com/openai/plugins actually ships.
 */
export function makePlugin(dir, {
  name = 'demo',
  version = '1.0.0',
  description = 'A demo plugin',
  manifest: manifestOverride = {},
  skills = [{ id: 'demo-skill', description: 'Use when demoing.' }],
  nestedSkills = [],
  commands = [],
  agents = [],
  mcpServers = null,
  hooks = null,
  apps = null,
} = {}) {
  const manifest = {
    name,
    version,
    description,
    author: { name: 'Test Author' },
    license: 'MIT',
    ...(skills.length || nestedSkills.length ? { skills: './skills/' } : {}),
    ...(mcpServers ? { mcpServers: './.mcp.json' } : {}),
    ...(apps ? { apps: './.app.json' } : {}),
    ...manifestOverride,
  };
  writeFile(dir, '.codex-plugin/plugin.json', `${JSON.stringify(manifest, null, 2)}\n`);

  for (const s of skills) {
    writeFile(dir, `skills/${s.id}/SKILL.md`,
      `---\nname: ${s.id}\ndescription: ${s.description ?? 'A skill'}\n---\n\n# ${s.id}\n\nDo the thing.\n`);
  }
  for (const s of nestedSkills) {
    writeFile(dir, `skills/${s.parent}/${s.id}/SKILL.md`,
      `---\nname: ${s.id}\ndescription: ${s.description ?? 'A nested skill'}\n---\n\n# ${s.id}\n`);
  }
  for (const c of commands) {
    const fm = c.frontmatter === false ? '' : `---\ndescription: ${c.description ?? 'A command'}\n---\n\n`;
    writeFile(dir, `commands/${c.id}.md`, `${fm}# /${c.id}\n\n${c.body ?? 'Run it.'}\n`);
  }
  for (const a of agents) {
    const fm = a.frontmatter === false ? '' : `---\nname: ${a.id}\ndescription: ${a.description ?? 'An agent'}\n---\n\n`;
    writeFile(dir, `agents/${a.id}.md`, `${fm}You are ${a.id}.\n`);
  }
  if (mcpServers) {
    writeFile(dir, '.mcp.json', `${JSON.stringify({ mcpServers }, null, 2)}\n`);
  }
  if (hooks) {
    writeFile(dir, 'hooks.json', `${JSON.stringify({ hooks }, null, 2)}\n`);
  }
  if (apps) {
    writeFile(dir, '.app.json', `${JSON.stringify({ apps }, null, 2)}\n`);
  }
  return dir;
}

export function cleanup(...dirs) {
  for (const d of dirs) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}
