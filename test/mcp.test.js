import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { McpServer, startServers, toOpenAITools } from '../src/runtime/mcp.js';
import { cleanup, tempDir } from './fixtures.js';
import { rebaseHookCommand, rebasePath, rebaseServerPaths } from '../src/util/paths.js';

/** A tiny MCP server over stdio, used to test the client for real. */
const FAKE_SERVER = `
let buf = '';
process.stdin.on('data', (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'fake', version: '1' } } });
    } else if (msg.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: msg.id, result: { tools: [
        { name: 'echo', description: 'Echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
      ] } });
    } else if (msg.method === 'tools/call') {
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'echo: ' + (msg.params.arguments?.text ?? '') }] } });
    } else if (msg.id !== undefined) {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'no such method' } });
    }
  }
});
function send(o) { process.stdout.write(JSON.stringify(o) + '\\n'); }
`;

test('starts a stdio MCP server, lists its tools and calls one', async () => {
  const dir = tempDir();
  try {
    const script = join(dir, 'server.mjs');
    writeFileSync(script, FAKE_SERVER);
    const srv = new McpServer({ name: 'fake', command: process.execPath, args: [script] }, { cwd: dir });
    try {
      const tools = await srv.start();
      assert.equal(tools.length, 1);
      assert.equal(tools[0].name, 'echo');
      const result = await srv.callTool('echo', { text: 'hi' });
      assert.match(JSON.stringify(result), /echo: hi/);
    } finally { srv.stop(); }
  } finally { cleanup(dir); }
});

test('a server that cannot start is reported, not thrown', async () => {
  const { servers, failures } = await startServers(
    [{ name: 'broken', transport: 'stdio', command: '/nonexistent/binary', args: [], env: {} }],
    { cwd: process.cwd() },
  );
  assert.equal(servers.length, 0);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].name, 'broken');
});

test('remote servers are not started by the stdio runner', async () => {
  const { servers, failures } = await startServers(
    [{ name: 'remote', transport: 'http', url: 'https://example.com/mcp', args: [], env: {} }],
    { cwd: process.cwd() },
  );
  assert.equal(servers.length, 0);
  assert.equal(failures.length, 0);
});

test('tool names are namespaced per server and kept valid', () => {
  const fake = { name: 'my server', tools: [{ name: 'do.thing', description: 'd', inputSchema: { type: 'object' } }] };
  const { tools, index } = toOpenAITools([fake]);
  assert.equal(tools.length, 1);
  assert.match(tools[0].function.name, /^[a-zA-Z0-9_-]+$/);
  assert.equal(index.get(tools[0].function.name).toolName, 'do.thing');
});

test('rebasePath only rewrites plugin-relative paths', () => {
  assert.equal(rebasePath('./a/b.js', '${ROOT}'), '${ROOT}/a/b.js');
  assert.equal(rebasePath('.', '${ROOT}'), '${ROOT}');
  assert.equal(rebasePath('node', '${ROOT}'), 'node');
  assert.equal(rebasePath('/abs/path', '${ROOT}'), '/abs/path');
});

test('rebaseServerPaths leaves a bare interpreter name alone', () => {
  const { config, rewrites } = rebaseServerPaths(
    { raw: { command: 'node', args: ['./s.js'], cwd: '.' } },
    '${ROOT}',
  );
  assert.equal(config.command, 'node');
  assert.equal(config.args[0], '${ROOT}/s.js');
  assert.equal(config.cwd, '${ROOT}');
  assert.equal(rewrites.length, 2);
});

test('rebaseHookCommand quotes the substituted root', () => {
  const { command, changed } = rebaseHookCommand('./scripts/x.sh --flag', '${ROOT}');
  assert.equal(changed, true);
  assert.equal(command, '"${ROOT}"/scripts/x.sh --flag');
});

test('rebaseHookCommand leaves an absolute command alone', () => {
  const { changed } = rebaseHookCommand('/usr/bin/true', '${ROOT}');
  assert.equal(changed, false);
});
