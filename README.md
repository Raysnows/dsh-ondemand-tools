# dsh-ondemand-tools

> 最后更新：2026-12-25

DeepSeek Harness（DSH）**工具按需加载独立插件**（从「AGI 探索 2048」拆出的可选扩展）：核心工具常驻，其余工具按组交给 `tool_search` 按需检索/加载，避免上百个工具的参数声明每轮挤满系统提示词。

> 命名说明：npm 包名定为 **`dsh-ondemand-tools`**（npm 全局无 scope 名未占用、GitHub 同名仓库数为 0），避开已存在的 `@jidekaixin2dian/dsh-toolgate`（其 loader 行 id 也叫 `dsh-toolgate`）与近名包 `dsh-tool-gate`。所有内部标识（loader 行 id `dsh-ondemand-tools`、Cordis 服务 `dshOndemandTools`、设置页 id `dsh-ondemand-tools`、HTTP `/api/dsh-ondemand-tools/*`）同样独立唯一。

## 功能

- **按需加载（`tool_search`）**：核心工具（读写/命令/搜索等）永不隐藏；其余工具按组折叠，模型需要时调用 `tool_search` 查名字与参数。
- **surface 接缝（默认）**：只过滤系统提示词里的 `tools:sdk` 声明段，不动宿主工具注册表；被折叠的工具仍然可以直接在 `run_code` 里 `await tools.<名字>(参数)` 执行，工具表稳定。
- **DSH 0.3 / 0.4 双格式**：兼容 `interface ToolArgsMap` 旧格式与 0.4 的 `Available `run_code` tool` 块格式；`dropOutputTypes` 把返回值类型折叠为 `Promise<any>`，参数表逐字节保留。
- **技能目录增量**：`dsh-tool-skill` 目录变化时只下发差异。
- **零运行时 npm 依赖**：纯 Node 内置模块实现，配置只写本机 JSON 文件。

## 安装

- **桌面端**：在「设置 → 插件管理」里安装 npm 包 `dsh-ondemand-tools`、git 仓库地址或本地目录；本地路径也可通过桌面端内置命令运行时的 `dsh plugin --profile desktop add file:<扩展目录绝对路径>` 安装。
- **CLI profile（如 `web`）**：`dsh plugin --profile web add dsh-ondemand-tools`（`dsh plugin` 会把后面的参数转给该 profile 目录下的 pnpm）；本地源码安装写绝对路径 `file:/path/to/dsh-ondemand-tools`。

## 配置

- 界面入口：宿主「设置 → 工具按需加载」（本插件自带的独立设置页）。
- 配置文件：`$DSH_HOME/dsh-ondemand-tools.json`（`$DSH_HOME` 默认 `~/.dsh`）。
  - **平滑迁移**：首次启动若没有新配置文件，会依次尝试从同目录的 `dsh-toolgate.json`（早期过渡配置）或 `agi-toolgate.json`（主插件旧内置版配置）**一次性完整继承**；旧文件原样保留，之后只读写 `dsh-ondemand-tools.json`。
- 常用字段：`enabled`（总开关，默认 true）、`seam`（`surface` 默认 / `restrict`）、`residentGroups`（默认 `['core']`）、`presetGroups`（默认 `yuansheng: []`）、`dropOutputTypes`（默认 true）、`diag`（诊断开关，默认 false）。

## 与「AGI 探索 2048」的关系（单向联动）

- 本插件**完全独立**：单独安装时门控、`tool_search` 工具、HTTP 接口和设置页都能独立工作，不 import、不查找主插件的任何模块或服务。
- **单向联动**（AGI 主插件 → 本扩展）：
  - 本插件启动时通过 `ctx.provide('dshOndemandTools', api)` 暴露 `{ panelState, setConfig, setGroup, version, ... }`；
  - 装了 AGI 主插件（v0.5.0+）时，它的「设置 → AGI 探索 2048 → 工具加载」页直接调用该服务显示并修改同一份状态与配置，并提供一键安装入口（包名/本地路径/git 地址）；
  - 主插件检测不到服务时只显示下载/安装引导，绝不自己另挂门控；扩展卸载后主插件页立即回到引导。

## 测试与发布

```bash
npm test    # node tests/run-all.mjs
npm pack --dry-run
```

## 许可

MIT，见 [LICENSE](LICENSE)。
