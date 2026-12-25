# dsh-toolgate

> 最后更新：2026-12-25

DeepSeek Harness（DSH）**工具按需加载独立插件**（从「AGI 探索 2048」拆出的可选扩展）：核心工具常驻，其余工具按组交给 `tool_search` 按需检索/加载，避免上百个工具的参数声明每轮挤满系统提示词。

## 功能

- **按需加载（`tool_search`）**：核心工具（读写/命令/搜索等）永不隐藏；其余工具按组折叠，模型需要时调用 `tool_search` 查名字与参数。
- **surface 接缝（默认）**：只过滤系统提示词里的 `tools:sdk` 声明段，不动宿主工具注册表；被折叠的工具仍然可以直接在 `run_code` 里 `await tools.<名字>(参数)` 执行，工具表稳定，不反复作废前缀缓存。
- **DSH 0.3 / 0.4 双格式**：兼容 `interface ToolArgsMap` 旧格式与 0.4 的 `Available `run_code` tool` 块格式；`dropOutputTypes` 会把返回值类型折叠为 `Promise<any>`，参数表逐字节保留。
- **技能目录增量**：`dsh-tool-skill` 目录变化时只下发差异，减少每轮技能目录重发。
- **零运行时 npm 依赖**：纯 Node 内置模块实现，配置只写本机 JSON 文件，不碰 profile 配置。

## 安装

- **桌面端**：在「设置 → 插件管理」里安装 npm 包 `dsh-toolgate`、git 仓库地址或本地目录；也可以使用桌面端内置命令运行时执行 `dsh plugin --profile desktop add dsh-toolgate`（普通 npm CLI 不接受操作 `desktop` profile）。
- **CLI profile（如 `web`）**：`dsh plugin --profile web add dsh-toolgate`（`dsh plugin` 会把后面的参数转给该 profile 目录下的 pnpm）；本地源码安装用绝对路径 `file:/path/to/dsh-toolgate`。
- 安装后重启桌面端（或等宿主加载器热挂载完成）。

## 配置

- 界面入口：宿主「设置 → 工具按需加载」（本插件自带的独立设置页）。
- 配置文件：`$DSH_HOME/dsh-toolgate.json`（`$DSH_HOME` 默认 `~/.dsh`）。
  - **平滑迁移**：如果从「AGI 探索 2048」旧内置版升级而来，首次启动发现还没有 `dsh-toolgate.json`、但同目录有旧的 `agi-toolgate.json`，会**一次性完整继承**旧配置到新文件；旧文件原样保留不删，之后只读写 `dsh-toolgate.json`。
- 常用字段：`enabled`（总开关，默认 true）、`seam`（`surface` 默认 / `restrict`）、`residentGroups`（常驻组，默认 `['core']`）、`presetGroups`（按模式额外常驻的组，默认 `yuansheng: []`）、`dropOutputTypes`（去掉返回值类型，默认 true）、`diag`（诊断开关，默认 false）。

## 与「AGI 探索 2048」的关系（单向联动）

- 本插件**完全独立**：单独安装时自己的门控、`tool_search` 工具、HTTP 状态接口和设置页都能独立工作，不 import、不查找主插件的任何模块或服务。
- **单向联动**（AGI 主插件 → 本扩展）：
  - 本插件启动时通过 `ctx.provide('dshToolgate', api)` 暴露 `{ panelState, setConfig, setGroup, version, ... }`；
  - 装了 AGI 主插件（v0.5.0+）时，它的「设置 → AGI 探索 2048 → 工具加载」页会直接调用这个服务显示并修改**同一份门控状态与配置**，并提供一键安装入口；
  - 主插件检测不到本扩展服务时只显示下载/安装引导，不会自己偷偷挂载一份门控，因此永远不会出现两份门控互相抢钩子的「让位/双跑」问题。

## 测试与发布

```bash
npm test    # node tests/run-all.mjs：跑 tests/ 下全部回归测试
npm pack --dry-run
```

## 许可

MIT，见 [LICENSE](LICENSE)。
