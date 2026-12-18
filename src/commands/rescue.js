/**
 * `portaplug rescue` — turn an exported plugin ZIP into something self-owned.
 *
 * The input is whatever a person could actually get out: the personal plugin
 * ZIP downloaded from the ChatGPT web UI, a migrated plugin directory, or a
 * folder of loose skill files. The output is a plain directory the person owns:
 * readable files, a manifest, a MANIFEST.md inventory of what was found, and
 * native conversions for the hosts they want to run it on.
 *
 * Nothing is fetched from OpenAI and no account is touched. portaplug reads
 * only the files the user already has.
 */

import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { isPluginDir, parsePlugin, PluginParseError, surfaceCounts } from '../parse.js';
import { resolveInput } from '../util/input.js';
import { getTarget, SURFACES } from '../targets/index.js';
import { writeJson, writeText } from '../util/fsx.js';
import { readFrontmatter } from '../util/frontmatter.js';
import { bold, dim, green, plural, SYMBOLS, table, yellow } from '../util/ui.js';

export const usage = `portaplug rescue <zip-or-dir> [options]

Turn an exported plugin ZIP into a self-owned directory of plain files, then
convert it for the hosts you use.

Arguments
  <zip-or-dir>       the plugin .zip you downloaded, or an unpacked directory

Options
  --out <dir>        output directory (default: ./rescued/<name>)
  --target <list>    comma-separated hosts to also convert for
                     (default: claude-code)
  --name <name>      override the plugin name
  --json             machine-readable output

This reads only files you already have. It does not contact OpenAI, needs no
account, and cannot recover anything that was never in the export (a custom
GPT's actions, its selected model, or its share settings were not exported).
`;

/** Find skill-shaped files in an unstructured directory. */
function findLooseSkills(dir) {
  const found = [];
  const walk = (d, depth) => {
    if (depth > 4) return;
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const full = join(d, e.name);
      if (e.isDirectory()) { walk(full, depth + 1); continue; }
      if (!/\.(md|markdown)$/i.test(e.name)) continue;
      let text = '';
      try { text = readFileSync(full, 'utf8'); } catch { continue; }
      const fm = readFrontmatter(text);
      const isSkill = /^skill\.md$/i.test(e.name)
        || (fm.present && fm.values.description && fm.values.name);
      if (isSkill) {
        found.push({
          path: full,
          id: /^skill\.md$/i.test(e.name) ? basename(d) : e.name.replace(/\.(md|markdown)$/i, ''),
          name: fm.values.name ?? null,
          description: fm.values.description ?? null,
        });
      }
    }
  };
  walk(resolve(dir), 0);
  return found;
}

/** Assemble a Codex-format plugin from loose files so the converters can read it. */
function reconstruct(dir, name, staged, log) {
  const skills = findLooseSkills(dir);
  if (!skills.length) {
    throw new PluginParseError('no plugin manifest and no skill files found in this export', {
      code: 'NOTHING_TO_RESCUE',
      hint: 'portaplug looks for .codex-plugin/plugin.json, or markdown files with name/description frontmatter. Check that the ZIP extracted to the directory you passed.',
    });
  }
  mkdirSync(join(staged, '.codex-plugin'), { recursive: true });
  for (const s of skills) {
    const destDir = join(staged, 'skills', s.id);
    mkdirSync(destDir, { recursive: true });
    writeText(join(destDir, 'SKILL.md'), readFileSync(s.path, 'utf8'));
  }
  writeJson(join(staged, '.codex-plugin', 'plugin.json'), {
    name,
    version: '0.1.0',
    description: `Rescued by portaplug from ${basename(dir)}`,
    // The export carries no author, and an empty one fails strict validation
    // on some hosts, so say plainly where this came from.
    author: { name: 'Unknown (rescued from an exported plugin)' },
    skills: './skills/',
  });
  return { staged, reconstructedFrom: skills.length };
}

