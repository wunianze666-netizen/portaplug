/**
 * Claude Code target.
 *
 * Emits the native Claude Code plugin layout:
 *   .claude-plugin/plugin.json   manifest
 *   skills/<name>/SKILL.md       copied verbatim
 *   commands/*.md                copied verbatim
 *   agents/*.md                  frontmatter added when missing
 *   .mcp.json                    stdio paths rebased onto ${CLAUDE_PLUGIN_ROOT}
 *   hooks/hooks.json             hook commands rebased
 *   <everything else>            copied verbatim
 *
 * Spec source: https://code.claude.com/docs/en/plugins/manifest-reference.md
 * (read 2026-12-18). Layout and the `provides` inventory were confirmed by
 * running `claude plugin validate --json` against converted output.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rebaseHookCommand, rebaseServerPaths } from '../util/paths.js';
import { copyPluginTree, writeJson } from '../util/fsx.js';
import { reportEntry, surfaceVerdict } from '../util/report.js';

export const LABEL = 'Claude Code';
export const RUNNABLE = true;
export const ROOT_VAR = '${CLAUDE_PLUGIN_ROOT}';

export const SUPPORT = {
  skills: {
    level: 'native',
    evidence: 'measured',
    note: 'skills/<name>/SKILL.md is the same layout on both sides; files are copied byte-for-byte.',
  },
  commands: {
    level: 'native',
    evidence: 'measured',
    note: 'commands/*.md loads as a slash command. A file without frontmatter loads but validates with a warning.',
  },
  agents: {
    level: 'mapped',
    evidence: 'measured',
    note: 'agents/*.md is the same shape, but Claude Code expects name/description frontmatter; portaplug adds it when the source file has none.',
  },
  mcpServers: {
    level: 'mapped',
    evidence: 'measured',
    note: 'stdio and http servers both load. Plugin-relative paths are rebased onto ${CLAUDE_PLUGIN_ROOT}; Codex-only keys (oauth_resource, env_vars, tool_timeout_sec) are preserved but not interpreted by Claude Code.',
  },
  hooks: {
    level: 'mapped',
    evidence: 'measured',
    note: 'hooks.json uses the same event/matcher shape. Plugin-relative hook commands are rebased onto ${CLAUDE_PLUGIN_ROOT}.',
  },
  apps: {
    level: 'unsupported',
    evidence: 'measured',
    note: '.app.json binds to an OpenAI-hosted app or connector by id (asdk_app_*, connector_*). Claude Code has no equivalent registry, so the binding is dropped. Skills that call those tools will find them missing.',
  },
};

/**
 * Claude Code scans `skills/` one level deep: `skills/<name>/SKILL.md`.
 * Codex plugins may nest deeper (`skills/build-report/report-to-pdf/SKILL.md`),
 * and those skills are invisible to the default scan. The manifest's `skills`
 * key *adds* to the default scan, so naming each deep skill directory
 * explicitly recovers them. Verified against `claude plugin validate --json`:
 * data-analytics goes from 15 to 18 skills, zoom from 27 to 53.
 */
export function extraSkillDirs(plugin) {
  const extra = [];
  for (const s of plugin.skills) {
    const parts = s.relPath.split(/[\\/]/);
    if (parts.length === 1) {
      // SKILL.md at the plugin root: the single-skill form.
      if (!extra.includes('.')) extra.push('.');
      continue;
    }
    // Covered by the default scan: skills/<name>/SKILL.md
    if (parts.length === 3 && parts[0] === 'skills') continue;
    const dir = `./${parts.slice(0, -1).join('/')}/`;
    if (!extra.includes(dir)) extra.push(dir);
  }
  return extra;
}

/** Build the Claude Code plugin.json from a parsed OpenAI plugin. */
export function buildManifest(plugin, { loss = [] } = {}) {
  const manifest = {
    $schema: 'https://anthropic.com/claude-code/plugin.schema.json',
    name: plugin.name,
  };
  if (plugin.version) manifest.version = plugin.version;
  if (plugin.description) manifest.description = plugin.description;
  if (plugin.author && typeof plugin.author === 'object' && plugin.author.name) {
    manifest.author = {
      name: plugin.author.name,
      ...(plugin.author.email ? { email: plugin.author.email } : {}),
      ...(plugin.author.url ? { url: plugin.author.url } : {}),
    };
  }
  if (plugin.homepage) manifest.homepage = plugin.homepage;
  if (plugin.repository) manifest.repository = plugin.repository;
  if (plugin.license) manifest.license = plugin.license;
  if (plugin.keywords.length) manifest.keywords = plugin.keywords;

  const extra = extraSkillDirs(plugin);
  if (extra.length) {
    manifest.skills = extra;
    loss.push(reportEntry('skills', `declared ${extra.length} nested skill director${extra.length === 1 ? 'y' : 'ies'} explicitly; Claude Code's default scan only reaches skills/<name>/SKILL.md`));
  }

  // Keep the provenance of the original plugin so a converted tree stays
  // traceable back to what it came from.
  manifest.metadata = {
    portaplug: {
      source: 'openai-plugin',
      originalName: plugin.name,
      originalFormat: 'codex-plugin',
    },
  };
  return manifest;
}

const esc = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ')}"`;

function titleize(id) {
  return id
    .replace(/^_+/, '')
    .split(/[-_]/)
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');
}

/** Derive frontmatter for an agent file that has none. */
function agentFrontmatter(plugin, agent) {
  const description = agent.description || `Agent from the ${plugin.name} plugin.`;
  return `---\nname: ${esc(titleize(agent.id))}\ndescription: ${esc(description)}\n---\n\n`;
}

