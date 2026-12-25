# 更新记录（dsh-ondemand-tools）

> 最后更新：2026-12-25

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
