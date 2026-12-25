process.env.DTG_PLUGIN_URL = process.env.DTG_PLUGIN_URL || new URL('..', import.meta.url).href.replace(/\/$/, '');
// toolgate 冷启动回归（2026-12-18）：
// 现场：重启 DSH 后第一轮，SDK 渲染器还在异步 import，system-prompt/assemble 没 await 就直接放行，
// 151 个工具、185,729 字符的 tools:sdk 整段进上下文；下一步（10 秒后）恢复成 19 个工具、20,903 字符。
// 本测试用延迟 25ms 的 loadSdk 模拟冷启动：装配钩子必须等它就绪再过滤。
// 跑法：node tests/toolgate-coldstart.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'agiep-coldstart-'));
const seed = path.join(process.env.DSH_HOME, 'dsh-ondemand-tools.json');
fs.writeFileSync(seed, JSON.stringify({ cfgVersion: 13, enabled: true, seam: 'surface', residentGroups: ['core'], presetGroups: {}, decayTurns: 0, activated: {}, usage: {} }), 'utf8');
const { createToolGate } = await import(process.env.DTG_PLUGIN_URL + '/toolgate.js');
const NAMES = ['read', 'web_fetch', 'document_render'];
const def = (name) => ({ name, description: name + ' desc', parameters: { type: 'object', properties: {} }, output: { schema: {} } });
const allSchemas = NAMES.map((n) => ({ ...def(n), output: {} }));
const render = (schemas, pf) => 'interface ToolArgsMap\n[' + pf + '] ' + schemas.map((s) => s.name).sort().join(',');
const fullText = render(allSchemas, 'function-body');
const hooks = new Map();
const on = (ev, fn) => { if (!hooks.has(ev)) hooks.set(ev, []); hooks.get(ev).push(fn); return () => {}; };
const tools = {
  register: () => () => {},
  visible: () => new Map(NAMES.map((n) => [n, def(n)])),
  restrict: () => () => {},
  get: (n) => ({ name: n, output: { schema: {} } }),
  execute: async () => ({ results: [] }),
};
const logger = { warn: () => {} };
const systemPrompt = { section: () => () => {}, getSectionOrder: () => 1 };
const ctx = { tools, on, effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {}; }, logger, systemPrompt };
const ag = { session: { id: 'cold1', agentPreset: 'ptc' }, ctx: { tools, on, effect: ctx.effect, logger, systemPrompt } };
let loadCalls = 0;
const gate = createToolGate(ctx, { logger: (m) => { console.log('WARN ' + m); }, loadSdk: () => new Promise((resolve) => { loadCalls++; setTimeout(() => resolve({ renderToolsSdk: render }), 25); }) });
for (const fn of (hooks.get('agent/created') || [])) await fn({ agent: ag });
const assembly = { sections: [{ name: 'tools:sdk', text: fullText }], contexts: [], variables: {} };
const hook = (hooks.get('system-prompt/assemble') || [])[0];
const t0 = Date.now();
const out = await hook(assembly, { scope: ag }, async () => assembly);
const elapsed = Date.now() - t0;
const text = String(out.sections.find((s) => s.name === 'tools:sdk').text);
const declared = text.split('] ')[1].split(',').filter(Boolean);
const fails = [];
if (elapsed < 20) fails.push('没有等 loadSdk：耗时 ' + elapsed + 'ms');
if (text === fullText) fails.push('第一次装配没有过滤，仍是全量声明');
if (declared.join(',') !== 'read') fails.push('应只声明常驻 read，实际 ' + declared.join(','));
if (loadCalls !== 1) fails.push('loadSdk 应只调用一次，实际 ' + loadCalls);
const out2 = await hook(assembly, { scope: ag }, async () => assembly);
if (loadCalls !== 1) fails.push('第二次装配又加载了一次 renderer');
if (String(out2.sections[0].text) !== text) fails.push('第二次装配结果不稳定');
if (gate.panelState().seam !== 'surface') fails.push('seam 应保持 surface');
console.log(JSON.stringify({ elapsed, loadCalls, declared, text, fails }, null, 1));
console.log(fails.length ? 'FAIL ' + fails.join(' | ') : 'PASS 冷启动第一次装配会等 SDK 渲染器就绪并过滤，不再全量放行');
process.exit(fails.length ? 1 : 0);