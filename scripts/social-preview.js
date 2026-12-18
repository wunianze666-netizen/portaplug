#!/usr/bin/env node
/**
 * Render docs/social-preview.png (1280x640), GitHub's social preview size.
 *
 * The numbers on the image are read from docs/benchmark.json, so the preview
 * cannot drift from what was actually measured. Run `npm run bench` first.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(process.argv[2] || join(ROOT, 'docs', 'social-preview.png'));
const BENCH = join(ROOT, 'docs', 'benchmark.json');

const W = 1280;
const H = 640;
const BG = '#0b0f14';
const FG = '#e6edf3';
const DIM = '#7d8590';
const ACCENT = '#79c0ff';
const GREEN = '#3fb950';
const MONO = 'SF Mono, Menlo, Monaco, Consolas, DejaVu Sans Mono, monospace';

function stats() {
  if (!existsSync(BENCH)) {
    throw new Error(`${BENCH} not found. Run \`npm run bench\` first so the preview shows measured numbers.`);
  }
  const b = JSON.parse(readFileSync(BENCH, 'utf8'));
  return {
    total: b.summary.total,
    validated: b.summary.validated,
    skills: b.summary.loadedTotals.skills,
    mcp: b.summary.loadedTotals.mcpServers,
    commit: (b.env.corpusCommit || '').slice(0, 7),
    date: b.env.date,
  };
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function render(s) {
  const p = [];
  p.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`);
  p.push('<defs>');
  p.push(`<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0%" stop-color="#0b0f14"/>
    <stop offset="55%" stop-color="#0d1420"/>
    <stop offset="100%" stop-color="#111b2b"/>
  </linearGradient>`);
  p.push(`<linearGradient id="rule" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0%" stop-color="${ACCENT}" stop-opacity="0.9"/>
    <stop offset="100%" stop-color="${ACCENT}" stop-opacity="0"/>
  </linearGradient>`);
  p.push('</defs>');
  p.push(`<rect width="${W}" height="${H}" fill="url(#bg)"/>`);

  // Subtle grid, to read as a terminal surface without competing with the text.
  for (let x = 0; x < W; x += 40) {
    p.push(`<line x1="${x}" y1="0" x2="${x}" y2="${H}" stroke="#ffffff" stroke-opacity="0.018"/>`);
  }
  for (let y = 0; y < H; y += 40) {
    p.push(`<line x1="0" y1="${y}" x2="${W}" y2="${y}" stroke="#ffffff" stroke-opacity="0.018"/>`);
  }

  const L = 86;

  // Wordmark
  p.push(`<text x="${L}" y="168" font-family="${MONO}" font-size="78" font-weight="700" fill="${FG}">portaplug</text>`);
  p.push(`<rect x="${L}" y="196" width="520" height="3" fill="url(#rule)"/>`);

  // One-sentence description
  p.push(`<text x="${L}" y="262" font-family="${MONO}" font-size="30" fill="${FG}">Run OpenAI plugins on agents that aren't ChatGPT.</text>`);
  p.push(`<text x="${L}" y="306" font-family="${MONO}" font-size="21" fill="${DIM}">One command. No SDK, no account, no refactor.</text>`);

  // The command, as a terminal line
  const cmd = '$ portaplug run openai/notion';
  p.push(`<rect x="${L}" y="348" width="612" height="62" rx="9" fill="#0a0e14" stroke="#243040"/>`);
  p.push(`<text x="${L + 24}" y="388" font-family="${MONO}" font-size="24" fill="${GREEN}">${esc(cmd)}</text>`);

  // Measured figures, straight from benchmark.json
  const figures = [
    [`${s.validated}/${s.total}`, 'official plugins'],
    [String(s.skills), 'skills loaded'],
    [String(s.mcp), 'MCP servers'],
  ];
  figures.forEach(([big, label], i) => {
    const x = L + i * 210;
    p.push(`<text x="${x}" y="492" font-family="${MONO}" font-size="46" font-weight="700" fill="${ACCENT}">${esc(big)}</text>`);
    p.push(`<text x="${x}" y="522" font-family="${MONO}" font-size="17" fill="${DIM}">${esc(label)}</text>`);
  });

  p.push(`<text x="${L}" y="576" font-family="${MONO}" font-size="16" fill="${DIM}">measured on Claude Code · openai/plugins @ ${esc(s.commit)} · ${esc(s.date)} · reproduce with npm run bench</text>`);

  // Right-hand mark: the format moving between hosts.
  const cx = 1055;
  const cy = 300;
  p.push(`<circle cx="${cx}" cy="${cy}" r="132" fill="none" stroke="#1b2735" stroke-width="2"/>`);
  p.push(`<circle cx="${cx}" cy="${cy}" r="92" fill="none" stroke="#223246" stroke-width="2"/>`);
  // Plug body
  p.push(`<rect x="${cx - 26}" y="${cy - 54}" width="52" height="62" rx="9" fill="${ACCENT}" fill-opacity="0.92"/>`);
  p.push(`<rect x="${cx - 15}" y="${cy - 84}" width="9" height="32" rx="4" fill="${ACCENT}"/>`);
  p.push(`<rect x="${cx + 6}" y="${cy - 84}" width="9" height="32" rx="4" fill="${ACCENT}"/>`);
  p.push(`<rect x="${cx - 7}" y="${cy + 8}" width="14" height="48" fill="#2d3f55"/>`);
  // Three destinations
  const hosts = ['Claude Code', 'Cursor', 'local model'];
  hosts.forEach((h, i) => {
    const y = cy + 86 + i * 34;
    p.push(`<circle cx="${cx - 92}" cy="${y - 5}" r="4" fill="${GREEN}"/>`);
    p.push(`<text x="${cx - 76}" y="${y}" font-family="${MONO}" font-size="18" fill="${DIM}">${esc(h)}</text>`);
  });

  p.push('</svg>');
  return p.join('\n');
}

const s = stats();
const svg = render(s);
const png = new Resvg(svg, {
  font: { loadSystemFonts: true, defaultFontFamily: 'Menlo' },
  fitTo: { mode: 'width', value: W },
}).render().asPng();

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, Buffer.from(png));
process.stderr.write(`Wrote ${OUT} (${W}x${H}, ${(png.length / 1024).toFixed(0)} KB)\n`);
