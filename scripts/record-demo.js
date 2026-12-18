#!/usr/bin/env node
/**
 * Record the README demo GIF from a real run.
 *
 * Every line in the GIF comes from actually executing portaplug against a real
 * plugin from openai/plugins: the frames are screenshots of terminal output
 * that this script produced. Nothing is typed out by hand or mocked.
 *
 *   node scripts/record-demo.js [--plugin superpowers] [--out docs/demo.gif]
 *
 * Needs: network (to clone openai/plugins), the `claude` CLI, and the
 * devDependencies installed. Rendering uses resvg-js for SVG -> PNG and gifenc
 * to encode, so no system image tools are required.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
// gifenc ships CommonJS, so take the default export and destructure it.
import gifenc from 'gifenc';

const { GIFEncoder, quantize, applyPalette } = gifenc;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i === -1 ? d : args[i + 1];
};
const PLUGIN = flag('plugin', 'superpowers');
const OUT = resolve(flag('out', join(ROOT, 'docs', 'demo.gif')));
const COLS = Number(flag('cols', 88));
const ROWS = Number(flag('rows', 26));

const BG = '#0d1117';
const FG = '#e6edf3';
const DIM = '#8b949e';
const GREEN = '#3fb950';
const CYAN = '#79c0ff';
const YELLOW = '#e3b341';

const FONT_STACK = 'SF Mono, Menlo, Monaco, Consolas, DejaVu Sans Mono, monospace';
const CHAR_W = 8.4;
const LINE_H = 19;
const PAD = 18;
const TITLE_H = 30;

/** ANSI SGR -> { color, bold, dim } for the subset portaplug emits. */
function styleOf(code) {
  switch (code) {
    case 0: return {};
    case 1: return { bold: true };
    case 2: return { dim: true };
    case 31: return { color: '#ff7b72' };
    case 32: return { color: GREEN };
    case 33: return { color: YELLOW };
    case 36: return { color: CYAN };
    default: return {};
  }
}