function inventory(plugin) {
  const lines = [];
  lines.push(`# ${plugin.name}`, '');
  if (plugin.description) lines.push(plugin.description, '');
  lines.push(
    'Rescued by [portaplug](https://github.com/wunianze666-netizen/portaplug).',
    'Every capability below is a plain file in this directory. Read them, edit them, commit them.',
    '',
    '## What was found',
    '',
  );
  const counts = surfaceCounts(plugin);
  lines.push('| surface | count |', '| --- | --- |');
  for (const s of SURFACES) if (counts[s]) lines.push(`| ${s} | ${counts[s]} |`);
  lines.push('');

  if (plugin.skills.length) {
    lines.push('## Skills', '');
    for (const s of plugin.skills) {
      lines.push(`### ${s.id}`);
      lines.push(`\`${s.relPath}\``, '');
      if (s.description) lines.push((s.description || '').replace(/\s+/g, ' ').trim(), '');
    }
  }
  if (plugin.mcp.servers.length) {
    lines.push('## Tool servers', '');
    for (const s of plugin.mcp.servers) {
      lines.push(`- **${s.name}** (${s.transport})${s.oauthResource ? ' — requires you to sign in; portaplug does not supply credentials' : ''}`);
    }
    lines.push('');
  }
  if (plugin.apps.apps.length) {
    lines.push('## Not recoverable', '');
    for (const a of plugin.apps.apps) {
      lines.push(`- Connector binding \`${a.name}\` (${a.id ?? 'no id'}) only resolves inside OpenAI products.`);
    }
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

export async function run(args, { log }) {
  const input = args._[0];
  if (!input) {
    throw new PluginParseError('no export given', {
      code: 'NO_INPUT',
      hint: 'Pass the plugin .zip you downloaded, or the directory you extracted it to.',
    });
  }
  const resolved = resolveInput(input, { log: (m) => log(dim(m)) });

  let sourceDir = resolved.dir;
  let reconstructedFrom = 0;
  const name = args.name || (isPluginDir(sourceDir)
    ? null
    : basename(sourceDir).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'rescued-plugin');

  const outDir = args.out ? resolve(args.out) : resolve('rescued', name || 'rescued-plugin');

  if (!isPluginDir(sourceDir)) {
    log(dim('  no plugin manifest found; reconstructing from loose files...'));
    // Stage under the output directory, never inside the user's own export.
    const r = reconstruct(sourceDir, name, join(outDir, '.staged'), log);
    sourceDir = r.staged;
    reconstructedFrom = r.reconstructedFrom;
  }

  const plugin = parsePlugin(sourceDir);
  if (args.name) plugin.name = args.name;
  const counts = surfaceCounts(plugin);

  const portableDir = join(outDir, 'plugin');

  // 1. The self-owned copy, in the open format.
  const codex = getTarget('codex');
  codex.convert(plugin, portableDir);
  writeText(join(outDir, 'MANIFEST.md'), inventory(plugin));

  // 2. Native conversions for the hosts the user names.
  const targets = (args.target || 'claude-code').split(',').map((t) => t.trim()).filter(Boolean);
  for (const t of targets) getTarget(t);
  const conversions = [];
  for (const t of targets) {
    const target = getTarget(t);
    const dir = join(outDir, 'for-' + t);
    conversions.push({ target: t, label: target.LABEL, ...target.convert(plugin, dir) });
  }

  if (args.json) {
    log(JSON.stringify({
      name: plugin.name, out: outDir, counts, reconstructedFrom,
      portable: portableDir,
      conversions: conversions.map((c) => ({ target: c.target, out: c.outDir, verdict: c.verdict, loss: c.loss })),
    }, null, 2));
    return 0;
  }

  log('');
  log(`${green('Rescued')} ${bold(plugin.name)}`);
  if (reconstructedFrom) {
    log(dim(`  rebuilt a plugin from ${plural(reconstructedFrom, 'loose skill file')} (the export had no manifest)`));
  }
  log('');
  const rows = SURFACES.filter((s) => counts[s] > 0).map((s) => [s, String(counts[s])]);
  log(rows.length ? table(['recovered', 'count'], rows, { indent: '  ' }) : dim('  nothing found'));
  log('');
  const labels = [
    ['Yours to keep', portableDir, true],
    ['inventory', join(outDir, 'MANIFEST.md'), false],
    ...conversions.map((c) => [`for ${c.label}`, c.outDir, false]),
  ];
  const width = Math.max(...labels.map(([l]) => l.length));
  for (const [label, path, strong] of labels) {
    const padded = label + ' '.repeat(width - label.length);
    log(`  ${strong ? bold(padded) : dim(padded)}  ${path}`);
  }
  log('');

  const lossy = conversions.flatMap((c) => c.loss.filter((l) => l.lossy).map((l) => ({ ...l, target: c.label })));
  if (lossy.length) {
    log(`  ${bold(yellow('What did not come across'))}`);
    for (const l of lossy) log(`    ${SYMBOLS.warn} ${dim(`[${l.target}/${l.surface}]`)} ${l.message}`);
    log('');
  }
  if (conversions.some((c) => c.target === 'claude-code')) {
    const cc = conversions.find((c) => c.target === 'claude-code');
    log(`  ${dim('run it:')} claude --plugin-dir ${cc.outDir}`);
    log('');
  }
  return 0;
}
