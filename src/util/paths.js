/**
 * Helpers for moving plugin-relative paths between hosts.
 *
 * Codex plugins reference bundled files with paths relative to the plugin root
 * ("./mcp/server.cjs", "cwd": "."). Other hosts resolve a server's paths
 * differently, so a verbatim copy launches the wrong file or none at all.
 * These helpers rewrite such paths onto a host-provided root variable.
 */

/** True for a path that is relative to the plugin root. */
export function isPluginRelative(p) {
  return typeof p === 'string' && (p === '.' || p.startsWith('./') || p.startsWith('../'));
}

/** Rewrite one plugin-relative path onto `rootVar` (e.g. "${CLAUDE_PLUGIN_ROOT}"). */
export function rebasePath(p, rootVar) {
  if (!isPluginRelative(p)) return p;
  if (p === '.' || p === './') return rootVar;
  return `${rootVar}/${p.replace(/^\.\//, '')}`;
}

/**
 * Rewrite the path-bearing fields of an MCP stdio server config.
 * Returns { config, rewrites } so callers can report what changed.
 */
export function rebaseServerPaths(server, rootVar) {
  const rewrites = [];
  const out = { ...server.raw };

  if (isPluginRelative(out.cwd)) {
    rewrites.push({ field: 'cwd', from: out.cwd, to: rebasePath(out.cwd, rootVar) });
    out.cwd = rebasePath(out.cwd, rootVar);
  }
  if (Array.isArray(out.args)) {
    out.args = out.args.map((a) => {
      if (isPluginRelative(a)) {
        const to = rebasePath(a, rootVar);
        rewrites.push({ field: 'args', from: a, to });
        return to;
      }
      return a;
    });
  }
  if (isPluginRelative(out.command) && out.command.includes('/')) {
    rewrites.push({ field: 'command', from: out.command, to: rebasePath(out.command, rootVar) });
    out.command = rebasePath(out.command, rootVar);
  }
  return { config: out, rewrites };
}

/** Rewrite a hook command string's leading plugin-relative script path. */
export function rebaseHookCommand(command, rootVar) {
  if (typeof command !== 'string') return { command, changed: false };
  const m = /^(\s*)(\.\/[^\s]+)(.*)$/.exec(command);
  if (!m) return { command, changed: false };
  const rebased = `${m[1]}"${rootVar}"/${m[2].replace(/^\.\//, '')}${m[3]}`;
  return { command: rebased, changed: true };
}
