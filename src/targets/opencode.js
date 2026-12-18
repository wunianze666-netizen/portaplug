/**
 * OpenCode target.
 *
 * OpenCode's own plugins are JS/TS modules, so a Codex plugin cannot become an
 * OpenCode "plugin". What it can become is the file surfaces OpenCode loads
 * directly:
 *   .opencode/skills/<id>/SKILL.md   Agent Skills layout
 *   .opencode/command/<id>.md        custom commands
 *   .opencode/agent/<id>.md          custom agents
 *   opencode.json  -> mcp.servers    MCP servers (type: local | remote)
 *
 * OpenCode is not installed in this environment, so nothing here is measured.
 * Sources: https://opencode.ai/docs/skills/, https://opencode.ai/docs/mcp-servers/
 * and the config schema at https://opencode.ai/config.json (read 2026-12-18).
 * OpenCode also reads .claude/skills, so a Claude Code conversion is a second
 * route onto this host.
 */

import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { copyPluginTree, writeJson, writeText } from '../util/fsx.js';
import { reportEntry, surfaceVerdict } from '../util/report.js';

export const LABEL = 'OpenCode';
export const RUNNABLE = false;
export const ROOT_VAR = null;

export const SUPPORT = {
  skills: {
    level: 'native',
    evidence: 'reported',
    note: 'OpenCode implements the Agent Skills layout (<id>/SKILL.md) and also scans .claude/skills, so skill files transfer unchanged.',
  },
  commands: {
    level: 'mapped',
    evidence: 'reported',
    note: 'Written to .opencode/command/<id>.md, OpenCode\'s own custom-command location.',
  },
  agents: {
    level: 'mapped',
    evidence: 'reported',
    note: 'Written to .opencode/agent/<id>.md. OpenCode agents take their own frontmatter; portaplug supplies description only.',
  },
  mcpServers: {
    level: 'mapped',
    evidence: 'reported',
    note: 'Rewritten into opencode.json mcp.servers: stdio becomes {type:"local", command:[...]}, http becomes {type:"remote", url}.',
  },
  hooks: {
    level: 'unsupported',
    evidence: 'reported',
    note: 'OpenCode hooks are JS/TS plugin callbacks, not declarative JSON. A hooks.json script cannot be expressed without writing a plugin module, so it is dropped and reported.',
  },
  apps: {
    level: 'unsupported',
    evidence: 'reported',
    note: 'No connector registry outside OpenAI products.',
  },
};

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item';
}

/** Map a Codex MCP server onto OpenCode's mcp.servers shape. */
export function mapServer(s) {
  if (s.transport === 'stdio') {
    const command = [s.command, ...s.args].filter((x) => typeof x === 'string');
    return {
      type: 'local',
      command,
      ...(Object.keys(s.env).length ? { environment: s.env } : {}),
      enabled: true,
    };
  }
  return {
    type: 'remote',
    url: s.url,
    ...(Object.keys(s.headers).length ? { headers: s.headers } : {}),
    enabled: true,
  };
}

export function convert(plugin, outDir, { clean = true } = {}) {
  const loss = [];
  if (clean && existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  // Skills keep their whole directory, so bundled references resolve.
  for (const s of plugin.skills) {
    const id = slug(s.id);
    const destDir = join(outDir, '.opencode', 'skills', id);
    copyPluginTree(s.dir, destDir);
  }
  if (plugin.skills.length) {
    loss.push(reportEntry('skills', `${plugin.skills.length} skill(s) copied to .opencode/skills/<id>/SKILL.md with their bundled files`));
  }

  for (const cmd of plugin.commands) {
    writeText(join(outDir, '.opencode', 'command', `${slug(cmd.id)}.md`), readFileSync(cmd.path, 'utf8'));
  }
  for (const agent of plugin.agents) {
    let text = readFileSync(agent.path, 'utf8');
    if (!agent.hasFrontmatter) {
      const desc = (agent.description || `Agent from the ${plugin.name} plugin.`).replace(/"/g, '\\"');
      text = `---\ndescription: "${desc}"\n---\n\n${text}`;
      loss.push(reportEntry('agents', `${agent.relPath}: added description frontmatter (source had none)`));
    }
    writeText(join(outDir, '.opencode', 'agent', `${slug(agent.id)}.md`), text);
  }

  if (plugin.mcp.servers.length) {
    const servers = {};
    for (const s of plugin.mcp.servers) {
      servers[s.name] = mapServer(s);
      if (s.oauthResource) {
        loss.push(reportEntry('mcpServers', `server "${s.name}" uses OAuth against ${s.oauthResource}; you must authenticate in OpenCode yourself`, { lossy: true }));
      }
    }
    writeJson(join(outDir, 'opencode.json'), {
      $schema: 'https://opencode.ai/config.json',
      mcp: { servers },
    });
  }

  if (plugin.hooks.count) {
    loss.push(reportEntry('hooks', `dropped ${plugin.hooks.count} hook handler(s): OpenCode hooks require a JS/TS plugin module, which portaplug does not generate`, { lossy: true }));
  }
  for (const app of plugin.apps.apps) {
    loss.push(reportEntry('apps', `dropped "${app.name}": no connector registry outside OpenAI products`, { lossy: true }));
  }

  return { outDir, manifest: null, loss, verdict: surfaceVerdict(plugin, SUPPORT) };
}

export function runCommand(outDir) {
  return ['opencode', '--cwd', outDir];
}
