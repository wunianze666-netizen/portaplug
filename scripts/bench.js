#!/usr/bin/env node
/**
 * portaplug benchmark.
 *
 * Runs the whole official plugin corpus through portaplug and reports what
 * actually works. Every number this prints is produced here, from a real run;
 * nothing is hand-written.
 *
 * What it measures, per plugin:
 *   parse      portaplug reads the manifest and every surface
 *   convert    portaplug writes a Claude Code plugin
 *   validate   `claude plugin validate --json` accepts it (the host's own check)
 *   strict     `claude plugin validate --strict` accepts it (warnings are errors)
 *   surfaces   the host's own `provides` inventory equals what the plugin declares
 *
 * Validation is not execution, so `--exec N` additionally starts real Claude
 * Code sessions against a sample of converted plugins and checks that the
 * plugin's skills are actually live in the session. That is slow and calls a
 * model, so it runs on a sample and is reported as a sample.
 *
 * The corpus is cloned at bench time into a cache directory and is never
 * vendored into this repository.
 *
 *   node scripts/bench.js [--out docs/BENCHMARK.md] [--json docs/benchmark.json]
 *                         [--corpus <dir>] [--limit N] [--refresh]
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { discoverPlugins, parsePlugin, surfaceCounts } from '../src/parse.js';
import { SURFACES, TARGETS, TARGET_NAMES, capabilityMatrix } from '../src/targets/index.js';
import { corpusCommit, ensureCorpus } from '../src/util/input.js';

const args = process.argv.slice(2);
const flag = (name, dflt = null) => {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return dflt;
  const v = args[i + 1];
  return v && !v.startsWith('--') ? v : true;
};

const OUT_MD = flag('out', 'docs/BENCHMARK.md');
const OUT_JSON = flag('json', 'docs/benchmark.json');
const LIMIT = Number(flag('limit', 0)) || 0;
// Unique per run: two concurrent benchmarks must not clobber each other's
// converted plugins, which would turn a real result into a false failure.
const WORK = join(tmpdir(), `portaplug-bench-${process.pid}`);

function hostVersion(cmd, versionArgs) {
  try {
    return execFileSync(cmd, versionArgs, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim().split('\n')[0];
  } catch {
    return null;
  }
}

function hasCommand(cmd) {
  const paths = (process.env.PATH || '').split(':');
  return paths.some((p) => p && existsSync(join(p, cmd)));
}

/** Run `claude plugin validate` and return its JSON report. */
function validate(dir, { strict = false } = {}) {
  const cmd = ['plugin', 'validate', dir, '--json'];
  if (strict) cmd.push('--strict');
  try {
    const out = execFileSync('claude', cmd, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
    return { ok: true, report: JSON.parse(out) };
  } catch (err) {
    // A non-zero exit still prints the report on stdout.
    try {
      return { ok: false, report: JSON.parse(err.stdout) };
    } catch {
      return { ok: false, report: null, error: (err.stderr || err.message || '').slice(0, 300) };
    }
  }
}

/**
 * Start a real Claude Code session with the converted plugin loaded and ask it
 * to name its own skills. Confirms the surfaces are live in a session, not just
 * accepted by the validator.
 *
 * A session depends on a model answering a prompt, so a single run can fail for
 * reasons that have nothing to do with the conversion (a dropped request, a
 * model that answers in prose). The probe therefore retries, and reports the
 * best result it saw along with how many attempts it took. Retrying can only
 * turn a spurious failure into a pass; it cannot invent a skill that the host
 * never loaded, because the check is for the host's own `<plugin>:<skill>`
 * names in the session output.
 *
 * Returns { ok, found, expected, attempts } or { ok: null, reason } when the
 * probe could not be run at all.
 */
function execProbe(outDir, plugin, { attempts = 3 } = {}) {
  const expected = plugin.skills.map((s) => s.id);
  if (!expected.length) return { ok: null, reason: 'no skills to probe' };

  // `claude --plugin-dir <missing>` exits 0 and simply loads nothing, so a
  // vanished directory would otherwise be recorded as "no skills live" — a
  // measurement failure dressed up as a result. Refuse to report either way.
  if (!existsSync(join(outDir, '.claude-plugin', 'plugin.json'))) {
    return { ok: null, reason: `converted plugin not found at ${outDir}; cannot measure` };
  }

  const prompt = 'List the exact names of every skill you have available, one per line, '
    + 'with no other text. Do not use any tools.';

  let best = { ok: false, found: -1, expected: expected.length };
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let out = '';
    let error = null;
    try {
      out = execFileSync('claude', ['--plugin-dir', outDir, '-p', prompt], {
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: 180000,
        maxBuffer: 8 * 1024 * 1024,
      });
    } catch (err) {
      error = (err.stderr || err.message || '').slice(0, 200);
    }
    // The session namespaces skills as `<plugin>:<skill>`.
    const found = error ? [] : expected.filter((id) => out.includes(`${plugin.name}:${id}`));
    if (found.length > best.found) {
      best = {
        ok: found.length === expected.length,
        found: found.length,
        expected: expected.length,
        missing: expected.filter((id) => !found.includes(id)).slice(0, 5),
        attempts: attempt,
        ...(error ? { error } : {}),
      };
    }
    if (best.ok) break;
  }
  return best;
}

