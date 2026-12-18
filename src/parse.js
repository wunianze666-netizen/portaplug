/**
 * Parser for the OpenAI/Codex plugin format.
 *
 * Format reference (observed from github.com/openai/plugins, 2026-12-18):
 *   .codex-plugin/plugin.json   required manifest
 *   skills/<name>/SKILL.md      instruction surface (frontmatter + markdown)
 *   .mcp.json                   { "mcpServers": { ... } }
 *   .app.json                   { "apps": { "<name>": { "id": "connector_..." } } }
 *   commands/*.md               slash commands
 *   agents/*.md                 subagent definitions
 *   hooks.json                  { "hooks": { "<Event>": [ { matcher, hooks[] } ] } }
 *   assets/                     icons and images
 *
 * The manifest's `skills`, `apps`, `mcpServers` and `hooks` keys are pointers:
 * a relative path string (e.g. "./skills/"), or inline config for `hooks`.
 */

import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { readFrontmatter } from './util/frontmatter.js';

export class PluginParseError extends Error {
  constructor(message, { code = 'PARSE_ERROR', hint } = {}) {
    super(message);
    this.name = 'PluginParseError';
    this.code = code;
    this.hint = hint;
  }
}

const MANIFEST_PATH = join('.codex-plugin', 'plugin.json');

/** True when `dir` looks like an OpenAI/Codex plugin root. */
export function isPluginDir(dir) {
  return existsSync(join(dir, MANIFEST_PATH));
}

/**
 * Resolve a manifest-declared relative path, refusing anything that escapes
 * the plugin root. Plugin directories are untrusted input.
 */
function resolveInside(root, p) {
  const target = resolve(root, p);
  const rel = relative(root, target);
  if (rel === '') return target;
  if (rel.startsWith('..') || rel.split(sep)[0] === '..') {
    throw new PluginParseError(`path "${p}" escapes the plugin directory`, {
      code: 'PATH_ESCAPE',
      hint: 'Plugin paths must stay inside the plugin root. This plugin may be malformed.',
    });
  }
  return target;
}

function readJson(file, label) {
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (err) {
    throw new PluginParseError(`cannot read ${label} (${file}): ${err.message}`, { code: 'UNREADABLE' });
  }
  try {
    return JSON.parse(raw.replace(/^﻿/, ''));
  } catch (err) {
    throw new PluginParseError(`${label} is not valid JSON: ${err.message}`, {
      code: 'BAD_JSON',
      hint: `Check ${file} for a trailing comma or unquoted key.`,
    });
  }
}

function listFiles(dir, ext) {
  if (!existsSync(dir)) return [];
  const out = [];
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const full = join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.toLowerCase().endsWith(ext)) out.push(full);
    }
  };
  walk(dir);
  return out.sort();
}

/** Collect `skills/<name>/SKILL.md` plus the flat `SKILL.md` single-skill form. */
function readSkills(root, skillsPointer, warnings) {
  const dirs = [];
  const pointer = typeof skillsPointer === 'string' ? skillsPointer : './skills/';
  try {
    dirs.push(resolveInside(root, pointer));
  } catch (err) {
    warnings.push(`skills: ${err.message}`);
  }
  // A plugin may keep skills in the default location even when the manifest
  // points elsewhere; include the default too, de-duplicated below.
  const def = join(root, 'skills');
  if (!dirs.includes(def)) dirs.push(def);

  const skills = [];
  const seen = new Set();
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    let st;
    try { st = statSync(dir); } catch { continue; }
    if (!st.isDirectory()) continue;

    for (const file of listFiles(dir, '.md')) {
      if (!file.toLowerCase().endsWith(`${sep}skill.md`) && !file.toLowerCase().endsWith('skill.md')) continue;
      const base = file.split(sep).pop();
      if (base.toLowerCase() !== 'skill.md') continue;
      if (seen.has(file)) continue;
      seen.add(file);

      let fm = { present: false, keys: [], values: {} };
      try {
        fm = readFrontmatter(readFileSync(file, 'utf8'));
      } catch (err) {
        warnings.push(`skill ${relative(root, file)}: unreadable (${err.message})`);
      }
      // Skill id comes from the containing directory name, matching how both
      // Codex and Claude Code derive it from the path.
      const parts = relative(root, file).split(sep);
      const dirName = parts.length >= 2 ? parts[parts.length - 2] : null;
      const id = fm.values.name || dirName || 'skill';
      skills.push({
        id,
        name: fm.values.name ?? null,
        description: fm.values.description ?? null,
        path: file,
        relPath: relative(root, file),
        dir: file.slice(0, file.length - base.length - 1),
        frontmatterKeys: fm.keys,
        hasFrontmatter: fm.present,
      });
    }
  }
  return skills;
}

