/** `portaplug run` — execute a plugin on a host that is not ChatGPT. */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { parsePlugin, surfaceCounts } from '../parse.js';
import { resolveInput } from '../util/input.js';
import { getTarget, SURFACES } from '../targets/index.js';
import { bold, dim, green, printError, SYMBOLS, yellow } from '../util/ui.js';
import { loadBundle, runPrompt } from '../runtime/chat.js';

export const usage = `portaplug run <plugin> [options]

Convert a plugin for a host and start that host with the plugin loaded.

Arguments
  <plugin>           plugin directory, .zip, or shorthand (e.g. openai/notion)

Options
  --target <host>    claude-code | openai-compatible  (default: claude-code)
  -p, --prompt <s>   run one prompt non-interactively and print the result
  --out <dir>        where to write the converted plugin (default: a temp dir)
  --base-url <url>   OpenAI-compatible endpoint (default: $PORTAPLUG_BASE_URL
                     or http://localhost:11434/v1)
  --model <name>     model name for --target openai-compatible
  --print-only       convert and print the command, without running it
  --json             machine-readable output

Credentials
  portaplug never supplies credentials. An MCP server behind OAuth or a paid
  API needs you to sign in on the host; portaplug reports those servers and
  leaves them alone.
`;

const RUNNABLE_HINT = `Only claude-code and openai-compatible can be executed by portaplug today.
Use \`portaplug convert --target <host>\` to produce files for the other hosts.`;

function which(cmd) {
  const paths = (process.env.PATH || '').split(':');
  for (const p of paths) {
    if (p && existsSync(join(p, cmd))) return join(p, cmd);
  }
  return null;
}

async function runClaudeCode(plugin, outDir, args, log) {
  if (!which('claude')) {
    const err = new Error('the `claude` CLI was not found on PATH');
    err.code = 'HOST_MISSING';
    err.hint = 'Install Claude Code (https://claude.com/claude-code), or use --print-only to see the command portaplug would run.';
    throw err;
  }
  const cmd = ['claude', '--plugin-dir', outDir];
  if (args.prompt) cmd.push('-p', args.prompt);

  if (args['print-only']) {
    log('');
    log(`  ${cmd.map((c) => (c.includes(' ') ? JSON.stringify(c) : c)).join(' ')}`);
    log('');
    return 0;
  }

  log(dim(`  $ ${cmd.join(' ')}`));
  log('');
  return new Promise((res) => {
    const child = spawn(cmd[0], cmd.slice(1), { stdio: 'inherit' });
    child.on('error', (e) => { printError(e); res(1); });
    child.on('exit', (code) => res(code ?? 0));
  });
}

async function runOpenAICompatible(plugin, outDir, args, log) {
  const baseUrl = args['base-url'] || process.env.PORTAPLUG_BASE_URL || 'http://localhost:11434/v1';
  const model = args.model || process.env.PORTAPLUG_MODEL;
  if (!model) {
    const err = new Error('no model given');
    err.code = 'NO_MODEL';
    err.hint = 'Pass --model <name> (e.g. --model qwen2.5), or set PORTAPLUG_MODEL.';
    throw err;
  }
  if (!args.prompt) {
    const err = new Error('this target needs a prompt');
    err.code = 'NO_PROMPT';
    err.hint = 'Pass -p "your request". There is no interactive REPL for a plain endpoint.';
    throw err;
  }
  const bundle = loadBundle(outDir);
  if (args['print-only']) {
    log('');
    log(`  POST ${baseUrl}/chat/completions  model=${model}`);
    log(`  system prompt: ${join(outDir, 'system.md')}`);
    log('');
    return 0;
  }

  log(dim(`  endpoint: ${baseUrl}  model: ${model}`));
  const result = await runPrompt(bundle, {
    prompt: args.prompt,
    baseUrl,
    model,
    apiKey: process.env.PORTAPLUG_API_KEY || process.env.OPENAI_API_KEY,
    log: (m) => log(dim(`  ${m}`)),
  });
  log('');
  log(result.text);
  log('');
  for (const f of result.serverFailures) {
    log(`${SYMBOLS.warn} ${f.name}: ${f.error}`);
  }
  return 0;
}

export async function run(args, { log }) {
  const input = args._[0];
  const targetName = args.target || 'claude-code';
  const target = getTarget(targetName);

  if (!target.RUNNABLE) {
    const err = new Error(`portaplug cannot run ${target.LABEL} directly`);
    err.code = 'NOT_RUNNABLE';
    err.hint = RUNNABLE_HINT;
    throw err;
  }

  const resolved = resolveInput(input, { log: (m) => log(dim(m)) });
  const plugin = parsePlugin(resolved.dir);
  const counts = surfaceCounts(plugin);

  const outDir = args.out
    ? resolve(args.out)
    : join(tmpdir(), 'portaplug-run', targetName, plugin.name);
  mkdirSync(join(outDir, '..'), { recursive: true });
  const result = target.convert(plugin, outDir);

  if (args.json) {
    log(JSON.stringify({
      plugin: plugin.name, target: targetName, out: outDir,
      verdict: result.verdict, loss: result.loss,
    }, null, 2));
  } else {
    log('');
    log(`${bold(plugin.name)}${plugin.version ? dim(` v${plugin.version}`) : ''} ${dim('on')} ${bold(target.LABEL)}`);
    const loaded = SURFACES.filter((s) => counts[s] > 0 && result.verdict[s].level !== 'unsupported');
    const dropped = SURFACES.filter((s) => counts[s] > 0 && result.verdict[s].level === 'unsupported');
    log(`  ${green('loaded')}  ${loaded.map((s) => `${counts[s]} ${s}`).join(', ') || dim('nothing')}`);
    if (dropped.length) {
      log(`  ${yellow('dropped')} ${dropped.map((s) => `${counts[s]} ${s}`).join(', ')}`);
    }
    for (const l of result.loss.filter((x) => x.lossy)) {
      log(`  ${SYMBOLS.warn} ${dim(`[${l.surface}]`)} ${l.message}`);
    }
    log('');
  }

  if (targetName === 'claude-code') return runClaudeCode(plugin, outDir, args, log);
  return runOpenAICompatible(plugin, outDir, args, log);
}
