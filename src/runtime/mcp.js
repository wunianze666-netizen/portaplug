/**
 * Minimal MCP stdio client.
 *
 * Speaks just enough of the Model Context Protocol to start a plugin's stdio
 * servers and expose their tools: initialize, tools/list, tools/call.
 * Transport is newline-delimited JSON-RPC 2.0 over stdin/stdout, per the MCP
 * stdio transport spec.
 *
 * Remote (http/sse) servers are not proxied. They generally sit behind OAuth,
 * and portaplug does not mint or work around credentials.
 */

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const PROTOCOL_VERSION = '2024-11-05';

export class McpServer {
  constructor(spec, { cwd, env = {}, timeoutMs = 20000 } = {}) {
    this.spec = spec;
    this.cwd = cwd;
    this.env = env;
    this.timeoutMs = timeoutMs;
    this.proc = null;
    this.rl = null;
    this.nextId = 1;
    this.pending = new Map();
    this.tools = [];
    this.stderr = [];
    this.closed = false;
  }

  get name() { return this.spec.name; }

  async start() {
    const { command, args = [] } = this.spec;
    if (!command) throw new Error(`MCP server "${this.name}" has no command`);

    this.proc = spawn(command, args, {
      cwd: this.cwd,
      env: { ...process.env, ...this.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.proc.on('error', (err) => this.#failAll(new Error(`${this.name}: ${err.message}`)));
    this.proc.on('exit', (code) => {
      this.closed = true;
      this.#failAll(new Error(`${this.name} exited with code ${code}`));
    });
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk) => {
      this.stderr.push(chunk);
      if (this.stderr.length > 50) this.stderr.shift();
    });

    this.rl = createInterface({ input: this.proc.stdout });
    this.rl.on('line', (line) => this.#onLine(line));

    await this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: {} },
      clientInfo: { name: 'portaplug', version: '0.1.0' },
    });
    this.notify('notifications/initialized', {});

    const listed = await this.request('tools/list', {}).catch(() => ({ tools: [] }));
    this.tools = Array.isArray(listed?.tools) ? listed.tools : [];
    return this.tools;
  }

  #onLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try { msg = JSON.parse(trimmed); } catch { return; } // servers may log plain text
    if (msg.id === undefined || !this.pending.has(msg.id)) return;
    const { resolve, reject, timer } = this.pending.get(msg.id);
    clearTimeout(timer);
    this.pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message || 'MCP error'));
    else resolve(msg.result);
  }

  #failAll(err) {
    for (const [, { reject, timer }] of this.pending) {
      clearTimeout(timer);
      reject(err);
    }
    this.pending.clear();
  }

  request(method, params) {
    if (this.closed) return Promise.reject(new Error(`${this.name} is not running`));
    const id = this.nextId++;
    const payload = `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${this.name}: ${method} timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(payload, (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  notify(method, params) {
    if (this.closed) return;
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  callTool(name, args) {
    return this.request('tools/call', { name, arguments: args ?? {} });
  }

  stop() {
    this.closed = true;
    this.rl?.close();
    if (this.proc && this.proc.exitCode === null) this.proc.kill('SIGTERM');
  }
}

/**
 * Start every stdio server in a bundle. Returns { servers, failures } so a
 * failure to start one server does not abort the run.
 */
export async function startServers(specs, { cwd, rootVarValue } = {}) {
  const servers = [];
  const failures = [];
  for (const spec of specs) {
    if (spec.transport !== 'stdio') continue;
    const resolve = (v) => (typeof v === 'string' && rootVarValue
      ? v.replace(/\$\{PORTAPLUG_ROOT\}/g, rootVarValue).replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, rootVarValue)
      : v);
    const srv = new McpServer(
      { ...spec, command: resolve(spec.command), args: (spec.args || []).map(resolve) },
      { cwd: spec.cwd ? resolve(spec.cwd) : cwd, env: spec.env },
    );
    try {
      await srv.start();
      servers.push(srv);
    } catch (err) {
      failures.push({ name: spec.name, error: err.message, stderr: srv.stderr.join('').slice(-400) });
      srv.stop();
    }
  }
  return { servers, failures };
}

/** Flatten MCP tools into OpenAI function-calling tool definitions. */
export function toOpenAITools(servers) {
  const tools = [];
  const index = new Map();
  for (const srv of servers) {
    for (const t of srv.tools) {
      // Tool names must be unique across servers and match ^[a-zA-Z0-9_-]+$.
      const safe = `${srv.name}__${t.name}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
      index.set(safe, { server: srv, toolName: t.name });
      tools.push({
        type: 'function',
        function: {
          name: safe,
          description: t.description || `${t.name} (via ${srv.name})`,
          parameters: t.inputSchema && typeof t.inputSchema === 'object'
            ? t.inputSchema
            : { type: 'object', properties: {} },
        },
      });
    }
  }
  return { tools, index };
}
