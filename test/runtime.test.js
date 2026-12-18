/**
 * End-to-end test of the openai-compatible runtime path.
 *
 * No real model is involved: a stub endpoint speaks the OpenAI chat-completions
 * protocol and a real MCP server runs over stdio. This verifies what portaplug
 * itself is responsible for: loading the bundle, starting the plugin's MCP
 * servers, offering their tools to the model, and relaying a tool call back to
 * the server and its result to the model.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parsePlugin } from '../src/parse.js';
import * as openaiCompatible from '../src/targets/openai-compatible.js';
import { loadBundle, runPrompt } from '../src/runtime/chat.js';
import { cleanup, makePlugin, tempDir } from './fixtures.js';

const FAKE_MCP = `
let buf = '';
process.stdin.on('data', (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'demo', version: '1' } } });
    } else if (msg.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'lookup', description: 'Look something up', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }] } });
    } else if (msg.method === 'tools/call') {
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'result for ' + msg.params.arguments.q }] } });
    }
  }
});
`;

/** Stub endpoint: asks for the tool on the first turn, answers on the second. */
function stubEndpoint() {
  const requests = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const parsed = JSON.parse(body);
      requests.push(parsed);
      const sawToolResult = parsed.messages.some((m) => m.role === 'tool');
      const message = sawToolResult
        ? { role: 'assistant', content: 'I used the tool.' }
        : {
          role: 'assistant',
          content: null,
          tool_calls: [{
            id: 'call_1',
            type: 'function',
            function: { name: 'demo__lookup', arguments: '{"q":"widgets"}' },
          }],
        };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ index: 0, message, finish_reason: 'stop' }] }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, requests, baseUrl: `http://127.0.0.1:${server.address().port}/v1` });
    });
  });
}

test('openai-compatible: runs a bundle end to end and relays an MCP tool call', async () => {
  const src = tempDir(); const out = tempDir(); const mcpDir = tempDir();
  const { server, requests, baseUrl } = await stubEndpoint();
  try {
    const mcpScript = join(mcpDir, 'server.mjs');
    writeFileSync(mcpScript, FAKE_MCP);

    makePlugin(src, {
      name: 'demo',
      skills: [{ id: 'alpha', description: 'Use for alpha work.' }],
      mcpServers: { demo: { command: process.execPath, args: [mcpScript] } },
    });
    openaiCompatible.convert(parsePlugin(src), out);

    const bundle = loadBundle(out);
    const result = await runPrompt(bundle, {
      prompt: 'Look up widgets.',
      baseUrl,
      model: 'stub-model',
      log: () => {},
    });

    assert.equal(result.text, 'I used the tool.');
    assert.equal(result.serverFailures.length, 0, JSON.stringify(result.serverFailures));
    assert.equal(result.toolCalls.length, 1);
    assert.equal(result.toolCalls[0].name, 'demo__lookup');
    assert.match(JSON.stringify(result.toolCalls[0].result), /result for widgets/);

    // The system prompt carried the skill, and the tool was offered.
    const first = requests[0];
    assert.match(first.messages[0].content, /alpha/);
    assert.equal(first.messages[0].content, bundle.system);
    assert.equal(first.tools.length, 1);
    assert.equal(first.tools[0].function.name, 'demo__lookup');

    // The tool result was sent back to the model on the second turn.
    const second = requests[1];
    const toolMsg = second.messages.find((m) => m.role === 'tool');
    assert.ok(toolMsg, 'expected a tool role message');
    assert.match(toolMsg.content, /result for widgets/);
  } finally {
    server.close();
    cleanup(src, out, mcpDir);
  }
});

test('openai-compatible: a failing MCP server is reported without aborting the run', async () => {
  const src = tempDir(); const out = tempDir();
  const { server, baseUrl } = await stubEndpoint();
  try {
    makePlugin(src, {
      name: 'demo',
      skills: [{ id: 'alpha' }],
      mcpServers: { broken: { command: '/nonexistent/binary', args: [] } },
    });
    openaiCompatible.convert(parsePlugin(src), out);
    const bundle = loadBundle(out);

    // The stub will return a tool call; there is no such tool, so the loop
    // must survive and report the unknown tool rather than throwing.
    const result = await runPrompt(bundle, { prompt: 'go', baseUrl, model: 'stub', log: () => {} });
    assert.equal(result.serverFailures.length, 1);
    assert.equal(result.serverFailures[0].name, 'broken');
  } finally {
    server.close();
    cleanup(src, out);
  }
});

test('openai-compatible: an endpoint error surfaces with its status', async () => {
  const src = tempDir(); const out = tempDir();
  const server = createServer((req, res) => {
    res.writeHead(401, { 'content-type': 'text/plain' });
    res.end('no key');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  try {
    makePlugin(src, { name: 'demo', skills: [{ id: 'alpha' }] });
    openaiCompatible.convert(parsePlugin(src), out);
    const bundle = loadBundle(out);
    await assert.rejects(
      () => runPrompt(bundle, { prompt: 'hi', baseUrl, model: 'stub', log: () => {} }),
      (err) => {
        assert.match(err.message, /401/);
        return true;
      },
    );
  } finally {
    server.close();
    cleanup(src, out);
  }
});
