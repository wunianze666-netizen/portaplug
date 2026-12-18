/**
 * Codex CLI target.
 *
 * The source format IS the Codex plugin format, so "conversion" here is a
 * pass-through: the tree is copied unchanged and the manifest is preserved.
 * This target exists so that `rescue` and round-trip conversion have somewhere
 * to go, and so a plugin recovered from a ZIP can be handed back to Codex.
 *
 * Codex CLI is not installed in this environment, so nothing here is measured.
 * Capability claims are 'reported' from the format documented by example at
 * github.com/openai/plugins (read 2026-12-18).
 */

import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { copyPluginTree, writeJson } from '../util/fsx.js';
import { reportEntry, surfaceVerdict } from '../util/report.js';

export const LABEL = 'Codex CLI';
export const RUNNABLE = false;
export const ROOT_VAR = null;

const NOTE = 'Source format equals target format; the tree is copied unchanged.';

export const SUPPORT = {
  skills: { level: 'native', evidence: 'reported', note: NOTE },
  commands: { level: 'native', evidence: 'reported', note: NOTE },
  agents: { level: 'native', evidence: 'reported', note: NOTE },
  mcpServers: { level: 'native', evidence: 'reported', note: NOTE },
  hooks: { level: 'native', evidence: 'reported', note: NOTE },
  apps: {
    level: 'native',
    evidence: 'reported',
    note: 'The connector binding is preserved, but it only resolves inside OpenAI products signed in to that connector.',
  },
};

export function convert(plugin, outDir, { clean = true } = {}) {
  const loss = [];
  if (clean && existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  copyPluginTree(plugin.root, outDir);
  // Re-emit the manifest so a rescued plugin assembled from loose parts still
  // gets a well-formed one.
  writeJson(join(outDir, '.codex-plugin', 'plugin.json'), plugin.manifest);

  loss.push(reportEntry('manifest', 'copied in the original Codex plugin format; no fields changed'));
  return { outDir, manifest: plugin.manifest, loss, verdict: surfaceVerdict(plugin, SUPPORT) };
}

export function runCommand(outDir) {
  return ['codex', '--plugin-dir', outDir];
}
