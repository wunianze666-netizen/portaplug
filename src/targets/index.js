/**
 * Target host registry and capability matrix.
 *
 * Every capability claim carries an `evidence` label:
 *   'measured'            — portaplug verified it by running the host's own
 *                           tooling (see scripts/bench.js); reproducible with
 *                           `npm run bench`.
 *   'verified-plumbing'   — portaplug's own code path is tested end to end,
 *                           but no real model or host executed it here.
 *   'reported'            — taken from the host's published documentation and
 *                           not verified here, usually because the host is not
 *                           installed.
 *
 * Support levels:
 *   native      — the surface transfers as-is
 *   mapped      — the surface transfers into a different native shape
 *   lossy       — part of the surface transfers; detail is lost
 *   unsupported — the host has nowhere to put this surface
 */

import * as claudeCode from './claude-code.js';
import * as codex from './codex.js';
import * as cursor from './cursor.js';
import * as opencode from './opencode.js';
import * as openaiCompatible from './openai-compatible.js';

export const TARGETS = {
  'claude-code': claudeCode,
  codex,
  cursor,
  opencode,
  'openai-compatible': openaiCompatible,
};

export const TARGET_NAMES = Object.keys(TARGETS);

export function getTarget(name) {
  const t = TARGETS[name];
  if (!t) {
    const err = new Error(`unknown target "${name}"`);
    err.hint = `Available targets: ${TARGET_NAMES.join(', ')}`;
    throw err;
  }
  return t;
}

/** Surfaces in the OpenAI plugin format, in report order. */
export const SURFACES = ['skills', 'commands', 'agents', 'mcpServers', 'hooks', 'apps'];

/** Capability matrix, assembled from each target's declared support. */
export function capabilityMatrix() {
  const rows = [];
  for (const name of TARGET_NAMES) {
    const t = TARGETS[name];
    rows.push({
      target: name,
      label: t.LABEL,
      runnable: t.RUNNABLE,
      support: t.SUPPORT,
    });
  }
  return rows;
}
