/** `portaplug inspect` — read a plugin and report what is inside it. */

import { parsePlugin, surfaceCounts } from '../parse.js';
import { resolveInput } from '../util/input.js';
import { capabilityMatrix, SURFACES } from '../targets/index.js';
import { bold, dim, levelMark, table, SYMBOLS } from '../util/ui.js';

export const usage = `portaplug inspect <plugin> [--json]

Read a plugin and report its surfaces, plus how each one maps to every host.

Arguments
  <plugin>           plugin directory, .zip, or shorthand (e.g. openai/notion)

Options
  --json             machine-readable output
`;

export async function run(args, { log }) {
  const input = args._[0];
  const resolved = resolveInput(input, { log: (m) => log(dim(m)) });
  const plugin = parsePlugin(resolved.dir);
  const counts = surfaceCounts(plugin);

  if (args.json) {
    log(JSON.stringify({
      name: plugin.name,
      version: plugin.version,
      description: plugin.description,
      license: plugin.license,
      root: plugin.root,
      origin: resolved.origin,
      counts,
      skills: plugin.skills.map((s) => ({ id: s.id, description: s.description, path: s.relPath })),
      commands: plugin.commands.map((c) => ({ id: c.id, hasFrontmatter: c.hasFrontmatter })),
      agents: plugin.agents.map((a) => ({ id: a.id, hasFrontmatter: a.hasFrontmatter })),
      mcpServers: plugin.mcp.servers.map((s) => ({ name: s.name, transport: s.transport, requiresAuth: Boolean(s.oauthResource) })),
      hooks: plugin.hooks.events.map((e) => ({ event: e.event, handlers: e.entries.length })),
      apps: plugin.apps.apps,
      unknownManifestKeys: plugin.unknownKeys,
      warnings: plugin.warnings,
    }, null, 2));
    return 0;
  }

  log('');
  log(`${bold(plugin.name)}${plugin.version ? dim(` v${plugin.version}`) : ''}`);
  if (plugin.description) log(dim(plugin.description));
  log(dim(`source: ${resolved.origin}`));
  log('');

  log(bold('Surfaces'));
  const rows = SURFACES
    .filter((s) => counts[s] > 0)
    .map((s) => [s, String(counts[s])]);
  log(rows.length ? table(['surface', 'count'], rows, { indent: '  ' }) : dim('  none found'));
  log('');

  if (plugin.mcp.servers.length) {
    log(bold('Tool servers'));
    for (const s of plugin.mcp.servers) {
      const auth = s.oauthResource ? dim(' (requires OAuth sign-in)') : '';
      log(`  ${SYMBOLS.dot} ${s.name} ${dim(s.transport)}${auth}`);
    }
    log('');
  }

  log(bold('How each surface maps'));
  const matrix = capabilityMatrix();
  const header = ['surface', ...matrix.map((m) => m.target)];
  const mapRows = SURFACES.map((surface) => [
    counts[surface] ? `${surface} ${dim(`(${counts[surface]})`)}` : dim(surface),
    ...matrix.map((m) => (counts[surface] ? levelMark(m.support[surface]?.level ?? 'unsupported') : levelMark('absent'))),
  ]);
  log(table(header, mapRows, { indent: '  ' }));
  log('');
  log(dim('  native = transfers as-is · mapped = different native shape · lossy = detail lost · dropped = no equivalent'));
  log('');

  if (plugin.warnings.length) {
    log(bold('Warnings'));
    for (const w of plugin.warnings) log(`  ${SYMBOLS.warn} ${w}`);
    log('');
  }

  log(dim(`Next: portaplug convert ${input} --target claude-code`));
  log('');
  return 0;
}