function firstProblem(report) {
  if (!report) return 'validator produced no report';
  const m = report.manifest || {};
  const e = (m.errors || [])[0];
  if (e) return `${e.path ? `${e.path}: ` : ''}${e.message}`;
  for (const c of report.contents || []) {
    const ce = (c.errors || [])[0];
    if (ce) return `${(c.file || '').split('/').slice(-2).join('/')}: ${ce.message}`;
  }
  const w = (m.warnings || [])[0];
  if (w) return `${w.path ? `${w.path}: ` : ''}${w.message}`;
  for (const c of report.contents || []) {
    const cw = (c.warnings || [])[0];
    if (cw) return `${(c.file || '').split('/').slice(-2).join('/')}: ${cw.message}`;
  }
  return 'unknown';
}

function pct(n, d) {
  if (!d) return '0%';
  return `${Math.floor((n / d) * 1000) / 10}%`;
}

async function main() {
  const corpusFlag = flag('corpus');
  const corpus = typeof corpusFlag === 'string'
    ? resolve(corpusFlag)
    : ensureCorpus({ refresh: args.includes('--refresh'), log: (m) => process.stderr.write(`${m}\n`) });
  const commit = corpusCommit(corpus);

  const claudeVersion = hostVersion('claude', ['--version']);
  const canValidate = Boolean(claudeVersion);
  if (!canValidate) {
    process.stderr.write('warning: the `claude` CLI is not installed, so host validation is skipped.\n');
  }

  let dirs = discoverPlugins(join(corpus, 'plugins'));
  if (!dirs.length) dirs = discoverPlugins(corpus);
  if (LIMIT) dirs = dirs.slice(0, LIMIT);
  process.stderr.write(`Benchmarking ${dirs.length} plugins from ${corpus}\n`);

  if (existsSync(WORK)) rmSync(WORK, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });

  const rows = [];
  for (const [i, dir] of dirs.entries()) {
    const name = dir.split('/').pop();
    process.stderr.write(`[${i + 1}/${dirs.length}] ${name}\r`);

    const row = {
      plugin: name, parsed: false, converted: false, validated: null, strict: null,
      surfacesMatch: null, counts: null, loaded: null, notes: [], error: null,
    };

    let plugin;
    try {
      plugin = parsePlugin(dir);
      row.parsed = true;
      row.counts = surfaceCounts(plugin);
      if (plugin.warnings.length) row.notes.push(...plugin.warnings);
    } catch (err) {
      row.error = `parse: ${err.message}`;
      rows.push(row);
      continue;
    }

    const outDir = join(WORK, 'claude-code', plugin.name);
    let conv;
    try {
      conv = TARGETS['claude-code'].convert(plugin, outDir);
      if (!existsSync(join(outDir, '.claude-plugin', 'plugin.json'))) {
        throw new Error('conversion wrote no manifest');
      }
      row.converted = true;
      row.lossy = conv.loss.filter((l) => l.lossy).map((l) => `${l.surface}: ${l.message}`);
    } catch (err) {
      row.error = `convert: ${err.message}`;
      rows.push(row);
      continue;
    }

    if (canValidate) {
      const v = validate(outDir);
      row.validated = Boolean(v.ok && v.report?.success);
      if (!row.validated) row.error = `validate: ${v.error || firstProblem(v.report)}`;

      const s = validate(outDir, { strict: true });
      row.strict = Boolean(s.ok && s.report?.success);
      if (!row.strict && row.validated) row.notes.push(`strict: ${s.error || firstProblem(s.report)}`);

      // Compare the host's own inventory against what the plugin declares.
      const provides = v.report?.provides;
      if (provides) {
        row.loaded = {
          skills: provides.skills.length,
          commands: provides.commands.length,
          agents: provides.agents.length,
          mcpServers: provides.mcpServers.length,
          hooks: provides.hooks.length,
        };
        const diffs = [];
        for (const k of ['skills', 'commands', 'agents', 'mcpServers']) {
          if (row.counts[k] !== row.loaded[k]) diffs.push(`${k} ${row.counts[k]}->${row.loaded[k]}`);
        }
        row.surfacesMatch = diffs.length === 0;
        if (diffs.length) row.notes.push(`surface mismatch: ${diffs.join(', ')}`);
      }
    }
    rows.push(row);
  }
  process.stderr.write('\n');

  // Execution probe: validation is not execution, so start real sessions
  // against a sample and check the skills are actually live.
  const execN = Number(flag('exec', 0)) || 0;
  const execResults = [];
  if (execN && canValidate) {
    const candidates = rows.filter((r) => r.validated && (r.counts?.skills ?? 0) > 0);
    // Spread the sample across the corpus rather than taking the first N.
    const step = Math.max(1, Math.floor(candidates.length / execN));
    const sample = candidates.filter((_, i) => i % step === 0).slice(0, execN);
    process.stderr.write(`Execution probe on ${sample.length} plugins (real Claude Code sessions)...\n`);
    for (const [i, r] of sample.entries()) {
      process.stderr.write(`  [${i + 1}/${sample.length}] ${r.plugin}\n`);
      const dir = dirs.find((d) => d.split('/').pop() === r.plugin);
      const plugin = parsePlugin(dir);
      const res = execProbe(join(WORK, 'claude-code', plugin.name), plugin);
      execResults.push({ plugin: r.plugin, ...res });
    }
  }

  // Conversion for the other targets: measured as "produces output without
  // error", which is all portaplug can verify without those hosts installed.
  const targetRuns = {};
  for (const t of TARGET_NAMES) {
    let ok = 0; let fail = 0; const failures = [];
    for (const dir of dirs) {
      try {
        const p = parsePlugin(dir);
        TARGETS[t].convert(p, join(WORK, t, p.name));
        ok++;
      } catch (err) {
        fail++;
        failures.push(`${dir.split('/').pop()}: ${err.message}`);
      }
    }
    targetRuns[t] = { ok, fail, failures };
  }

  const total = rows.length;
  const summary = {
    total,
    parsed: rows.filter((r) => r.parsed).length,
    converted: rows.filter((r) => r.converted).length,
    validated: rows.filter((r) => r.validated === true).length,
    strict: rows.filter((r) => r.strict === true).length,
    surfacesMatch: rows.filter((r) => r.surfacesMatch === true).length,
    surfaceTotals: SURFACES.reduce((acc, s) => {
      acc[s] = rows.reduce((n, r) => n + (r.counts?.[s] ?? 0), 0);
      return acc;
    }, {}),
    loadedTotals: ['skills', 'commands', 'agents', 'mcpServers'].reduce((acc, s) => {
      acc[s] = rows.reduce((n, r) => n + (r.loaded?.[s] ?? 0), 0);
      return acc;
    }, {}),
  };

  const env = {
    date: new Date().toISOString().slice(0, 10),
    corpus: 'github.com/openai/plugins',
    corpusCommit: commit,
    plugins: total,
    node: process.version,
    claudeCode: claudeVersion,
    platform: `${process.platform} ${process.arch}`,
    hostsInstalled: {
      'claude-code': Boolean(claudeVersion),
      codex: hasCommand('codex'),
      cursor: hasCommand('cursor') || hasCommand('cursor-agent'),
      opencode: hasCommand('opencode'),
      ollama: hasCommand('ollama'),
    },
  };

  summary.exec = execResults.length
    ? {
      sampled: execResults.length,
      measured: execResults.filter((e) => e.ok === true || e.ok === false).length,
      unmeasurable: execResults.filter((e) => e.ok === null).length,
      allSkillsLive: execResults.filter((e) => e.ok === true).length,
      failed: execResults.filter((e) => e.ok === false).length,
    }
    : null;

  summary.hostValidationAvailable = canValidate;

  const json = {
    env, summary, targets: targetRuns, capabilities: capabilityMatrix(),
    exec: execResults, plugins: rows,
  };
  if (OUT_JSON) {
    mkdirSync(resolve(OUT_JSON, '..'), { recursive: true });
    writeFileSync(resolve(OUT_JSON), `${JSON.stringify(json, null, 2)}\n`);
  }

  const md = renderMarkdown(json);
  if (OUT_MD) {
    mkdirSync(resolve(OUT_MD, '..'), { recursive: true });
    writeFileSync(resolve(OUT_MD), md);
    process.stderr.write(`Wrote ${OUT_MD}${OUT_JSON ? ` and ${OUT_JSON}` : ''}\n`);
  } else {
    process.stdout.write(md);
  }

  // Print the headline to stderr so CI logs show it.
  const hostChecks = canValidate
    ? `validate ${summary.validated}/${total} (${pct(summary.validated, total)})  `
      + `strict ${summary.strict}/${total} (${pct(summary.strict, total)})  `
      + `surfaces intact ${summary.surfacesMatch}/${total} (${pct(summary.surfacesMatch, total)})`
    : 'validate/strict/surfaces: not measured (the `claude` CLI is not installed)';
  process.stderr.write(
    `\nparse ${summary.parsed}/${total} (${pct(summary.parsed, total)})  `
    + `convert ${summary.converted}/${total} (${pct(summary.converted, total)})  `
    + `${hostChecks}\n`,
  );
  return 0;
}

