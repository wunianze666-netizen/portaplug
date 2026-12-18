/** `portaplug convert` — translate a plugin into a host's native format. */

import { join, resolve } from 'node:path';
import { parsePlugin, surfaceCounts } from '../parse.js';
import { resolveInput } from '../util/input.js';
import { getTarget, SURFACES, TARGET_NAMES } from '../targets/index.js';
import { groupLoss } from '../util/report.js';
import { bold, dim, green, levelMark, SYMBOLS, table, yellow } from '../util/ui.js';

export const usage = `portaplug convert <plugin> [options]

Translate an OpenAI plugin into a host's native plugin format, and report
exactly what transferred and what did not.

Arguments
  <plugin>           plugin directory, .zip, or shorthand (e.g. openai/notion)

Options
  --target <host>    ${TARGET_NAMES.join(' | ')}  (default: claude-code)
  --out <dir>        output directory (default: ./portaplug-out/<target>/<name>)
  --all-targets      convert for every host at once
  --json             machine-readable output
  --quiet            only print the output path
`;

function convertOne(plugin, targetName, outDir) {
  const target = getTarget(targetName);
  const result = target.convert(plugin, outDir);
  return { targetName, target, ...result };
}

export async function run(args, { log }) {
  const input = args._[0];
  const resolved = resolveInput(input, { log: (m) => log(dim(m)) });
  const plugin = parsePlugin(resolved.dir);
  const counts = surfaceCounts(plugin);

  const targets = args['all-targets'] ? TARGET_NAMES : [args.target || 'claude-code'];
  for (const t of targets) getTarget(t); // validate names before doing work

  const baseOut = args.out ? resolve(args.out) : resolve('portaplug-out');
  const results = [];
  for (const t of targets) {
    const outDir = args.out && targets.length === 1
      ? baseOut
      : join(baseOut, t, plugin.name);
    results.push(convertOne(plugin, t, outDir));
  }

  if (args.json) {
    log(JSON.stringify({
      plugin: plugin.name,
      source: resolved.origin,
      counts,
      results: results.map((r) => ({
        target: r.targetName,
        out: r.outDir,
        verdict: r.verdict,
        rewrites: r.loss.filter((l) => !l.lossy),
        lossy: r.loss.filter((l) => l.lossy),
      })),
    }, null, 2));
    return 0;
  }

  if (args.quiet) {
    for (const r of results) log(r.outDir);
    return 0;
  }

  log('');
  log(`${bold(plugin.name)}${plugin.version ? dim(` v${plugin.version}`) : ''} ${dim('->')} ${bold(results.map((r) => r.target.LABEL).join(', '))}`);
  log('');

  for (const r of results) {
    if (results.length > 1) log(bold(`${r.target.LABEL}`));
    const rows = SURFACES
      .filter((s) => counts[s] > 0)
      .map((s) => {
        const v = r.verdict[s];
        // First sentence of the note, keeping dotted filenames intact.
        const note = (v.note || '').replace(/\s+/g, ' ').trim();
        const m = /^(.*?[.!?])(\s|$)/.exec(note);
        const short = (m ? m[1] : note).replace(/\.$/, '');
        return [s, String(v.count), levelMark(v.level), dim(short.length > 72 ? `${short.slice(0, 69)}...` : short)];
      });
    log(table(['surface', 'n', 'result', 'note'], rows, { indent: '  ' }));
    log('');

    const { lossy, rewrites } = groupLoss(r.loss);
    if (rewrites.length) {
      log(`  ${bold('Adjusted to run on this host')}`);
      for (const l of rewrites) log(`    ${SYMBOLS.ok} ${dim(`[${l.surface}]`)} ${l.message}`);
      log('');
    }
    if (lossy.length) {
      log(`  ${bold(yellow('Lost in conversion'))}`);
      for (const l of lossy) log(`    ${SYMBOLS.warn} ${dim(`[${l.surface}]`)} ${l.message}`);
      log('');
    }
    if (!lossy.length) {
      log(`  ${green('Nothing was lost.')} ${dim('Every surface this plugin has transferred.')}`);
      log('');
    }
    log(`  ${dim('written to')} ${r.outDir}`);
    if (r.targetName === 'claude-code') {
      log(`  ${dim('run it:')}    claude --plugin-dir ${r.outDir}`);
    }
    log('');
  }
  return 0;
}
