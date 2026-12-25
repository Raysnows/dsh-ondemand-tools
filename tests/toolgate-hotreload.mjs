process.env.DTG_PLUGIN_URL = process.env.DTG_PLUGIN_URL || new URL('..', import.meta.url).href.replace(/\/$/, '');
// 工具门控热重载回归（2026-12-18）：
// 现场：改完插件 sync 到 profile，DSH 热重载插件（进程没重启）。已存在的会话不会重发 agent/created，
// 新实例的 states 是空的 → 装配时找不到 state → dsh-ondemand-tools:prompt 退化成常量提示、tools:sdk 回到全量
// （实测 14:22 本会话 185,157 字符 / 152 个工具；调用一次 tool_search 也救不回新的实例）。
// 断言：没有 agent/created 时，第一次 section 回调 / 第一次 system-prompt/assemble 都能就地补装 state 并过滤。
// 跑法：node tests/toolgate-hotreload.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'agiep-hotreload-'));
fs.writeFileSync(path.join(process.env.DSH_HOME, 'dsh-ondemand-tools.json'), JSON.stringify({ cfgVersion: 13, enabled: true, seam: 'surface', residentGroups: ['core'], presetGroups: {}, decayTurns: 0, activated: {}, usage: {} }), 'utf8');
const { createToolGate } = await import(process.env.DTG_PLUGIN_URL + '/toolgate.js');
const NAMES = ['read', 'web_fetch', 'document_render'];
const def = (name) => ({ name, description: name + ' desc', parameters: { type: 'object', properties: {} }, output: { schema: {} } });
const allSchemas = NAMES.map((n) => ({ ...def(n), output: {} }));
const render = (schemas, pf) => 'interface ToolArgsMap\n[' + pf + '] ' + schemas.map((s) => s.name).sort().join(',');
const fullText = render(allSchemas, 'function-body');
function makeGate(captureSection) {
  const hooks = new Map(); const sections = [];
  const on = (ev, fn) => { if (!hooks.has(ev)) hooks.set(ev, []); hooks.get(ev).push(fn); return () => {}; };
  const tools = { register: () => () => {}, visible: () => new Map(NAMES.map((n) => [n, def(n)])), restrict: () => () => {}, get: (n) => ({ name: n, output: { schema: {} } }), execute: async () => ({ results: [] }) };
  const logger = { warn: () => {} };
  const systemPrompt = { section: (d) => { if (captureSection) sections.push(d); return () => {}; }, getSectionOrder: () => 1 };
  const ctx = { tools, on, effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {}; }, logger, systemPrompt };
  const ag = { session: { id: captureSection ? 'hot-sec' : 'hot-asm', agentPreset: 'ptc' }, ctx: { tools, on, effect: ctx.effect, logger, systemPrompt } };
  const gate = createToolGate(ctx, { logger: () => {}, renderSdk: { ts: render } });
  return { gate, ag, hooks, sections };
}
const fails = [];
// 1) 没有 agent/created：section 回调先被调用（真实装配的第 1 步）→ 必须就地补装 state 并给出组表
{
  const { gate, ag, sections } = makeGate(true);
  const sec = sections.find((s) => s.name === 'dsh-ondemand-tools:prompt');
  if (!sec) { fails.push('没有注册 dsh-ondemand-tools:prompt section'); }
  else {
    const txt = sec.text({ agent: ag, session: ag.session, scope: ag });
    if (!/其余 \d+ 组是「/.test(txt)) fails.push('section 回调没有补装 state，仍是常量提示：' + txt);
    if (!gate.states.has(ag)) fails.push('section 回调没有把 state 装到 gate.states');
    if (!txt.includes('网络(1)') || !txt.includes('Office(1)')) fails.push('section 回调没有列出当前组表：' + txt);
  }
}
// 2) 没有调用 section 回调、也没有 agent/created：直接进 assemble 钩子 → 必须过滤全量 tools:sdk
{
  const { gate, ag, hooks } = makeGate(false);
  if (gate.states.size !== 0) fails.push('前置条件：新实例 states 应为空');
  const assembly = { sections: [{ name: 'tools:sdk', text: fullText }], contexts: [], variables: {} };
  const hook = (hooks.get('system-prompt/assemble') || [])[0];
  if (!hook) fails.push('没有注册 system-prompt/assemble');
  else {
    const out = await hook(assembly, { agent: ag, scope: ag, session: ag.session }, async () => assembly);
    const text = String(out.sections.find((s) => s.name === 'tools:sdk').text);
    const declared = text.split('] ')[1].split(',').filter(Boolean);
    if (text === fullText) fails.push('热重载后首次装配仍然把全量 tools:sdk 放了出去');
    if (declared.join(',') !== 'read') fails.push('应过滤到常驻 read，实际 ' + declared.join(','));
    if (!gate.states.has(ag)) fails.push('assemble 钩子没有补装 state');
  }
}
console.log(fails.length ? 'FAIL ' + fails.join(' | ') : 'PASS 热重载后首次装配（section / assemble）都会就地补装 state 并过滤，不再全量放行');
process.exit(fails.length ? 1 : 0);