function readMarkdownSurface(root, dirName) {
  const dir = join(root, dirName);
  const out = [];
  for (const file of listFiles(dir, '.md')) {
    let fm = { present: false, keys: [], values: {} };
    try {
      fm = readFrontmatter(readFileSync(file, 'utf8'));
    } catch { /* reported by caller as a missing surface */ }
    const rel = relative(dir, file);
    out.push({
      id: rel.replace(/\.md$/i, '').split(sep).join('-'),
      name: fm.values.name ?? null,
      description: fm.values.description ?? null,
      path: file,
      relPath: relative(root, file),
      hasFrontmatter: fm.present,
    });
  }
  return out;
}

function readMcp(root, pointer, warnings) {
  let file = null;
  if (typeof pointer === 'string') {
    try { file = resolveInside(root, pointer); } catch (err) { warnings.push(`mcpServers: ${err.message}`); }
  }
  if (!file || !existsSync(file)) {
    const def = join(root, '.mcp.json');
    file = existsSync(def) ? def : null;
  }
  if (!file) return { file: null, servers: [] };

  const data = readJson(file, 'MCP config');
  const map = data && typeof data === 'object' ? (data.mcpServers ?? data) : {};
  const servers = [];
  for (const [name, cfg] of Object.entries(map || {})) {
    if (!cfg || typeof cfg !== 'object') continue;
    // Transport is explicit in `type`, else inferred: `command` => stdio.
    const declared = typeof cfg.type === 'string' ? cfg.type.toLowerCase() : null;
    const transport = declared || (cfg.command ? 'stdio' : cfg.url ? 'http' : 'unknown');
    servers.push({
      name,
      transport,
      command: cfg.command ?? null,
      args: Array.isArray(cfg.args) ? cfg.args : [],
      env: cfg.env && typeof cfg.env === 'object' ? cfg.env : {},
      cwd: cfg.cwd ?? null,
      url: cfg.url ?? null,
      headers: cfg.headers && typeof cfg.headers === 'object' ? cfg.headers : {},
      oauthResource: cfg.oauth_resource ?? cfg.oauthResource ?? null,
      raw: cfg,
    });
  }
  return { file, servers };
}

function readHooks(root, pointer, warnings) {
  let data = null;
  let file = null;

  if (pointer && typeof pointer === 'object' && !Array.isArray(pointer)) {
    // Inline hook config in the manifest. `{}` means "declared but empty".
    data = Object.keys(pointer).length ? { hooks: pointer.hooks ?? pointer } : null;
  } else if (typeof pointer === 'string') {
    try {
      const p = resolveInside(root, pointer);
      if (existsSync(p)) { file = p; data = readJson(p, 'hooks config'); }
    } catch (err) {
      warnings.push(`hooks: ${err.message}`);
    }
  }
  if (!data) {
    const def = join(root, 'hooks.json');
    if (existsSync(def)) { file = def; data = readJson(def, 'hooks config'); }
  }
  if (!data) return { file: null, events: [], count: 0 };

  const map = data.hooks ?? data;
  const events = [];
  let count = 0;
  for (const [event, matchers] of Object.entries(map || {})) {
    if (!Array.isArray(matchers)) continue;
    const entries = [];
    for (const m of matchers) {
      const handlers = Array.isArray(m?.hooks) ? m.hooks : [];
      count += handlers.length;
      entries.push({ matcher: m?.matcher ?? null, handlers });
    }
    events.push({ event, entries });
  }
  return { file, events, count };
}

