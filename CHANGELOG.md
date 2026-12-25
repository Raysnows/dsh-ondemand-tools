# 更新记录（dsh-ondemand-tools）

> 最后更新：2026-12-25

## 1.0.0（2026-12-25，定稿命名）

- **正式定名 `dsh-ondemand-tools`**：原名候选 `dsh-toolgate` 经核查虽 npm 裸名未注册，但会与 `@jidekaixin2dian/dsh-toolgate` 的 loader 行 `id: dsh-toolgate` 硬撞，且易与同类包 `dsh-tool-gate` 混淆。故包名、仓库目录、loader 行 `id`、插件 `name`、服务名 `dshOndemandTools`、HTTP `/api/dsh-ondemand-tools/*`、设置页 id、配置文件 `dsh-ondemand-tools.json` 全部统一为 `dsh-ondemand-tools` 命名空间。
- 配置继承：`dsh-ondemand-tools.json` 不存在时，依次继承旧的 `dsh-toolgate.json` 或 `agi-toolgate.json`（旧文件不动）；新增三种继承优先级回归测试。
- 从「AGI 探索 2048」拆出：自带 `index.js`（门控 + `ctx.provide` 联动服务 + HTTP 接口）、独立 `client.js` 设置页、13 套迁移门控测试与独立服务/迁移/客户端测试，`npm test` 一键全跑。
