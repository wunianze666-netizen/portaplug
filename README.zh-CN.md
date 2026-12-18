# portaplug

在 ChatGPT 以外的 agent 上运行 OpenAI 插件。

![portaplug 在 Claude Code 上运行官方 OpenAI 插件](docs/demo.gif)

OpenAI 在 2026-12-11 下线了全部自定义 GPT，并把所有人迁移到新的插件格式。唯一的导出方式
是从网页端下载一个个人 ZIP，而它此后不再收到任何更新。插件格式本身只是一堆文件——清单、
skills、MCP 配置——但在此之前，没有任何工具能在 OpenAI 自家产品之外运行这些文件。

```bash
npx github:wunianze666-netizen/portaplug run openai/notion
```

这条命令会克隆官方插件仓库、转换插件，并启动已加载该插件的 Claude Code。不需要 SDK、
不需要账号、不需要写代码，也不需要改动你项目里的任何东西。

[English](README.md) · [简体中文](README.zh-CN.md)

## 安装

```bash
npm install -g github:wunianze666-netizen/portaplug
```

尚未发布到 npm registry，所以请从 GitHub 安装（或直接用上面的 `npx`，无需安装）。
需要 Node 18+。若要**运行**插件，还需要目标宿主本身（例如
[Claude Code](https://claude.com/claude-code)）；若只是**转换**，则别无依赖。

## 功能

三个命令。

```bash
# run —— 转换插件并启动已加载它的宿主
portaplug run openai/figma
portaplug run ./my-plugin -p "你有哪些 skills？"

# convert —— 转换成宿主的原生格式，并说明丢失了什么
portaplug convert openai/stripe --target claude-code --out ./stripe
portaplug convert ./my-plugin --all-targets

# rescue —— 把导出的 ZIP 变成你自己拥有的纯文件
portaplug rescue ~/Downloads/my-plugin.zip
```

另外还有 `portaplug inspect <plugin>` 查看插件内部结构，以及 `portaplug targets`
查看完整的支持矩阵。

### rescue（取回你的成果）

`rescue` 接收你下载的个人插件 ZIP，或一个已迁移的插件，然后写出一个属于你自己的目录：
开放格式的插件本体、一份记录所有发现内容的 `MANIFEST.md` 清单，以及面向你所用宿主的
原生转换结果。如果导出文件里根本没有清单，portaplug 会从零散的 skill 文件重建一个。

它只读取你已经拥有的文件，不会联系 OpenAI，也不需要账号。同样，它无法恢复从未被导出的
东西：自定义 GPT 的 actions、所选模型和共享设置都不在导出内容里，任何工具都无法找回。

## 实测结果

由 `npm run bench` 生成：该脚本会克隆
[openai/plugins](https://github.com/openai/plugins) 并让整个语料库跑一遍 portaplug。
下列数字来自那次运行，不是手写的。完整表格与逐插件明细见
[docs/BENCHMARK.md](docs/BENCHMARK.md)。

语料库：65 个官方插件，commit `9eb71b6`，2026-12-18。宿主：Claude Code 2.1.332。

| 检查项 | 结果 | |
| --- | --- | --- |
| portaplug 成功解析 | 65/65 | 100% |
| 成功转换 | 65/65 | 100% |
| 通过 `claude plugin validate` | 65/65 | 100% |
| 通过 `claude plugin validate --strict` | 65/65 | 100% |
| 宿主加载了全部声明的 surface | 65/65 | 100% |

`validate` 是 Claude Code 自己的判定，不是 portaplug 的自我声明。最后一行把宿主实际
加载的清单与每个插件声明的内容逐项比对：561 个 skills、42 个 commands、9 个 agents
和 34 个 MCP server，全部对得上。

**但通过校验不等于真的能跑**，所以基准测试还会启动真实的 Claude Code 会话，让模型说出
自己拥有哪些 skills：

| 执行探针 | 结果 |
| --- | --- |
| 抽样插件数 | 8 |
| 全部 skills 在会话中可用 | 8/8 |

覆盖 adobe、build-web-data-visualization、codex-security、expo、
life-science-research、openai-ads-conversions、remotion 和 superpowers
共 134 个 skills，且全部在第一次尝试即通过。复现命令：`npm run bench -- --exec 8`。

会话依赖模型回答提示词，因此探针最多重试三次并记录尝试次数。重试只能排除偶发失败，
不可能凭空造出 skill——因为判定依据是会话输出里宿主自己的 `<plugin>:<skill>` 名称。
此前有一次运行确实记录了 superpowers 的假性 0/14：`claude --plugin-dir <不存在的目录>`
会以 0 退出且什么都不加载，于是被清理掉的工作目录被读成了「没有 skill 可用」。
现在基准测试会拒绝报告自己无法测量的结果。

### 各宿主支持情况

- `measured`（实测）= 用宿主自带工具在本地验证过
- `plumbing`（链路）= portaplug 自身的代码路径已用真实 MCP server 加桩端点做过端到端
  测试，但**没有真实模型跑过**，因为构建环境中没有可用的模型端点
- `reported`（文档）= 来自宿主官方文档，未在此验证，因为构建环境中没有安装该宿主

| surface | claude-code | codex | cursor | opencode | openai-compatible |
| --- | --- | --- | --- | --- | --- |
| skills | native <sub>实测</sub> | native <sub>文档</sub> | lossy <sub>文档</sub> | native <sub>文档</sub> | mapped <sub>链路</sub> |
| commands | native <sub>实测</sub> | native <sub>文档</sub> | lossy <sub>文档</sub> | mapped <sub>文档</sub> | mapped <sub>链路</sub> |
| agents | mapped <sub>实测</sub> | native <sub>文档</sub> | lossy <sub>文档</sub> | mapped <sub>文档</sub> | lossy <sub>链路</sub> |
| mcpServers | mapped <sub>实测</sub> | native <sub>文档</sub> | mapped <sub>文档</sub> | mapped <sub>文档</sub> | mapped <sub>链路</sub> |
| hooks | mapped <sub>实测</sub> | native <sub>文档</sub> | dropped <sub>文档</sub> | dropped <sub>文档</sub> | dropped <sub>链路</sub> |
| apps | dropped <sub>实测</sub> | native <sub>文档</sub> | dropped <sub>文档</sub> | dropped <sub>文档</sub> | dropped <sub>链路</sub> |

- **native** —— 原样迁移
- **mapped** —— 改写成宿主的原生形态，行为不变
- **lossy** —— 部分迁移，细节有损失
- **dropped** —— 宿主没有对应位置，portaplug 丢弃并明确报告

只有 `claude-code` 和 `openai-compatible` 可以被 `portaplug run` 执行。其余是转换目标：
portaplug 会按它们的文档格式写出文件，但本地没有宿主加载过，因此不把它们标为实测。

## 哪些东西迁移不了

把上限说清楚：

- **连接器绑定（`.app.json`）永远无法迁移。** 它通过 id 指向 OpenAI 托管的应用或连接器
  （语料库中共 73 个，主要是 `asdk_app_*` 和 `connector_*`），而 OpenAI 产品之外
  没有任何宿主拥有该注册表。
  调用这些连接器工具的 skill 会发现工具不存在。portaplug 丢弃该绑定并逐插件报告，
  而不是默默失败。
- **托管的 MCP server 仍需各自鉴权。** 多数官方插件指向 OAuth 之后的远程服务器
  （`mcp.notion.com`、`mcp.linear.app`）。配置会迁移，但需要你在宿主上自行登录。
  portaplug 不生成、不存储、也不绕过任何凭据，更不会绕过付费墙。
- **Cursor 没有插件容器。** skills 会变成 `.cursor/rules/*.mdc`，那是上下文，而不是
  带命名空间、可被调用的 skill。
- **OpenCode 的 hooks 需要代码。** OpenCode 的 hook 是 JS/TS 插件回调，声明式的
  `hooks.json` 无法用纯数据表达；portaplug 丢弃并报告。

## 转换是怎么做的

两种格式比看上去更接近。双方都把 skill 存为带 YAML frontmatter 的 `<name>/SKILL.md`，
都使用标准 MCP server 配置，hooks 也共享同样的 event/matcher 结构。因此转换的大部分
工作就是逐字节复制——这正是损失极少的原因。真正的难点在于那些缝隙：

- **嵌套 skills。** Claude Code 只扫描 `skills/` 一层。Codex 插件会嵌套更深
  （`skills/build-report/report-to-pdf/SKILL.md`），这些 skill 对默认扫描不可见。
  portaplug 在清单中显式声明每个深层目录。实测效果：data-analytics 15 → 18 个 skills，
  zoom 27 → 53。
- **插件相对路径。** Codex 的 stdio server 会以 `cwd: "."` 运行 `./mcp/server.cjs`。
  原样复制则什么都启动不了。portaplug 把这些路径重定位到 `${CLAUDE_PLUGIN_ROOT}`，
  对 hook 脚本路径同样处理。
- **缺失的 frontmatter。** 语料库中有 6 个 agents 和 10 个 commands 完全没有
  frontmatter。它们能加载，但过不了 `--strict`。portaplug 从文件的首个标题或段落
  推导出 description。

每一处调整都会按插件打印出来，并区分「为保持行为而改写」和「确实丢失」两类。

## 复现这些数字

```bash
git clone https://github.com/wunianze666-netizen/portaplug
cd portaplug && npm install
npm run bench                 # 克隆 openai/plugins，写出 docs/BENCHMARK.md
npm run bench -- --exec 8     # 额外启动真实会话（较慢，会调用模型）
npm test
```

语料库在跑基准测试时才克隆到 `~/.cache/portaplug`，绝不内置进本仓库：
`openai/plugins` 没有 LICENSE 文件，因此其内容仍受其自身条款约束，不在此再分发。

## 边界

这是面向一种公开格式的互操作工具。它读取你已经拥有的插件文件，并为其他宿主写出等价
文件。它不绕过认证、付费或访问控制，也不冒充任何产品。凡是确实需要 OpenAI 凭据的
surface，portaplug 会直接说明并停止。

插件目录被视为不可信输入：逃逸出插件根目录的清单路径会被拒绝，含绝对路径或 `../`
条目的压缩包会在解压前被拒绝。

## 许可证

MIT