/** Parse one terminal line into styled spans. */
function parseLine(line) {
  const spans = [];
  let cur = { text: '', ...{} };
  const re = /\u001b\[([0-9;]*)m/g;
  let last = 0;
  let m;
  const push = () => { if (cur.text) spans.push(cur); };
  while ((m = re.exec(line)) !== null) {
    cur.text += line.slice(last, m.index);
    push();
    cur = { text: '', ...styleOf(Number(m[1].split(';')[0] || 0)) };
    last = m.index + m[0].length;
  }
  cur.text += line.slice(last);
  push();
  return spans.map((s) => ({ ...s, text: s.text.replace(/\t/g, '    ') }));
}

function esc(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderFrame(lines, { title }) {
  const width = Math.round(COLS * CHAR_W + PAD * 2);
  const height = TITLE_H + PAD * 2 + Math.max(1, lines.length) * LINE_H;
  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`);
  parts.push(`<rect width="${width}" height="${height}" rx="10" fill="${BG}"/>`);
  // Title bar with window dots.
  parts.push(`<rect width="${width}" height="${TITLE_H}" rx="10" fill="#161b22"/>`);
  parts.push(`<rect y="${TITLE_H - 10}" width="${width}" height="10" fill="#161b22"/>`);
  const dots = ['#ff5f56', '#ffbd2e', '#27c93f'];
  dots.forEach((c, i) => {
    parts.push(`<circle cx="${18 + i * 18}" cy="${TITLE_H / 2}" r="5.5" fill="${c}"/>`);
  });
  parts.push(`<text x="${width / 2}" y="${TITLE_H / 2 + 4}" text-anchor="middle" font-family="${FONT_STACK}" font-size="12" fill="${DIM}">${esc(title)}</text>`);

  lines.forEach((line, i) => {
    const y = TITLE_H + PAD + (i + 1) * LINE_H - 5;
    const spans = parseLine(line);
    let x = PAD;
    for (const span of spans) {
      const fill = span.color || (span.dim ? DIM : FG);
      const weight = span.bold ? '700' : '400';
      parts.push(`<text x="${x.toFixed(1)}" y="${y}" font-family="${FONT_STACK}" font-size="13.5" font-weight="${weight}" xml:space="preserve" fill="${fill}">${esc(span.text)}</text>`);
      x += span.text.length * CHAR_W;
    }
  });
  parts.push('</svg>');
  return parts.join('\n');
}

function toPng(svg) {
  const r = new Resvg(svg, { font: { loadSystemFonts: true, defaultFontFamily: 'Menlo' } });
  const rendered = r.render();
  return { width: rendered.width, height: rendered.height, rgba: rendered.pixels };
}

function wrap(text, cols) {
  const out = [];
  for (const raw of text.split('\n')) {
    const clean = raw.replace(/\u001b\[[0-9;]*m/g, '');
    if (clean.length <= cols) { out.push(raw); continue; }
    let line = '';
    let visible = 0;
    for (const word of clean.split(' ')) {
      if (visible + word.length + (line ? 1 : 0) > cols) {
        out.push(line);
        line = word;
        visible = word.length;
      } else {
        line += (line ? ' ' : '') + word;
        visible += word.length + (line ? 1 : 0);
      }
    }
    if (line) out.push(line);
  }
  return out;
}

function main() {
  mkdirSync(dirname(OUT), { recursive: true });
  const cli = join(ROOT, 'bin', 'portaplug.js');
  // Kept short so the typed command fits one line in the recording, and
  // scoped to the plugin so the answer stays on topic.
  const prompt = 'Name three superpowers skills and when to use each.';

  const frames = [];
  const title = 'portaplug run openai/superpowers — real output';

  // The command as typed.
  const cmd = `portaplug run openai/${PLUGIN} -p "${prompt}"`;
  frames.push({ lines: wrap(`$ ${cmd}`, COLS).slice(0, ROWS), delay: 1400 });

  // The real run.
  const proc = execFileSync('node', [cli, 'run', `openai/${PLUGIN}`, '-p', prompt], {
    encoding: 'utf8',
    env: { ...process.env, FORCE_COLOR: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 16 * 1024 * 1024,
  });

  const lines = proc.split('\n');
  const plain = (l) => l.replace(/\u001b\[[0-9;]*m/g, '');
  // Drop the portaplug banner lines that name a temp path; keep the substance.
  const cleaned = lines
    .filter((l) => !plain(l).includes('Cloning https://'))
    .map((l) => l.replace(/\/var\/folders\/[^\s"]+\/portaplug-run\/claude-code\/[^"\s]+/g, '<converted plugin>'))
    // The spawned command line echoes a long temp path; the user did not type it.
    .filter((l) => !/^\s*\$ claude --plugin-dir/.test(plain(l)));

  // Collapse runs of blank lines so the frame is not mostly empty space.
  const collapsed = [];
  for (const l of cleaned) {
    const blank = l.replace(/\u001b\[[0-9;]*m/g, '').trim() === '';
    if (blank && collapsed.length && collapsed[collapsed.length - 1] === '') continue;
    collapsed.push(blank ? '' : l);
  }
  while (collapsed.length && collapsed[0] === '') collapsed.shift();
  while (collapsed.length && collapsed[collapsed.length - 1] === '') collapsed.pop();

  const body = wrap(collapsed.join('\n'), COLS);
  // Reveal the output a few lines at a time, like a terminal scrolling.
  const STEP = 4;
  for (let i = 2; i < body.length; i += STEP) {
    frames.push({ lines: [`$ ${cmd}`, '', ...body.slice(0, i)], delay: 260 });
  }
  const final = [`$ ${cmd}`, '', ...body];
  frames.push({ lines: final.slice(0, ROWS), delay: 5200 });

  // Encode.
  const enc = GIFEncoder();
  let dims = null;
  for (const f of frames) {
    const visible = f.lines.filter((l) => l !== null).slice(0, ROWS);
    const svg = renderFrame(visible.length ? visible : [''], { title });
    const png = toPng(svg);
    dims = { width: png.width, height: png.height };
    const palette = quantize(png.rgba, 64);
    const indexed = applyPalette(png.rgba, palette);
    enc.writeFrame(indexed, png.width, png.height, { palette, delay: f.delay });
  }
  enc.finish();
  const bytes = enc.bytes();
  writeFileSync(OUT, Buffer.from(bytes));

  // Also save the final frame as a still, for the README and social preview.
  const still = OUT.replace(/\.gif$/, '.png');
  const svg = renderFrame(final.slice(0, ROWS), { title });
  const png = toPng(svg);
  writeFileSync(still, Buffer.from(toPngBytes(svg)));

  const kb = (readFileSync(OUT).length / 1024).toFixed(0);
  process.stderr.write(`Wrote ${OUT} (${kb} KB, ${frames.length} frames, ${dims.width}x${dims.height})\n`);
  process.stderr.write(`Wrote ${still}\n`);
}

function toPngBytes(svg) {
  const r = new Resvg(svg, { font: { loadSystemFonts: true, defaultFontFamily: 'Menlo' } });
  return r.render().asPng();
}

main();
