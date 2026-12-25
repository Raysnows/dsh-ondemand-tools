// standalone-service.mjs — 独立插件自包含服务与 HTTP 接口测试（不加载主插件任何代码）。
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dtg-svc-'));
process.env.DSH_HOME = home;

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('PASS ' + name + (extra ? '  ' + extra : '')); } else { fail++; console.log('FAIL ' + name + (extra ? '  ' + extra : '')); } };

const routes = new Map();
let provided = null;
let hookCount = 0;
const handlers = new Map();
const agentHooks = new Map();
const fakeTools = new Map([['read', { name: 'read', description: 'read file', parameters: { type: 'object' } }], ['web_search', { name: 'web_search', description: 'web search', parameters: { type: 'object' } }]]);
const slotsCalled = [];
const ctx = {
  tools: { register: () => () => {}, guard: () => () => {}, restrict: () => () => {}, visible: () => fakeTools, get: (n) => ({ name: n }), execute: async () => ({}) },
  systemPrompt: { section: () => () => {} },
  on: (ev, fn) => { hookCount++; if (!handlers.has(ev)) handlers.set(ev, []); handlers.get(ev).push(fn); return () => {}; },
  effect: (fn) => { try { const d = fn(); return typeof d === 'function' ? d : () => {}; } catch { return () => {}; } },
  provide: (name, val) => { if (name === 'dshOndemandTools') provided = val; },
  get: (name) => {
    if (name === 'dsh-agi-exp2048' || name === 'agiepToolgate') throw new Error('独立插件不应查找主插件服务');
    if (name === 'webServer') return null; // 宿主隔离作用域：外层 ctx.get('webServer') 拿不到，必须走 ctx.inject
    return null;
  },
  inject: (deps, cb) => {
    const webServer = { register: ({ path: p, handler }) => { routes.set(p, handler); return () => routes.delete(p); } };
    const webCtx = Object.assign({}, ctx, { get: (k) => k === 'webServer' ? webServer : ctx.get(k) });
    cb(webCtx);
  },
  logger: { warn: () => {} },
};
const mod = await import('../index.js');
const ret = mod.apply(ctx, {});
ok('apply 返回服务 api 且导出 name/inject', ret && ret.pluginName === 'dsh-ondemand-tools' && mod.name === 'dsh-ondemand-tools' && Array.isArray(mod.inject));
ok('通过 ctx.provide 注册 dshOndemandTools 服务供主插件单向联动', !!provided && provided.kind === 'toolgate-extension');
ok('未查找主插件服务且挂上了门控事件', hookCount > 0);

const makeHookMap = () => { const m = new Map(); return { m, on: (ev, fn) => { if (!m.has(ev)) m.set(ev, []); m.get(ev).push(fn); return () => {}; } }; };
const hm = makeHookMap();
const ag = { session: { id: 's-svc-1', agentPreset: 'standard' }, ctx: Object.assign({}, ctx, { on: hm.on }) };
for (const fn of (handlers.get('agent/created') || [])) await fn({ agent: ag });
const ps = provided.panelState();
ok('panelState 正常返回分组与启用状态', ps.ok === true && Array.isArray(ps.groups) && ps.groups.length > 0, 'groups=' + (ps.groups || []).length);
const offRes = provided.setConfig({ enabled: false });
ok('setConfig 可关闭门控并落盘 dsh-ondemand-tools.json', offRes.enabled === false && JSON.parse(fs.readFileSync(path.join(home, 'dsh-ondemand-tools.json'), 'utf8')).enabled === false);
provided.setConfig({ enabled: true });

const callHttp = async (p, query = {}) => {
  const qs = new URLSearchParams(query).toString();
  let status = 0, body = '';
  const req = { url: p + (qs ? '?' + qs : ''), method: 'GET' };
  const res = { writeHead(s) { status = s; }, setHeader() {}, end(b) { body += b || ''; } };
  await routes.get(p)(req, res);
  return { status, json: JSON.parse(body) };
};
const s1 = await callHttp('/api/dsh-ondemand-tools/state');
ok('独立 HTTP /state 接口返回 200 与门控状态', s1.status === 200 && s1.json.ok === true && Array.isArray(s1.json.groups));
const s2 = await callHttp('/api/dsh-ondemand-tools/act', { op: 'toolset', payload: JSON.stringify({ enabled: false }) });
ok('独立 HTTP /act toolset 生效', s2.status === 200 && s2.json.enabled === false);
const bad = await callHttp('/api/dsh-ondemand-tools/act', { op: 'nope' });
ok('未知 op 返回 400', bad.status === 400);

// 源码零反向依赖检查
for (const f of ['index.js', 'toolgate.js', 'sdkfold.js', 'catalogdelta.js']) {
  const src = fs.readFileSync(path.join(root, f), 'utf8');
  ok(f + ' 不 import 主插件文件', !/from\s+['"][^'"]*dsh-agi-exp2048/.test(src) && !/E:\/Agi/.test(src));
}
fs.rmSync(home, { recursive: true, force: true });
console.log('\nRESULT ' + (fail ? 'FAIL' : 'PASS') + '  ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
