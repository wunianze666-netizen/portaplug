/** `portaplug targets` — print the capability matrix with evidence labels. */

import { capabilityMatrix, SURFACES } from '../targets/index.js';
import { bold, dim, green, levelMark, table, yellow } from '../util/ui.js';

export const usage = `portaplug targets [--json]

List the supported hosts and what each one does with every plugin surface.

Each claim is labelled:
  measured            verified with the host's own tooling (npm run bench)
  verified-plumbing   portaplug's own code path is tested end to end, but no
                      real model or host ran it here
  reported            taken from the host's documentation, not verified here
`;

export async function run(args, { log }) {
  const matrix = capabilityMatrix();

  if (args.json) {
    log(JSON.stringify(matrix, null, 2));
    return 0;
  }

  log('');
  log(bold('Hosts'));
  log(table(
    ['host', 'name', 'portaplug run'],
    matrix.map((m) => [m.target, m.label, m.runnable ? green('yes') : dim('convert only')]),
    { indent: '  ' },
  ));
  log('');

  log(bold('Surface support'));
  log(table(
    ['surface', ...matrix.map((m) => m.target)],
    SURFACES.map((s) => [s, ...matrix.map((m) => levelMark(m.support[s]?.level ?? 'unsupported'))]),
    { indent: '  ' },
  ));
  log('');
  log(dim('  native = transfers as-is · mapped = different native shape · lossy = detail lost · dropped = no equivalent'));
  log('');

  log(bold('Evidence'));
  log(table(
    ['surface', ...matrix.map((m) => m.target)],
    SURFACES.map((s) => [s, ...matrix.map((m) => {
      const e = m.support[s]?.evidence;
      if (e === 'measured') return green('measured');
      if (e === 'verified-plumbing') return yellow('plumbing');
      return dim('reported');
    })]),
    { indent: '  ' },
  ));
  log('');

  for (const m of matrix) {
    log(bold(`${m.label} (${m.target})`));
    for (const s of SURFACES) {
      const cap = m.support[s];
      if (!cap) continue;
      log(`  ${s} ${dim('—')} ${levelMark(cap.level)} ${dim(`[${cap.evidence}]`)}`);
      log(`    ${dim(cap.note)}`);
    }
    log('');
  }
  return 0;
}
