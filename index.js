// index.js — dsh-ondemand-tools 独立插件入口（工具按需加载）。
// 独立运行：不依赖「AGI 探索 2048」主插件的任何模块或服务。
// 单向联动：通过 ctx.provide('dshOndemandTools', api) 暴露只读/配置接口，主插件可经 ctx.get('dshOndemandTools') 联动；本插件从不查找主插件服务。
import fs from 'node:fs';
import { createToolGate } from './toolgate.js';

export const name = 'dsh-ondemand-tools';
export const inject = ['tools', 'systemPrompt'];

const readVersion = () => {
  try { return String(JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version || '1.0.0'); } catch { return '1.0.0'; }
};
const VERSION = readVersion();

function sendJson(res, status, body) {
  try {
    if (typeof res.writeHead === 'function') res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    else if (typeof res.setHeader === 'function') res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(body));
  } catch { /* 连接已关闭 */ }
}

export function buildToolgateApi(gate, version = VERSION) {
  const pack = (fn) => {
    if (!gate) return { ok: false, error: '工具按需加载门控未启动' };
    try { const r = fn(); return Object.assign({}, (r && typeof r === 'object') ? r : {}, { ok: true }); }
    catch (e) { return { ok: false, error: String((e && e.message) || e).slice(0, 300) }; }
  };
  return {
    pluginName: 'dsh-ondemand-tools',
    version,
    kind: 'toolgate-extension',
    panelState: () => pack(() => gate.panelState()),
    setConfig: (patch) => pack(() => gate.setConfig(patch || {})),
    setGroup: (id, on) => pack(() => gate.setGroup(String(id || ''), on === true)),
  };
}

export function apply(ctx, config = {}) {
  const warn = (m) => { try { if (ctx.logger && typeof ctx.logger.warn === 'function') ctx.logger.warn('[dsh-ondemand-tools] ' + m); else console.warn('[dsh-ondemand-tools] ' + m); } catch {} };
  let gate = null;
  try {
    gate = createToolGate(ctx, { logger: (m) => { try { console.warn(m); } catch {} } });
  } catch (e) {
    warn('门控挂载失败：' + String((e && e.message) || e));
  }
  const api = buildToolgateApi(gate, VERSION);
  // 单向联动接口：主插件用 ctx.get('dshOndemandTools') 读取，本扩展不反向 require 主插件任何东西。
  if (typeof ctx.provide === 'function') {
    try { ctx.provide('dshOndemandTools', api); } catch (e) { warn('provide dshOndemandTools 失败：' + String((e && e.message) || e)); }
  }

  // 独立插件自己的配置页走自己的 HTTP 接口（没有 webServer 的 headless profile 下门控照常工作，只跳过 HTTP 页接口）。
  let server = null;
  try { server = typeof ctx.get === 'function' ? ctx.get('webServer') : null; } catch { server = null; }
  if (server && typeof server.register === 'function') {
    try {
      const regOne = (path, handler) => {
        const off = server.register({ kind: 'exact', path, handler });
        if (typeof off === 'function' && typeof ctx.effect === 'function') ctx.effect(() => off, 'dsh-ondemand-tools http ' + path);
      };
      regOne('/api/dsh-ondemand-tools/state', (_req, res) => sendJson(res, 200, api.panelState()));
      regOne('/api/dsh-ondemand-tools/act', (req, res) => {
        try {
          const url = new URL(req.url || '/', 'http://local');
          const op = String(url.searchParams.get('op') || '');
          const payload = (() => { try { return JSON.parse(url.searchParams.get('payload') || '') || {}; } catch { return {}; } })();
          if (op === 'toolstate') { sendJson(res, 200, api.panelState()); return; }
          if (op === 'toolset') { sendJson(res, 200, api.setConfig(payload)); return; }
          if (op === 'toolgroup') { sendJson(res, 200, api.setGroup(payload.id, payload.activated === true)); return; }
          sendJson(res, 400, { ok: false, error: '未知 op：' + op });
        } catch (e) {
          sendJson(res, 500, { ok: false, error: String((e && e.message) || e).slice(0, 300) });
        }
      });
    } catch (e) { warn('HTTP 状态接口注册失败（门控不受影响）：' + String((e && e.message) || e)); }
  }
  return api;
}
