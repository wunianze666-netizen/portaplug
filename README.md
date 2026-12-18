# portaplug

Run OpenAI plugins on agents that aren't ChatGPT.

![portaplug running an official OpenAI plugin on Claude Code](docs/demo.gif)

OpenAI retired every custom GPT on 2026-12-11 and moved everyone to a new plugin
format. The only export is a personal ZIP from the web UI, which never receives
updates again. The format itself is just files — manifest, skills, MCP config —
but until now nothing ran those files anywhere except OpenAI's own products.

```bash
npx github:wunianze666-netizen/portaplug run openai/notion
```

That clones the official plugin repository, converts the plugin, and starts
Claude Code with it loaded. No SDK, no account, no code to write, nothing in
your project to refactor.

[English](README.md) · [简体中文](README.zh-CN.md)

## Install

```bash
npm install -g github:wunianze666-netizen/portaplug
```

Not yet published to the npm registry, so install from GitHub (or use the `npx`
line above, which needs no install). Needs Node 18+. To *run* a plugin you also need the host you are targeting
(for example [Claude Code](https://claude.com/claude-code)); to *convert* one
you need nothing else.

## What it does

Three commands.

```bash
# run — convert a plugin and start a host with it loaded
portaplug run openai/figma
portaplug run ./my-plugin -p "which skills do you have?"

# convert — translate into a host's native format, and say what was lost
portaplug convert openai/stripe --target claude-code --out ./stripe
portaplug convert ./my-plugin --all-targets

# rescue — turn an exported ZIP into plain files you own
portaplug rescue ~/Downloads/my-plugin.zip
```

Plus `portaplug inspect <plugin>` to see what is inside one, and
`portaplug targets` for the full support matrix.

### Rescue

`rescue` takes the personal plugin ZIP you downloaded, or a migrated plugin, and
writes a directory you own: the plugin in the open format, a `MANIFEST.md`
inventory of everything found, and native conversions for the hosts you use. If
the export has no manifest at all, portaplug rebuilds one from the loose skill
files.

It reads only files you already have. It does not contact OpenAI and needs no
account. It also cannot recover what was never exported: a custom GPT's actions,
its selected model, and its sharing settings were not in the export, and no tool
can bring those back.

## Measured results

The [benchmark report](docs/BENCHMARK.md) and [raw data](docs/benchmark.json)
record the 2026-12-18 run on 65 official [openai/plugins](https://github.com/openai/plugins)
plugins at commit `9eb71b6`, using Claude Code 2.1.332 for host checks.

| Check | Result |
| --- | --- |
| Parsed by portaplug | 65/65 |
| Converted for Claude Code, Codex, Cursor, OpenCode and OpenAI-compatible | 65/65 per target |
| Claude Code validation and strict validation | 65/65 each |
| Claude Code validator inventory matched declarations | 65/65 |
| Expected skill names visible in real Claude Code sessions | 8/8 sampled plugins, 134/134 skill names |

The validator inventory covers 561 skills, 42 commands, 9 agents and 34 MCP
server configurations. The real-session probe checked expected names in model
responses. Skill behavior, MCP calls and hook execution were outside its scope.
The corpus declares one hook, whose loading was also unverified. Host checks
covered Claude Code only.

The corpus declares 73 app or connector bindings across 34 plugins. These
bindings are unavailable in Claude Code, Cursor, OpenCode and the
OpenAI-compatible runner.

### Per-host support

- `measured` = verified here with the host's own tooling
- `plumbing` = portaplug's own code path is tested end to end against a real
  MCP server and a stub endpoint, but **no real model ran it here**, because no
  endpoint was available in the environment this was built in
- `reported` = from the host's documentation, not verified here, because the
  host is not installed in that environment

| surface | claude-code | codex | cursor | opencode | openai-compatible |
| --- | --- | --- | --- | --- | --- |
| skills | native <sub>measured</sub> | native <sub>reported</sub> | lossy <sub>reported</sub> | native <sub>reported</sub> | mapped <sub>plumbing</sub> |
| commands | native <sub>measured</sub> | native <sub>reported</sub> | lossy <sub>reported</sub> | mapped <sub>reported</sub> | mapped <sub>plumbing</sub> |
| agents | mapped <sub>measured</sub> | native <sub>reported</sub> | lossy <sub>reported</sub> | mapped <sub>reported</sub> | lossy <sub>plumbing</sub> |
| mcpServers | mapped <sub>measured</sub> | native <sub>reported</sub> | mapped <sub>reported</sub> | mapped <sub>reported</sub> | mapped <sub>plumbing</sub> |
| hooks | mapped <sub>unverified</sub> | native <sub>reported</sub> | dropped <sub>reported</sub> | dropped <sub>reported</sub> | dropped <sub>plumbing</sub> |
| apps | dropped <sub>measured</sub> | native <sub>reported</sub> | dropped <sub>reported</sub> | dropped <sub>reported</sub> | dropped <sub>plumbing</sub> |

- **native** — transfers as-is
- **mapped** — rewritten into the host's native shape, same behaviour
- **lossy** — part transfers, detail is lost
- **dropped** — the host has nowhere to put it, so portaplug drops it and says so

Only `claude-code` and `openai-compatible` can be executed by `portaplug run`.
The others are conversion targets: portaplug writes files in their documented
format, but no host loaded them here, so nothing about them is claimed as
measured.

## What does not transfer

Be clear about the ceiling:

- **Connector bindings (`.app.json`) require the OpenAI registry.** They point at an
  OpenAI-hosted app or connector by id — the corpus holds 73 of them, mostly
  `asdk_app_*` and `connector_*` — and no host outside OpenAI products has that
  registry. A skill that
  calls such a connector's tools will find them missing. portaplug drops the
  binding and reports it per plugin instead of failing quietly.
- **Hosted MCP servers still need their own auth.** Most official plugins point
  at a remote server behind OAuth (`mcp.notion.com`, `mcp.linear.app`). The
  config transfers; you sign in on the host. portaplug does not mint, store, or
  work around credentials, and does not bypass any paywall.
- **Cursor has no plugin container.** Skills become `.cursor/rules/*.mdc`, which
  is context rather than an invocable skill with a namespace.
- **OpenCode hooks need code.** OpenCode hooks are JS/TS plugin callbacks, so a
  declarative `hooks.json` cannot be expressed as data; portaplug drops it and
  reports it.

## How conversion works

The two formats are closer than they look. Both keep skills as
`<name>/SKILL.md` with YAML frontmatter, both use standard MCP server config,
and hooks share the same event/matcher shape. Most of a conversion is therefore
a verbatim copy, which is why so little is lost. The real work is in the gaps:

- **Nested skills.** Claude Code scans `skills/` one level deep. Codex plugins
  nest deeper (`skills/build-report/report-to-pdf/SKILL.md`), and those skills
  are invisible to the default scan. portaplug declares each deep directory
  explicitly in the manifest. Measured effect: data-analytics 15 → 18 skills,
  zoom 27 → 53.
- **Plugin-relative paths.** A Codex stdio server runs `./mcp/server.cjs` with
  `cwd: "."`. Copied verbatim, that launches nothing. portaplug rebases those
  onto `${CLAUDE_PLUGIN_ROOT}`, and does the same for hook script paths.
- **Missing frontmatter.** 6 agents and 10 commands in the corpus ship with no
  frontmatter. They load, but fail `--strict`. portaplug derives a description
  from the file's first heading or paragraph.

Each adjustment is printed per plugin, split into what was rewritten to keep
behaviour and what was genuinely lost.

## Reproduce the numbers

```bash
git clone https://github.com/wunianze666-netizen/portaplug
cd portaplug && npm install
npm run bench                 # clones openai/plugins, writes docs/BENCHMARK.md
npm run bench -- --exec 8     # also starts real sessions (slow, calls a model)
npm test
```

The corpus is cloned at bench time into `~/.cache/portaplug` and is never
vendored into this repository: `openai/plugins` carries no LICENSE file, so its
content stays under its own terms and is not redistributed here.

## Scope

This is interoperability tooling for a published format. It reads plugin files
you already have and writes equivalent files for other hosts. It does not
bypass authentication, payment, or access controls, and it does not impersonate
any product. Where a surface genuinely requires OpenAI credentials, portaplug
says so and stops.

Plugin directories are untrusted input: manifest paths that escape the plugin
root are refused, and archives with absolute or `../` entries are rejected
before extraction.

## License

MIT
