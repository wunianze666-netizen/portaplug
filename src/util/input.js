/**
 * Resolve whatever the user passed on the command line into a plugin directory.
 *
 * Accepts: a plugin directory, a .zip archive, a directory containing plugins,
 * or a shorthand like `openai/notion` meaning "the notion plugin from the
 * official repository", which is fetched at call time rather than vendored.
 */

import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { discoverPlugins, isPluginDir, PluginParseError } from '../parse.js';
import { extractZip, isZip, unwrapSingleDir } from './zip.js';

const CORPUS_REPO = 'https://github.com/openai/plugins.git';

export function cacheDir() {
  return process.env.PORTAPLUG_CACHE || join(homedir(), '.cache', 'portaplug');
}

/**
 * Clone (or reuse) the official plugin repository.
 *
 * The repository is never vendored into portaplug: it is fetched on demand and
 * kept in a cache directory, so its content stays under its own terms.
 */
export function ensureCorpus({ refresh = false, log = () => {} } = {}) {
  const dir = join(cacheDir(), 'openai-plugins');
  if (existsSync(join(dir, '.git')) && !refresh) return dir;
  mkdirSync(cacheDir(), { recursive: true });
  if (existsSync(join(dir, '.git'))) {
    log('Updating openai/plugins cache...');
    execFileSync('git', ['-C', dir, 'fetch', '--depth', '1', 'origin', 'HEAD'], { stdio: 'inherit' });
    execFileSync('git', ['-C', dir, 'reset', '--hard', 'FETCH_HEAD'], { stdio: 'inherit' });
    return dir;
  }
  log(`Cloning ${CORPUS_REPO} (shallow) into ${dir}...`);
  execFileSync('git', ['clone', '--depth', '1', '--quiet', CORPUS_REPO, dir], { stdio: 'inherit' });
  return dir;
}

/** The commit the cached corpus is pinned at, for reproducible benchmarks. */
export function corpusCommit(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

/**
 * Resolve a user-supplied target into { dir, cleanup, origin }.
 * `dir` is a single plugin directory.
 */
export function resolveInput(input, { log = () => {} } = {}) {
  if (!input) {
    throw new PluginParseError('no plugin given', {
      code: 'NO_INPUT',
      hint: 'Pass a plugin directory, a .zip, or a shorthand like openai/notion.',
    });
  }

  // Shorthand: openai/<name> -> that plugin from the official repository.
  const shorthand = /^openai\/([A-Za-z0-9._-]+)$/.exec(input);
  if (shorthand && !existsSync(input)) {
    const corpus = ensureCorpus({ log });
    const candidate = join(corpus, 'plugins', shorthand[1]);
    if (!isPluginDir(candidate)) {
      const available = existsSync(join(corpus, 'plugins'))
        ? readdirSync(join(corpus, 'plugins')).slice(0, 12).join(', ')
        : '';
      throw new PluginParseError(`openai/plugins has no plugin named "${shorthand[1]}"`, {
        code: 'NO_SUCH_PLUGIN',
        hint: available ? `Try one of: ${available}, ...` : undefined,
      });
    }
    return { dir: candidate, origin: `openai/plugins:${shorthand[1]}` };
  }

  const abs = resolve(input);
  if (!existsSync(abs)) {
    throw new PluginParseError(`no such file or directory: ${abs}`, {
      code: 'NOT_FOUND',
      hint: 'Check the path, or use a shorthand like openai/notion.',
    });
  }

  if (isZip(abs)) {
    const extracted = unwrapSingleDir(extractZip(abs));
    if (isPluginDir(extracted)) return { dir: extracted, origin: abs, fromZip: true };
    const found = discoverPlugins(extracted);
    if (found.length === 1) return { dir: found[0], origin: abs, fromZip: true };
    if (found.length > 1) {
      return { dir: found[0], origin: abs, fromZip: true, siblings: found };
    }
    // Not a Codex plugin: rescue handles this shape.
    return { dir: extracted, origin: abs, fromZip: true, unstructured: true };
  }

  if (isPluginDir(abs)) return { dir: abs, origin: abs };

  const found = discoverPlugins(abs);
  if (found.length === 1) return { dir: found[0], origin: abs };
  if (found.length > 1) return { dir: found[0], origin: abs, siblings: found };

  return { dir: abs, origin: abs, unstructured: true };
}
