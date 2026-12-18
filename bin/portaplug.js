#!/usr/bin/env node
/** portaplug CLI entry point. */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bold, dim, printError } from '../src/util/ui.js';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));

const COMMANDS = {
  run: () => import('../src/commands/run.js'),
  convert: () => import('../src/commands/convert.js'),
  rescue: () => import('../src/commands/rescue.js'),
  inspect: () => import('../src/commands/inspect.js'),
  targets: () => import('../src/commands/targets.js'),
};

const SUMMARY = {
  run: 'convert a plugin and start a host with it loaded',
  convert: "translate a plugin into a host's native format",
  rescue: 'turn an exported plugin ZIP into self-owned plain files',
  inspect: 'show what is inside a plugin and how it maps',
  targets: 'list hosts and per-surface support, with evidence labels',
};

const HELP = `${bold('portaplug')} ${dim(`v${pkg.version}`)}

Run and convert OpenAI/Codex plugins on agents that are not ChatGPT.

${bold('Usage')}
  portaplug <command> [arguments] [options]

${bold('Commands')}
${Object.entries(SUMMARY).map(([k, v]) => `  ${k.padEnd(9)} ${v}`).join('\n')}

${bold('Examples')}
  ${dim('# run an official plugin on Claude Code (clones openai/plugins on demand)')}
  portaplug run openai/notion

  ${dim('# ask it something non-interactively')}
  portaplug run openai/figma -p "which figma skills do you have?"

  ${dim('# translate into Claude Code plugin format and report what was lost')}
  portaplug convert openai/stripe --target claude-code --out ./stripe-cc

  ${dim('# get your work out of an exported ZIP')}
  portaplug rescue ~/Downloads/my-plugin.zip

${bold('Options')}
  -h, --help         show help (use "portaplug <command> --help" for a command)
  -v, --version      print the version
  --json             machine-readable output, where a command supports it

Plugin content is never vendored into portaplug: openai/plugins is cloned on
demand into ~/.cache/portaplug and stays under its own terms.
`;

/** Parse argv: --flag, --flag=value, --flag value, -p value, and positionals. */
function parseArgs(argv) {
  const args = { _: [] };
  const VALUE_FLAGS = new Set(['target', 'out', 'prompt', 'base-url', 'model', 'name', 'limit', 'corpus', 'plugins']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { args._.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--')) {
      const body = a.slice(2);
      const eq = body.indexOf('=');
      if (eq !== -1) { args[body.slice(0, eq)] = body.slice(eq + 1); continue; }
      if (VALUE_FLAGS.has(body) && i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
        args[body] = argv[++i];
        continue;
      }
      args[body] = true;
      continue;
    }
    if (a === '-p' && i + 1 < argv.length) { args.prompt = argv[++i]; continue; }
    if (a === '-h') { args.help = true; continue; }
    if (a === '-v') { args.version = true; continue; }
    args._.push(a);
  }
  return args;
}

async function main() {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);
  const name = args._.shift();

  if (args.version && !name) { process.stdout.write(`${pkg.version}\n`); return 0; }
  if (!name || name === 'help') {
    const topic = args._[0];
    if (topic && COMMANDS[topic]) {
      const mod = await COMMANDS[topic]();
      process.stdout.write(`${mod.usage}\n`);
      return 0;
    }
    process.stdout.write(`${HELP}\n`);
    return name ? 0 : (argv.length ? 0 : 0);
  }

  const loader = COMMANDS[name];
  if (!loader) {
    const err = new Error(`unknown command "${name}"`);
    err.code = 'UNKNOWN_COMMAND';
    err.hint = `Available commands: ${Object.keys(COMMANDS).join(', ')}. Run "portaplug --help".`;
    printError(err);
    return 2;
  }

  const mod = await loader();
  if (args.help) { process.stdout.write(`${mod.usage}\n`); return 0; }

  const log = (line = '') => process.stdout.write(`${line}\n`);
  return (await mod.run(args, { log })) ?? 0;
}

main()
  .then((code) => { process.exitCode = code ?? 0; })
  .catch((err) => {
    printError(err);
    process.exitCode = 1;
  });
