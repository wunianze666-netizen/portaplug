/**
 * Cursor target.
 *
 * Cursor has no plugin container. Its closest surface is project rules:
 *   .cursor/rules/<name>.mdc   markdown + frontmatter (description, globs, alwaysApply)
 *   .cursor/mcp.json           MCP servers
 *
 * A skill becomes a rule with `alwaysApply: false` and the skill's description,
 * which is the "apply intelligently" mode: Cursor's agent decides relevance
 * from the description, the same way Codex and Claude Code match a skill.
 *
 * Cursor is not installed in this environment, so nothing here is measured.
 * Rule format source: https://docs.grok.com/build/agents-window/rules and
 * Cursor's rules documentation (read 2026-12-18). Note that plain .md files in
 * .cursor/rules are ignored by the Agents Window, so portaplug writes .mdc.
 */

import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { splitFrontmatter } from '../util/frontmatter.js';
import { writeJson, writeText, copyPluginTree } from '../util/fsx.js';
import { reportEntry, surfaceVerdict } from '../util/report.js';

export const LABEL = 'Cursor';
export const RUNNABLE = false;
export const ROOT_VAR = null;

export const SUPPORT = {
  skills: {
    level: 'lossy',
    evidence: 'reported',
    note: 'Each skill becomes a .cursor/rules/<name>.mdc rule. The instructions transfer, but a rule is context, not an invocable unit: Cursor has no skill namespace and bundled scripts are not run for you.',
  },
  commands: {
    level: 'lossy',
    evidence: 'reported',
    note: 'Written as rules with alwaysApply: false. Cursor has no slash-command registry, so they are no longer invoked by name.',
  },
  agents: {
    level: 'lossy',
    evidence: 'reported',
    note: 'Written as rules. Cursor has no per-plugin subagent registry, so an agent becomes advisory context rather than a dispatchable agent.',
  },
  mcpServers: {
    level: 'mapped',
    evidence: 'reported',
    note: 'Written to .cursor/mcp.json, which uses the same mcpServers shape.',
  },
  hooks: {
    level: 'unsupported',
    evidence: 'reported',
    note: 'Cursor project rules have no tool-event hook equivalent, so hooks.json is dropped.',
  },
  apps: {
    level: 'unsupported',
    evidence: 'reported',
    note: 'No connector registry outside OpenAI products.',
  },
};

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'rule';
}

function mdcFor({ name, description, body, source }) {
  const esc = (v) => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ')}"`;
  const lines = ['---'];
  if (description) lines.push(`description: ${esc(description)}`);
  lines.push('alwaysApply: false');
  lines.push('---', '');
  lines.push(`<!-- converted by portaplug from ${source} -->`, '');
  return `${lines.join('\n')}${body}`;
}

export function convert(plugin, outDir, { clean = true } = {}) {
  const loss = [];
  if (clean && existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });
  const rulesDir = join(outDir, '.cursor', 'rules');
  mkdirSync(rulesDir, { recursive: true });

  const emit = (surface, items, prefix) => {
    for (const item of items) {
      let text = '';
      try { text = readFileSync(item.path, 'utf8'); } catch { continue; }
      const { body } = splitFrontmatter(text);
      const name = `${slug(plugin.name)}-${prefix}-${slug(item.id)}`;
      writeText(join(rulesDir, `${name}.mdc`), mdcFor({
        name,
        description: item.description || `${item.id} from the ${plugin.name} plugin`,
        body,
        source: item.relPath,
      }));
    }
    if (items.length) {
      loss.push(reportEntry(surface, `${items.length} ${surface} written as .cursor/rules/*.mdc (context only, not invocable by name)`, { lossy: surface !== 'skills' }));
    }
  };

  emit('skills', plugin.skills, 'skill');
  emit('commands', plugin.commands, 'command');
  emit('agents', plugin.agents, 'agent');

  // Bundled files that skills reference by relative path.
  if (plugin.skills.length) {
    copyPluginTree(plugin.root, join(outDir, '.cursor', 'portaplug', plugin.name), {
      skip: (rel) => rel === '.codex-plugin',
    });
    loss.push(reportEntry('skills', `bundled files copied to .cursor/portaplug/${plugin.name}/ (rules reference them by relative path, which Cursor does not resolve for you)`, { lossy: true }));
  }

  if (plugin.mcp.servers.length) {
    const servers = {};
    for (const s of plugin.mcp.servers) servers[s.name] = s.raw;
    writeJson(join(outDir, '.cursor', 'mcp.json'), { mcpServers: servers });
  }
  if (plugin.hooks.count) {
    loss.push(reportEntry('hooks', `dropped ${plugin.hooks.count} hook handler(s): Cursor rules have no tool-event hooks`, { lossy: true }));
  }
  for (const app of plugin.apps.apps) {
    loss.push(reportEntry('apps', `dropped "${app.name}": no connector registry outside OpenAI products`, { lossy: true }));
  }

  return { outDir, manifest: null, loss, verdict: surfaceVerdict(plugin, SUPPORT) };
}

export function runCommand(outDir) {
  return ['cursor', outDir];
}
