# 更新记录（dsh-toolgate）

> 最后更新：2026-12-25

## 1.0.0（2026-12-25）

- 从「AGI 探索 2048」内置的 `toolgate.js` / `sdkfold.js` / `catalogdelta.js` 拆分为**独立插件包与独立 git 仓库** `dsh-toolgate`。
- 新增独立入口 `index.js`：`createToolGate` 门控挂载 + `ctx.provide('dshToolgate')` 联动服务 + 自带 HTTP 接口 `/api/dsh-toolgate/state`、`/api/dsh-toolgate/act`（无 `webServer` 的 profile 自动只跑门控）。
- 新增独立前端 `client.js`：自带 `settings.section`「工具按需加载」配置页与图标，样式内联，不依赖主插件页面。
- 配置文件改为 `$DSH_HOME/dsh-toolgate.json`，首次启动自动继承旧 `agi-toolgate.json`（旧文件不动）。
- 默认配置：`seam: 'surface'`、`presetGroups.yuansheng: []`、`dropOutputTypes: true`（含 DSH 0.4 `=> Promise<...>` 返回值折叠）。
- 迁移 13 套原有门控测试并去掉全部绝对路径硬编码；新增独立服务/HTTP、旧配置迁移、独立 client 页测试；`npm test` 一键全跑。