/**
 * Derive frontmatter for a command file that has none. Claude Code loads such a
 * file but `claude plugin validate --strict` fails on it, so portaplug supplies
 * a description taken from the command's first heading or paragraph.
 */
function commandFrontmatter(plugin, command) {
  let description = command.description;
  if (!description) {
    try {
      const text = readFileSync(command.path, 'utf8');
      const heading = /^#+\s+(.+)$/m.exec(text);
      const para = text.split(/\n\s*\n/).map((p) => p.trim()).find((p) => p && !p.startsWith('#'));
      const firstLine = para ? para.split('\n')[0].replace(/^[-*>]\s*/, '') : null;
      description = firstLine && firstLine.length > 8
        ? firstLine.slice(0, 200)
        : (heading ? `${heading[1]} (${plugin.name})` : null);
    } catch { /* fall through to the generic description */ }
  }
  return `---\ndescription: ${esc(description || `${titleize(command.id)} command from the ${plugin.name} plugin.`)}\n---\n\n`;
}

/** Build the .mcp.json contents, rebasing plugin-relative paths. */
export function buildMcpConfig(plugin, loss) {
  const servers = {};
  for (const s of plugin.mcp.servers) {
    const { config, rewrites } = rebaseServerPaths(s, ROOT_VAR);
    for (const r of rewrites) {
      loss.push(reportEntry('mcpServers', `rewrote ${s.name}.${r.field}: ${r.from} -> ${r.to}`));
    }
    if (s.transport === 'stdio' && !s.command) {
      loss.push(reportEntry('mcpServers', `server "${s.name}" declares stdio but has no command; it will not start`, { lossy: true }));
    }
    servers[s.name] = config;
  }
  return { mcpServers: servers };
}

/** Build hooks/hooks.json contents, rebasing plugin-relative commands. */
export function buildHooksConfig(plugin, loss) {
  const hooks = {};
  for (const { event, entries } of plugin.hooks.events) {
    hooks[event] = entries.map((entry) => ({
      ...(entry.matcher ? { matcher: entry.matcher } : {}),
      hooks: entry.handlers.map((h) => {
        if (typeof h?.command !== 'string') return h;
        const { command, changed } = rebaseHookCommand(h.command, ROOT_VAR);
        if (changed) {
          loss.push(reportEntry('hooks', `rewrote ${event} command: ${h.command} -> ${command}`));
        }
        return { ...h, command };
      }),
    }));
  }
  return { hooks };
}

/**
 * Convert a parsed plugin into a Claude Code plugin directory.
 * Returns { outDir, loss, manifest }.
 */
export function convert(plugin, outDir, { clean = true } = {}) {
  const loss = [];
  if (clean && existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  copyPluginTree(plugin.root, outDir, {
    skip: (rel) => rel === '.codex-plugin' || rel === 'hooks.json' || rel === '.mcp.json',
  });

  // Manifest
  mkdirSync(join(outDir, '.claude-plugin'), { recursive: true });
  const manifest = buildManifest(plugin, { loss });
  writeJson(join(outDir, '.claude-plugin', 'plugin.json'), manifest);

  // Skills: already in place, verbatim. Record the count for the report.
  for (const s of plugin.skills) {
    if (!s.hasFrontmatter) {
      loss.push(reportEntry('skills', `${s.relPath} has no frontmatter; Claude Code may not advertise it`, { lossy: true }));
    }
  }

  // Agents: add frontmatter where the source file has none.
  for (const agent of plugin.agents) {
    const dest = join(outDir, agent.relPath);
    if (!agent.hasFrontmatter) {
      const body = readFileSync(agent.path, 'utf8');
      writeFileSync(dest, agentFrontmatter(plugin, agent) + body);
      loss.push(reportEntry('agents', `${agent.relPath}: added name/description frontmatter (source had none)`));
    }
  }
  for (const cmd of plugin.commands) {
    if (!cmd.hasFrontmatter) {
      const body = readFileSync(cmd.path, 'utf8');
      writeFileSync(join(outDir, cmd.relPath), commandFrontmatter(plugin, cmd) + body);
      loss.push(reportEntry('commands', `${cmd.relPath}: added a description (source had no frontmatter)`));
    }
  }

  // MCP
  if (plugin.mcp.servers.length) {
    writeJson(join(outDir, '.mcp.json'), buildMcpConfig(plugin, loss));
  }

  // Hooks
  if (plugin.hooks.count) {
    mkdirSync(join(outDir, 'hooks'), { recursive: true });
    writeJson(join(outDir, 'hooks', 'hooks.json'), buildHooksConfig(plugin, loss));
  }

  // Apps: nothing to map onto.
  for (const app of plugin.apps.apps) {
    loss.push(reportEntry('apps', `dropped "${app.name}" (${app.id ?? 'no id'}): OpenAI connector binding has no Claude Code equivalent`, { lossy: true }));
  }
  if (plugin.unknownKeys.length) {
    loss.push(reportEntry('manifest', `manifest keys with no Claude Code equivalent were dropped: ${plugin.unknownKeys.join(', ')}`, { lossy: true }));
  }

  return { outDir, manifest, loss, verdict: surfaceVerdict(plugin, SUPPORT) };
}

/** The command line that runs a converted plugin on Claude Code. */
export function runCommand(outDir, { prompt } = {}) {
  const args = ['claude', '--plugin-dir', outDir];
  if (prompt) args.push('-p', prompt);
  return args;
}

export const VALIDATE = (outDir) => ['claude', 'plugin', 'validate', outDir, '--json'];
