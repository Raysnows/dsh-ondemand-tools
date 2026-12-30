# 更新记录（dsh-ondemand-tools）

> 最后更新：2026-12-30

## 1.3.0（2026-12-30）

- **强化按需加载下的工具使用（用户反馈「按需加载隐藏工具会影响模型使用工具」）**：
  - surface 模式下 `tools:sdk` 不再只声明 `tool_search`，改为恒定声明**常驻组（默认 `core` + `experience`）+ `tool_search`**；核心工具的读写/命令/文件等参数表重新对模型可见，经验库 4 个工具也直接声明（之前被藏在 `agi` 组里模型几乎不主动写经验）。仍是常量输出（不随 agent／预设／已加载分组变化），不会触发 1.2.0 修掉的系统提示词追加膨胀；比全量声明小得多，其余插件工具继续按需检索。
  - 新增「经验库」分组（`experience_` 前缀，共 4 个 `experience_*` 工具），从「智能体Pro」组里独立出来；cfgVersion 14 迁移给旧配置补组并把 `experience` 加入 `residentGroups`。
  - 常驻提示与 `tool_search` 工具描述/输出强化：明确「需要能力却没看到工具时先 `tool_search`（query/names/group/不带参数看全表），别直接说没有或手写脚本硬凑；搜不到换词/看全表，连续两次查不到再认为没有；参数不确定先看 schema」；`tool_search` 结果末尾附调用方式提示（`await tools.<名字>(参数)`，不用 `tool_call`）。
  - 测试：`prompt-stability.mjs` 断言恒定声明=核心+经验库+tool_search、两个预设/未建 state/加载分组变化下逐字节一致、仍明显小于全量；`toolgate-cost.mjs` / `toolgate-dsh03.mjs` 更新 cfgVersion 14 / 经验库分组 / 首轮声明断言；`node tests/run-all.mjs` 20 PASS / 0 FAIL。

## 1.2.0（2026-12-26）

- **修复系统提示词仍会持续膨胀**：重启后工具定义只有约 1.2K，但系统提示词仍约 65.9K。原因是 DSH 会把变化后的系统提示词作为新的 system 消息追加进会话历史，压缩前旧消息一直保留；旧实现按 agent / 会话的已加载分组改写 `tools:sdk` 与提示段，同一会话里不同 agent 预设或加载状态交替时，历史里会累积多份 24K token 级别的大声明。
- surface 模式下 `tools:sdk` 现在恒定只保留 `tool_search` 一条声明（宿主未声明它时回退到常驻核心工具），提示段改为不含组表的常量文本；不依赖 `states`，热重载后的首次装配、未创建 state 的会话、不同 agent / 预设、加载/卸载分组以及重复装配都得到逐字节一致的输出，不再触发大小交替的系统消息追加。装配时仍会补装 state 供设置页面板显示。
- **注意**：旧版本已经写进会话历史的 system 消息不会因更新插件或重启而删除；更新并重启后请**新开一个会话**（或压缩当前会话）才能看到完整降幅。
- **兼容 DSH 0.2.x / 0.3.x / 0.4.x**：`engines.dsh` 放宽为 `>=0.2.0-rc.1 <0.5.0-0`。0.2.x 走旧 `tools.view()`，0.3/0.4 走 `visible()/schemas()`；SDK 渲染器按 `tool-registry-ptc` → `tool-executor-ptc` → `dsh-tools` 顺序探测。
- **修复 0.3/0.4 上插件未生效、上下文暴涨**：PTC 根注册表不认 `tools.restrict`，旧默认/旧配置 `seam: restrict` 会让全量工具声明留在系统提示词。默认改为 `surface`；启动时若宿主只有 `visible()`/`schemas()` 而无 0.2 的 `view()`，自动把旧配置迁移为 `surface` 并写回，`setConfig` 也拒绝再切回 `restrict`。0.2.x 保持原配置不动。
- **修复设置页「加载」按钮反复跳**：面板与 `setGroup` 共用 `panelLiveState()`（优先非让位状态），切换同时同步同会话所有派生 agent；分组排序不再按已加载置顶；前端加单请求并发锁、禁用态和过期响应屏蔽。
- 新增 `tests/panel-regression.mjs`、`tests/dsh02-compat.mjs`、`tests/prompt-stability.mjs`（用真实 0.4 fixture、120 个工具验证恒定输出）；热重载测试同步更新为常量提示语义，全量 20 套测试通过。
- 1.1.0 与 1.2.0 都只在本地验证过、没有发布；两版内容合并为 1.2.0 首次发布。

