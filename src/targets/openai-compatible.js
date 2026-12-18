/**
 * Plain local-model target: any OpenAI-compatible /v1/chat/completions endpoint
 * (Ollama, llama.cpp, vLLM, LM Studio, or a hosted API).
 *
 * There is no plugin container to convert into here, so portaplug emits a
 * self-contained bundle that a plain chat loop can consume:
 *   system.md        the instruction surface, assembled from the skills
 *   skills/          the skill files, kept so their relative references resolve
 *   portaplug.json   machine-readable index (skills, MCP servers, commands)
 *
 * `portaplug run --target openai-compatible` then runs that bundle against the
 * endpoint with src/runtime/chat.js, which also starts the plugin's stdio MCP
 * servers and exposes their tools as function-calling tools.
 *
 * Evidence label: 'verified-plumbing'. The bundle build and the runtime loop
 * are covered by test/runtime.test.js, which drives a real MCP server and a
 * stub chat-completions endpoint through a full tool-call round trip. No real
 * model was run against this path, because no endpoint was available where
 * portaplug was built. That is weaker than the 'measured' label used for
 * Claude Code, which was checked with the host's own `claude plugin validate`
 * and by starting real sessions.
 */

import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { copyPluginTree, writeJson, writeText } from '../util/fsx.js';
import { reportEntry, surfaceVerdict } from '../util/report.js';

export const LABEL = 'OpenAI-compatible endpoint';
export const RUNNABLE = true;
export const ROOT_VAR = '${PORTAPLUG_ROOT}';

export const SUPPORT = {
  skills: {
    level: 'mapped',
    evidence: 'verified-plumbing',
    note: 'Skills are assembled into system.md as a progressive-disclosure index: each skill\'s name and description is listed, and the model is told to read the full SKILL.md on demand. Verified that the prompt carries every skill and reaches the endpoint; no real model was run, and whether a model follows the index depends on the model.',
  },
  commands: {
    level: 'mapped',
    evidence: 'verified-plumbing',
    note: 'Listed in system.md as invocable by name. There is no command registry in a plain chat loop, so the model treats them as instructions. Verified that they are listed in the prompt.',
  },
  agents: {
    level: 'lossy',
    evidence: 'verified-plumbing',
    note: 'Agent prompts are bundled and listed, but a plain chat loop has no subagent dispatch, so they cannot run as separate agents. Verified that they are written to the bundle; they cannot be executed as agents here.',
  },
  mcpServers: {
    level: 'mapped',
    evidence: 'verified-plumbing',
    note: 'stdio servers are started over the MCP stdio protocol and their tools are offered to the model as function-calling tools. Verified end to end against a real MCP server and a stub endpoint, including a full tool-call round trip. http servers are listed but not proxied, and OAuth-gated ones need credentials portaplug does not supply.',
  },
  hooks: {
    level: 'unsupported',
    evidence: 'verified-plumbing',
    note: 'A plain chat loop has no tool-event lifecycle to hook, so hooks.json is dropped. Verified that conversion drops and reports it.',
  },
  apps: {
    level: 'unsupported',
    evidence: 'verified-plumbing',
    note: 'No connector registry outside OpenAI products. Verified that conversion drops and reports the binding.',
  },
};

/** Assemble the system prompt from a plugin's skills and commands. */
export function buildSystemPrompt(plugin, { skillRoot = 'skills' } = {}) {
  const lines = [];
  lines.push(`# ${plugin.interface?.displayName || plugin.name}`);
  lines.push('');
  if (plugin.description) lines.push(plugin.description, '');
  lines.push(
    'You have the capabilities below, loaded from a plugin. Each skill lists when to use it.',
    'Read a skill\'s full instructions from the file path given before acting on it.',
    '',
    '## Skills',
    '',
  );
  for (const s of plugin.skills) {
    const desc = (s.description || '').replace(/\s+/g, ' ').trim();
    lines.push(`### ${s.id}`);
    lines.push(`File: ${skillRoot}/${s.id}/SKILL.md`);
    if (desc) lines.push(`When to use: ${desc}`);
    lines.push('');
  }
  if (plugin.commands.length) {
    lines.push('## Commands', '');
    for (const c of plugin.commands) {
      lines.push(`- \`${c.id}\`${c.description ? `: ${c.description}` : ''}`);
    }
    lines.push('');
  }
  if (plugin.mcp.servers.length) {
    lines.push('## Tool servers', '');
    for (const s of plugin.mcp.servers) {
      lines.push(`- ${s.name} (${s.transport})`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function convert(plugin, outDir, { clean = true } = {}) {
  const loss = [];
  if (clean && existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  for (const s of plugin.skills) {
    copyPluginTree(s.dir, join(outDir, 'skills', s.id));
  }
  for (const a of plugin.agents) {
    writeText(join(outDir, 'agents', `${a.id}.md`), readFileSync(a.path, 'utf8'));
  }
  for (const c of plugin.commands) {
    writeText(join(outDir, 'commands', `${c.id}.md`), readFileSync(c.path, 'utf8'));
  }

  writeText(join(outDir, 'system.md'), buildSystemPrompt(plugin));

  const stdio = plugin.mcp.servers.filter((s) => s.transport === 'stdio');
  const remote = plugin.mcp.servers.filter((s) => s.transport !== 'stdio');

  writeJson(join(outDir, 'portaplug.json'), {
    name: plugin.name,
    version: plugin.version,
    description: plugin.description,
    source: 'openai-plugin',
    systemPrompt: 'system.md',
    skills: plugin.skills.map((s) => ({ id: s.id, description: s.description, path: `skills/${s.id}/SKILL.md` })),
    commands: plugin.commands.map((c) => ({ id: c.id, description: c.description })),
    agents: plugin.agents.map((a) => ({ id: a.id, description: a.description })),
    mcpServers: plugin.mcp.servers.map((s) => ({
      name: s.name,
      transport: s.transport,
      command: s.command,
      args: s.args,
      env: s.env,
      cwd: s.cwd,
      url: s.url,
      requiresAuth: Boolean(s.oauthResource),
    })),
  });

  if (stdio.length) {
    loss.push(reportEntry('mcpServers', `${stdio.length} stdio server(s) will be started and their tools offered to the model`));
  }
  for (const s of remote) {
    loss.push(reportEntry('mcpServers', `server "${s.name}" is ${s.transport}; portaplug lists it but does not proxy remote servers${s.oauthResource ? ', and it requires OAuth credentials portaplug does not supply' : ''}`, { lossy: true }));
  }
  if (plugin.agents.length) {
    loss.push(reportEntry('agents', `${plugin.agents.length} agent prompt(s) bundled but not dispatchable: a plain chat loop has no subagents`, { lossy: true }));
  }
  if (plugin.hooks.count) {
    loss.push(reportEntry('hooks', `dropped ${plugin.hooks.count} hook handler(s): no tool-event lifecycle in a plain chat loop`, { lossy: true }));
  }
  for (const app of plugin.apps.apps) {
    loss.push(reportEntry('apps', `dropped "${app.name}": no connector registry outside OpenAI products`, { lossy: true }));
  }

  return { outDir, manifest: null, loss, verdict: surfaceVerdict(plugin, SUPPORT) };
}

export function runCommand(outDir) {
  return ['portaplug', 'run', outDir, '--target', 'openai-compatible'];
}