function renderMarkdown({ env, summary, targets, capabilities, plugins, exec = [] }) {
  const L = [];
  const t = summary.total;
  L.push('# Benchmark', '');
  L.push('Generated by `npm run bench` (`scripts/bench.js`). Every number here comes from that run.');
  L.push('Re-run it yourself: the corpus is cloned at bench time, not vendored.', '');

  L.push('## Run', '');
  L.push('| | |', '| --- | --- |');
  L.push(`| date | ${env.date} |`);
  L.push(`| corpus | [${env.corpus}](https://${env.corpus}) |`);
  L.push(`| corpus commit | \`${env.corpusCommit ?? 'unknown'}\` |`);
  L.push(`| plugins measured | ${env.plugins} |`);
  L.push(`| Claude Code | ${env.claudeCode ?? 'not installed'} |`);
  L.push(`| Node | ${env.node} |`);
  L.push(`| platform | ${env.platform} |`);
  L.push('');

  L.push('## Results on Claude Code', '');
  L.push('`validate` and `strict` are Claude Code\'s own `claude plugin validate` verdicts, not portaplug\'s.');
  L.push('The inventory comparison covers skills, commands, agents and MCP server configurations');
  L.push('listed by the validator.', '');
  const hostAvailable = summary.hostValidationAvailable !== false;
  const hostRow = (label, n) => (hostAvailable
    ? `| ${label} | ${n}/${t} | ${pct(n, t)} |`
    : `| ${label} | not measured | the \`claude\` CLI was not installed on this run |`);
  L.push('| check | result | |', '| --- | --- | --- |');
  L.push(`| parsed | ${summary.parsed}/${t} | ${pct(summary.parsed, t)} |`);
  L.push(`| converted | ${summary.converted}/${t} | ${pct(summary.converted, t)} |`);
  L.push(hostRow('validate (host)', summary.validated));
  L.push(hostRow('validate --strict (host)', summary.strict));
  L.push(hostRow('validator inventory matches', summary.surfacesMatch));
  L.push('');
  if (!hostAvailable) {
    L.push('The host checks need the `claude` CLI. Without it this run measures parsing and');
    L.push('conversion only; it does not claim the plugins load.', '');
  }

  L.push('### Surface inventory', '');
  L.push('| surface | declared | Claude Code validator inventory |', '| --- | --- | --- |');
  for (const s of ['skills', 'commands', 'agents', 'mcpServers']) {
    L.push(`| ${s} | ${summary.surfaceTotals[s]} | ${hostAvailable ? summary.loadedTotals[s] : 'not measured'} |`);
  }
  L.push(`| hooks | ${summary.surfaceTotals.hooks} | not verified |`);
  L.push(`| apps | ${summary.surfaceTotals.apps} | bindings unavailable (see below) |`);
  L.push('');

  const failures = plugins.filter((p) => p.error);
  L.push('### Failures', '');
  if (!failures.length) {
    L.push(hostAvailable
      ? `None. All ${t} plugins parsed, converted and passed the host's validation.`
      : `None. All ${t} plugins parsed and converted. Host validation did not run.`, '');
  } else {
    L.push('| plugin | failure |', '| --- | --- |');
    for (const f of failures) L.push(`| ${f.plugin} | ${f.error.replace(/\|/g, '\\|')} |`);
    L.push('');
  }

  const strictFails = plugins.filter((p) => p.validated && p.strict === false);
  if (strictFails.length) {
    L.push('### Passes validation, fails `--strict`', '');
    L.push('| plugin | warning |', '| --- | --- |');
    for (const f of strictFails) {
      L.push(`| ${f.plugin} | ${(f.notes.find((n) => n.startsWith('strict:')) || '').replace(/\|/g, '\\|').slice(0, 160)} |`);
    }
    L.push('');
  }

  if (exec.length) {
    L.push('### Skill visibility in real Claude Code sessions', '');
    L.push('The probe asks a model in each sampled session to list its available skills.');
    L.push('It checks for the expected names in the response. Skill behavior, MCP calls and hooks');
    L.push('were outside the scope of this probe.', '');
    const e = summary.exec;
    const measured = exec.filter((r) => r.ok === true || r.ok === false);
    const unmeasurable = exec.filter((r) => r.ok === null);
    L.push(
      `Sample: ${e.sampled} plugins. All expected skill names visible: `
      + `**${e.allSkillsLive}/${measured.length}** measured`
      + (unmeasurable.length ? `, ${unmeasurable.length} could not be measured` : '')
      + '.',
      '',
    );
    L.push('| plugin | skill names found | result |', '| --- | --- | --- |');
    for (const r of exec) {
      let result;
      if (r.ok === true) result = 'pass';
      else if (r.ok === false) result = `**fail** ${r.error ? `(${r.error})` : `(missing: ${(r.missing || []).join(', ')})`}`;
      else result = `not measured (${r.reason})`;
      L.push(`| ${r.plugin} | ${r.found ?? '—'}/${r.expected ?? '—'} | ${result} |`);
    }
    L.push('');
  }

  L.push('## Conversion across all hosts', '');
  L.push('Conversion counts runs that generated output without error. The only host');
  L.push('validation in this benchmark is the Claude Code check above.', '');
  L.push('| host | converted | installed here | verdict |', '| --- | --- | --- | --- |');
  for (const [name, r] of Object.entries(targets)) {
    const installed = env.hostsInstalled[name === 'openai-compatible' ? 'ollama' : name];
    const verdict = name === 'claude-code' && hostAvailable
      ? `${summary.validated}/${t} passed host validation`
      : 'conversion only';
    L.push(`| ${name} | ${r.ok}/${r.ok + r.fail} | ${installed ? 'yes' : 'no'} | ${verdict} |`);
  }
  L.push('');

  L.push('## Per-surface support', '');
  L.push('`measured` = verified here with the host\'s own tooling. `verified-plumbing` = portaplug\'s');
  L.push('own code path is tested end to end, but no real model or host ran it here.');
  L.push('`reported` = from the host\'s documentation, not verified here.', '');
  const hdr = ['surface', ...capabilities.map((c) => c.target)];
  L.push(`| ${hdr.join(' | ')} |`);
  L.push(`| ${hdr.map(() => '---').join(' | ')} |`);
  for (const s of SURFACES) {
    const cells = capabilities.map((c) => {
      const cap = c.support[s];
      if (s === 'hooks' && c.target === 'claude-code') return 'mapped <sub>unverified</sub>';
      const evidence = !hostAvailable && c.target === 'claude-code' ? 'unverified' : cap?.evidence;
      return cap ? `${cap.level} <sub>${evidence}</sub>` : '—';
    });
    L.push(`| ${s} | ${cells.join(' | ')} |`);
  }
  L.push('');
  L.push('- **native** — transfers as-is');
  L.push('- **mapped** — rewritten into the host\'s native shape, same behaviour');
  L.push('- **lossy** — part transfers, detail is lost');
  L.push('- **unsupported** — the host has nowhere to put it, so it is dropped and reported');
  L.push('');

  L.push('## OpenAI app and connector bindings', '');
  L.push('`.app.json` binds a plugin to an OpenAI-hosted app or connector by id (mostly `asdk_app_*` and `connector_*`).');
  L.push('Claude Code, Cursor, OpenCode and the OpenAI-compatible runner lack that registry.');
  L.push('A skill that calls such a connector\'s tools will find them missing. portaplug reports');
  L.push('this per plugin rather than failing quietly.', '');
  const withApps = plugins.filter((p) => (p.counts?.apps ?? 0) > 0).map((p) => p.plugin);
  L.push(`In this corpus, ${withApps.length}/${t} plugins declare ${summary.surfaceTotals.apps} app or connector bindings.`, '');
  if (withApps.length) L.push(`<details><summary>Which ones</summary>\n\n${withApps.map((n) => `- ${n}`).join('\n')}\n\n</details>`, '');

  L.push('## Every plugin', '');
  L.push('| plugin | skills | commands | agents | mcp | validate | strict | validator inventory matches |');
  L.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  const mark = (v) => (v === true ? 'pass' : v === false ? '**fail**' : '—');
  for (const p of plugins) {
    const c = p.counts || {};
    L.push(`| ${p.plugin} | ${c.skills ?? 0} | ${c.commands ?? 0} | ${c.agents ?? 0} | ${c.mcpServers ?? 0} | ${mark(p.validated)} | ${mark(p.strict)} | ${mark(p.surfacesMatch)} |`);
  }
  L.push('');
  return `${L.join('\n')}\n`;
}

main().catch((err) => {
  process.stderr.write(`bench failed: ${err.stack || err.message}\n`);
  process.exitCode = 1;
});