**参考文献**
- DeepSeek Harness 系统提示词包说明（`@deepseek-ai/dsh-system-prompt`）— https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/system-prompt/README.md
- [PTC] Avoid re-appending the entire tools:sdk on small tool changes — https://github.com/deepseek-ai/deepseek-harness/discussions/15489

## 2026-12-25 跟随主插件改名

- 主插件定名 `dsh-agent-pro`，设置页显示名改为「智能体Pro」：扩展的来源索引 `tool_`/`experience_`/`dialectic_`/`jargon_`/`team_` 改认 `dsh-agent-pro`，默认 `agi` 组显示名改为「智能体Pro」，旧配置里的「AGI 探索」组名启动时自动迁移；README、设置页提示同步新名。
## 1.0.0（2026-12-25，定稿命名）

- **正式定名 `dsh-ondemand-tools`**：原名候选 `dsh-toolgate` 经核查虽 npm 裸名未注册，但会与 `@jidekaixin2dian/dsh-toolgate` 的 loader 行 `id: dsh-toolgate` 硬撞，且易与同类包 `dsh-tool-gate` 混淆。故包名、仓库目录、loader 行 `id`、插件 `name`、服务名 `dshOndemandTools`、HTTP `/api/dsh-ondemand-tools/*`、设置页 id、配置文件 `dsh-ondemand-tools.json` 全部统一为 `dsh-ondemand-tools` 命名空间。
- 修复设置页报 `Unexpected token 'o', "not found" is not valid JSON`：此前 `index.js` 用外层 `ctx.get('webServer')` 注册 HTTP 路由，宿主 `webServer` 在隔离作用域下外层 `get` 返回 `null` 导致路由没注册、请求落到 404 `not found`；现改为主插件同款 `ctx.inject(['webServer'], webCtx => ctx.effect(...))` 注册 `/state`、`/act`。前端改为先读文本再 `JSON.parse`，失败时显示 HTTP 状态与原文摘要而非裸 JSON 语法错误。
- 修复设置页分组出现大量同名重复行（如十几个 `dsh-free-search` 各 1 个工具）与 `未登记来源：mcp`：旧逻辑对未命中配置组的工具按工具名第一个 `_` 前缀切小桶（`auto:multi` / `auto:alpha`…），再用包名当标签导致多行同名甚至跨包混装。现改为**未命中命名组的工具优先按真实来源包归入 `pkg:<包名>`**（同包不同前缀合并为一组、跨包同前缀不串组），标签用唯一包名；找不到来源包的 `mcp` 工具归入 `MCP 工具（动态）`、其余归入 `其他 · <前缀>`，与 npm 包名字符集隔离保证标签永不重名。
- 新装插件及时入组与来源识别加固：
  - 新增 `gate.refresh()` / `api.refresh()`，`/state`、`act?op=toolstate` 和主插件 `toolstate` 联动都先同步 `resync` 再返回面板数据，打开设置页或点「重新读取 / 刷新」立即并入新装插件工具，不必等 10 秒心跳；
  - `scanToolSources` 缓存缩短为 30 秒且按工具名集合 key 失效（新工具一出现立刻重扫），跟随符号链接并用 `realpath` 去重；向上收集祖先 `node_modules` 并覆盖 pnpm `.pnpm` 虚拟商店中的插件目录，兼容 `pnpm add file:...` 非提升布局；强证据（`.register({ name: '...' })`）优先于普通 `name:` 字面量，排除 `tests`/`fixtures`；
  - 门控内部读取工具服务改用 `toolsSvc()`（`ctx.get('tools')` 优先），避免宿主 Cordis 隔离/影子上下文下 `ctx.tools` 属性解析报 `in inactive context` 导致 `resync` 失败。
- 新增 `tests/group-by-package.mjs` 单元测试（同包多前缀合并、标签唯一、`refresh` 即时并入）；另在主仓库新增 `tools/test-live-plugin-install.mjs`：在 Electron Node 下用宿主 `runProfile` 真启动临时 profile，调用宿主 `pluginManager.installBundle` 在线热装两个本地测试插件（故意交叉 `alpha_` 前缀），验证无需重启即各自成组、同前缀跨包不串组、标签零重复，卸载后分组立即消失。
- 配置继承：`dsh-ondemand-tools.json` 不存在时，依次继承旧的 `dsh-toolgate.json` 或 `agi-toolgate.json`（旧文件不动）；新增三种继承优先级回归测试。
- 从主插件拆出：自带 `index.js`（门控 + `ctx.provide` 联动服务 + HTTP 接口）、独立 `client.js` 设置页、13 套迁移门控测试与独立服务/迁移/客户端测试，`npm test` 一键全跑。
