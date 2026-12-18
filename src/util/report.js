/** Conversion report helpers: what transferred, what was rewritten, what was lost. */

import { SURFACES } from '../targets/index.js';
import { surfaceCounts } from '../parse.js';

/**
 * One line in a conversion report.
 * `lossy: true` marks something the user loses, as opposed to a rewrite that
 * preserves behaviour on the target host.
 */
export function reportEntry(surface, message, { lossy = false } = {}) {
  return { surface, message, lossy };
}

/**
 * Per-surface verdict for one plugin on one target: what the plugin actually
 * has, crossed with what the target supports.
 */
export function surfaceVerdict(plugin, support) {
  const counts = surfaceCounts(plugin);
  const out = {};
  for (const surface of SURFACES) {
    const count = counts[surface] ?? 0;
    const cap = support[surface];
    out[surface] = {
      count,
      level: count === 0 ? 'absent' : (cap?.level ?? 'unsupported'),
      evidence: cap?.evidence ?? null,
      note: cap?.note ?? null,
    };
  }
  return out;
}

/** Group loss entries by surface, lossy ones first. */
export function groupLoss(loss) {
  const lossy = loss.filter((l) => l.lossy);
  const rewrites = loss.filter((l) => !l.lossy);
  return { lossy, rewrites };
}
