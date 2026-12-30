# dsh-ondemand-tools

> 最后更新：2026-12-30

DeepSeek Harness（DSH）**工具按需加载独立插件**：核心工具常驻，其余工具按来源包/组折叠到 `tool_search` 后面按需检索调用，避免上百个工具的参数声明每轮挤满系统提示词。可单独安装使用，也可与多 Agent 插件 `dsh-agent-pro`（设置页显示名「智能体Pro」）联动。


## 功能

- **按需检索（`tool_search`）与 PTC 直调**：核心工具与经验库工具常驻声明；其余工具按组折叠。surface 模式下模型在 `run_code` 里直接 `await tools.<名字>(参数)` 调用（PTC 程序化工具调用，无需先点亮加载）。找不到工具时先 `tool_search` 查（query/names/group/无参数看全表），提示与工具描述里都明确写了别直接说没有或手写脚本硬凑。
- **按来源包自动分组合并**：未命中预设组的工具按所属 npm 包归入 `pkg:<包名>` 组，同包不同前缀合成一行、跨包同前缀不串组、标签不重复；动态 MCP 工具归入「MCP 工具（动态）」。
- **新装插件即时入组**：扩展自己的「重新读取」、主插件「工具加载」页刷新与 `/state` 接口都会先同步重算再返回结果，新装插件打开或刷新面板即可见到，无需重启。
- **surface 接缝（默认）**：只过滤系统提示词里的 `tools:sdk` 声明段，不动宿主工具注册表；被折叠的工具仍然可以直接在 `run_code` 里 `await tools.<名字>(参数)` 执行。
- **声明恒定但不隐形**：surface 模式下 `tools:sdk` 恒定保留 **常驻组声明（默认核心 + 经验库）+ `tool_search`**，提示段也是不含组表的常量文本，不随 agent、预设或加载分组变化。DSH 会把变化后的系统提示词追加成新的 system 消息并保留到压缩，因此只有恒定输出才不会让历史越滚越大；旧会话里已经追加的 system 消息不会因换插件而删除，需新开会话或压缩后才会看到降幅。1.2.0 曾只声明 `tool_search`，模型看不到核心/经验工具的参数表，容易绕路或猜参数；1.3.0 恢复常驻组声明，其余工具仍按需用 `tool_search` 查（更短的声明换来更少的缺工具/错参）。
- **DSH 0.2 / 0.3 / 0.4 兼容**：支持范围 `0.2.0-rc.1` 至 `0.4.x`。0.2.x 走旧 `tools.view()` 接口（保留 `restrict` 可用）；0.3 / 0.4 必须用 surface，旧配置里的 `restrict` 会自动迁移为 `surface` 并写回配置，避免全量 `tools:sdk` 声明重新挤进系统提示词。同时兼容 `interface ToolArgsMap` 旧格式与 0.4 的 `Available `run_code` tool` 块格式；`dropOutputTypes` 把返回值类型折叠为 `Promise<any>`，参数表逐字节保留。
- **技能目录增量**：`dsh-tool-skill` 目录变化时只下发差异。
- **零运行时 npm 依赖**：纯 Node 内置模块实现，配置只写本机 JSON 文件。

## 安装

- **桌面端**：在「设置 → 插件管理」里填 GitHub 仓库地址 `https://github.com/Raysnows/dsh-ondemand-tools`，或直接填 npm 包名 `dsh-ondemand-tools`，也可用 Release 预打包附件 `https://github.com/Raysnows/dsh-ondemand-tools/releases/download/v1.3.0/dsh-ondemand-tools-1.3.0.tgz`（下载 `.tgz` 后本地安装）。
- **CLI profile（如 `web`）**：`dsh plugin --profile web add https://github.com/Raysnows/dsh-ondemand-tools` 或 `dsh plugin --profile web add dsh-ondemand-tools`，也可用 `dsh plugin --profile web add https://github.com/Raysnows/dsh-ondemand-tools/releases/download/v1.3.0/dsh-ondemand-tools-1.3.0.tgz`（纯 JavaScript 无需编译）。

## 配置

- 界面入口：宿主「设置 → 工具按需加载」（本插件自带的独立设置页）。
- 配置文件：`$DSH_HOME/dsh-ondemand-tools.json`（`$DSH_HOME` 默认 `~/.dsh`）。
  - **平滑迁移**：首次启动若没有新配置文件，会依次尝试从同目录的 `dsh-toolgate.json`（早期过渡配置）或 `agi-toolgate.json`（主插件旧内置版配置）**一次性完整继承**；旧文件原样保留，之后只读写 `dsh-ondemand-tools.json`。
- 常用字段：`enabled`（总开关，默认 true）、`seam`（`surface` 默认 / `restrict`；0.3/0.4 宿主强制 surface）、`residentGroups`（默认 `['core', 'experience']`；surface 下这些组会恒定写进工具声明）、`presetGroups`（默认 `yuansheng: []`）、`dropOutputTypes`（默认 true）、`diag`（诊断开关，默认 false）。

## 与 `dsh-agent-pro`（智能体Pro）的关系

- 本插件**完全独立**：单独安装时门控、`tool_search` 工具、HTTP 接口和设置页都能独立工作，不 import、不查找主插件的任何模块或服务。
- **单向联动**（AGI 主插件 → 本扩展）：
  - 本插件启动时通过 `ctx.provide('dshOndemandTools', api)` 暴露 `{ panelState, setConfig, setGroup, version, ... }`；
  - 装了 `dsh-agent-pro`（v0.5.0+，设置页显示名「智能体Pro」）时，它的「设置 → 智能体Pro → 工具加载」页直接调用该服务显示并修改同一份状态与配置，并提供一键安装入口（包名/本地路径/git 地址）；
  - 主插件检测不到服务时只显示下载/安装引导，绝不自己另挂门控；扩展卸载后主插件页立即回到引导。

## 测试与发布

```bash
npm test    # node tests/run-all.mjs
npm pack --dry-run
```

## 许可

MIT，见 [LICENSE](LICENSE)。
