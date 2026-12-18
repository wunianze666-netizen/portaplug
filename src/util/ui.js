/** Terminal output helpers: colour when it is a TTY, plain text otherwise. */

// Colour when attached to a terminal. FORCE_COLOR lets the demo recorder and
// CI capture styled output through a pipe; NO_COLOR always wins.
const useColor = !process.env.NO_COLOR
  && (Boolean(process.env.FORCE_COLOR) || process.stdout.isTTY);

const wrap = (code) => (s) => (useColor ? `\u001b[${code}m${s}\u001b[0m` : String(s));

export const bold = wrap('1');
export const dim = wrap('2');
export const red = wrap('31');
export const green = wrap('32');
export const yellow = wrap('33');
export const blue = wrap('36');

export const SYMBOLS = {
  ok: useColor ? '\u001b[32m✓\u001b[0m' : 'ok',
  warn: useColor ? '\u001b[33m!\u001b[0m' : '!',
  fail: useColor ? '\u001b[31m✗\u001b[0m' : 'x',
  dot: dim('·'),
};

export function levelMark(level) {
  switch (level) {
    case 'native': return green('native');
    case 'mapped': return blue('mapped');
    case 'lossy': return yellow('lossy');
    case 'unsupported': return red('dropped');
    case 'absent': return dim('—');
    default: return String(level);
  }
}

/** Render an aligned text table. */
export function table(headers, rows, { indent = '' } = {}) {
  const strip = (s) => String(s).replace(/\u001b\[[0-9;]*m/g, '');
  const widths = headers.map((h, i) => Math.max(
    strip(h).length,
    ...rows.map((r) => strip(r[i] ?? '').length),
  ));
  const pad = (s, w) => String(s) + ' '.repeat(Math.max(0, w - strip(s).length));
  const out = [];
  out.push(indent + headers.map((h, i) => pad(bold(h), widths[i])).join('  ').trimEnd());
  out.push(indent + widths.map((w) => dim('-'.repeat(w))).join('  '));
  for (const r of rows) {
    out.push(indent + headers.map((_, i) => pad(r[i] ?? '', widths[i])).join('  ').trimEnd());
  }
  return out.join('\n');
}

/** Print an error the way the CLI should: what went wrong, then what to do. */
export function printError(err) {
  const name = err?.code ? `${err.code}` : 'error';
  process.stderr.write(`${red('error')} ${dim(`[${name}]`)} ${err?.message || String(err)}\n`);
  if (err?.hint) process.stderr.write(`${dim('hint:')}  ${err.hint}\n`);
}

export function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}