function readApps(root, pointer, warnings) {
  let file = null;
  if (typeof pointer === 'string') {
    try { file = resolveInside(root, pointer); } catch (err) { warnings.push(`apps: ${err.message}`); }
  }
  if (!file || !existsSync(file)) {
    const def = join(root, '.app.json');
    file = existsSync(def) ? def : null;
  }
  if (!file) return { file: null, apps: [] };
  const data = readJson(file, 'app config');
  const map = data?.apps && typeof data.apps === 'object' ? data.apps : {};
  return {
    file,
    apps: Object.entries(map).map(([name, cfg]) => ({ name, id: cfg?.id ?? null })),
  };
}

/**
 * Parse a plugin directory. Throws PluginParseError when the manifest is
 * missing or unusable; collects non-fatal problems in `warnings`.
 */
export function parsePlugin(root) {
  const abs = resolve(root);
  if (!existsSync(abs)) {
    throw new PluginParseError(`no such directory: ${abs}`, {
      code: 'NOT_FOUND',
      hint: 'Pass the path to an unpacked plugin directory or a .zip file.',
    });
  }
  const manifestFile = join(abs, MANIFEST_PATH);
  if (!existsSync(manifestFile)) {
    throw new PluginParseError(`not an OpenAI plugin: ${MANIFEST_PATH} not found in ${abs}`, {
      code: 'NO_MANIFEST',
      hint: 'A plugin directory contains .codex-plugin/plugin.json. If you passed a repository, point at one plugin inside it (e.g. plugins/notion).',
    });
  }

  const warnings = [];
  const manifest = readJson(manifestFile, 'plugin manifest');
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new PluginParseError('plugin manifest must be a JSON object', { code: 'BAD_MANIFEST' });
  }
  if (typeof manifest.name !== 'string' || !manifest.name.trim()) {
    throw new PluginParseError('plugin manifest has no "name"', {
      code: 'NO_NAME',
      hint: 'Add a "name" field to .codex-plugin/plugin.json.',
    });
  }

  const skills = readSkills(abs, manifest.skills, warnings);
  const mcp = readMcp(abs, manifest.mcpServers, warnings);
  const hooks = readHooks(abs, manifest.hooks, warnings);
  const apps = readApps(abs, manifest.apps, warnings);
  const commands = readMarkdownSurface(abs, 'commands');
  const agents = readMarkdownSurface(abs, 'agents');

  const knownKeys = new Set([
    'name', 'version', 'description', 'author', 'homepage', 'repository', 'license',
    'keywords', 'skills', 'apps', 'mcpServers', 'hooks', 'commands', 'agents', 'interface',
    '$schema',
  ]);
  const unknownKeys = Object.keys(manifest).filter((k) => !knownKeys.has(k));

  return {
    root: abs,
    manifestFile,
    manifest,
    name: manifest.name.trim(),
    version: typeof manifest.version === 'string' ? manifest.version : null,
    description: typeof manifest.description === 'string' ? manifest.description : null,
    author: manifest.author ?? null,
    homepage: typeof manifest.homepage === 'string' ? manifest.homepage : null,
    repository: typeof manifest.repository === 'string' ? manifest.repository : null,
    license: typeof manifest.license === 'string' ? manifest.license : null,
    keywords: Array.isArray(manifest.keywords) ? manifest.keywords.filter((k) => typeof k === 'string') : [],
    interface: manifest.interface && typeof manifest.interface === 'object' ? manifest.interface : null,
    skills,
    commands,
    agents,
    mcp,
    hooks,
    apps,
    assetsDir: existsSync(join(abs, 'assets')) ? join(abs, 'assets') : null,
    unknownKeys,
    warnings,
  };
}

/** Count of each surface, for reports and the benchmark. */
export function surfaceCounts(plugin) {
  return {
    skills: plugin.skills.length,
    commands: plugin.commands.length,
    agents: plugin.agents.length,
    mcpServers: plugin.mcp.servers.length,
    hooks: plugin.hooks.count,
    apps: plugin.apps.apps.length,
  };
}

/** Find every plugin under a directory (a single plugin, or a repo of them). */
export function discoverPlugins(dir) {
  const abs = resolve(dir);
  if (isPluginDir(abs)) return [abs];
  const found = [];
  const walk = (d, depth) => {
    if (depth > 3) return;
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory() || e.name === 'node_modules' || e.name === '.git') continue;
      const full = join(d, e.name);
      if (isPluginDir(full)) found.push(full);
      else walk(full, depth + 1);
    }
  };
  walk(abs, 0);
  return found.sort();
}
