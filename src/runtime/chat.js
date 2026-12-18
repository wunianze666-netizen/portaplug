/**
 * Chat loop for any OpenAI-compatible /v1/chat/completions endpoint.
 *
 * Used by `portaplug run --target openai-compatible`. It loads the bundle built
 * by src/targets/openai-compatible.js, starts the plugin's stdio MCP servers,
 * offers their tools to the model as function-calling tools, and relays tool
 * calls back to the servers.
 *
 * No credentials are invented: the endpoint and key come from flags or the
 * environment, and remote OAuth-gated MCP servers are reported, not bypassed.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startServers, toOpenAITools } from './mcp.js';

const MAX_TOOL_ROUNDS = 8;

export function loadBundle(dir) {
  const index = JSON.parse(readFileSync(join(dir, 'portaplug.json'), 'utf8'));
  const system = readFileSync(join(dir, index.systemPrompt || 'system.md'), 'utf8');
  return { index, system, dir };
}

async function post(url, apiKey, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`endpoint returned ${res.status} ${res.statusText}${text ? `: ${text.slice(0, 300)}` : ''}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/**
 * Run one prompt against the bundle.
 * Returns { text, toolCalls, serverFailures }.
 */
export async function runPrompt(bundle, {
  prompt,
  baseUrl,
  model,
  apiKey,
  log = () => {},
  maxRounds = MAX_TOOL_ROUNDS,
}) {
  const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const { servers, failures } = await startServers(bundle.index.mcpServers || [], {
    cwd: bundle.dir,
    rootVarValue: bundle.dir,
  });
  for (const f of failures) log(`mcp: could not start ${f.name}: ${f.error}`);
  const { tools, index } = toOpenAITools(servers);
  if (tools.length) log(`mcp: ${tools.length} tool(s) from ${servers.length} server(s)`);

  const messages = [
    { role: 'system', content: bundle.system },
    { role: 'user', content: prompt },
  ];
  const toolCalls = [];

  try {
    for (let round = 0; round < maxRounds; round++) {
      const body = { model, messages, ...(tools.length ? { tools } : {}) };
      const data = await post(url, apiKey, body);
      const choice = data.choices?.[0];
      const msg = choice?.message;
      if (!msg) throw new Error('endpoint returned no message');
      messages.push(msg);

      const calls = msg.tool_calls || [];
      if (!calls.length) {
        return { text: msg.content || '', toolCalls, serverFailures: failures };
      }

      for (const call of calls) {
        const entry = index.get(call.function?.name);
        let result;
        if (!entry) {
          result = { error: `unknown tool ${call.function?.name}` };
        } else {
          let args = {};
          try { args = call.function.arguments ? JSON.parse(call.function.arguments) : {}; } catch { /* leave empty */ }
          log(`tool: ${call.function.name}`);
          try {
            result = await entry.server.callTool(entry.toolName, args);
          } catch (err) {
            result = { error: err.message };
          }
        }
        toolCalls.push({ name: call.function?.name, result });
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: typeof result === 'string' ? result : JSON.stringify(result),
        });
      }
    }
    return { text: '(stopped: tool-call limit reached)', toolCalls, serverFailures: failures };
  } finally {
    for (const s of servers) s.stop();
  }
}
