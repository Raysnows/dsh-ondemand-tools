process.env.DTG_PLUGIN_URL = process.env.DTG_PLUGIN_URL || new URL('..', import.meta.url).href.replace(/\/$/, '');
// 工具门控热重载/稳定性回归（2026-12-26）：
// surface 模式下 tools:sdk 与提示段都是全局常量的最小集合，不依赖会话/agent 的激活账本。
// 这样热重载后的第一次装配也能过滤；同一会话里不同 agent 交替装配也不会产生大小不同的系统消息追加，
// 避免旧 system/message 在压缩前一直保留、把上下文越滚越大。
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
// 1) surface 的提示段不依赖 state/组表：不同 agent、未知会话都必须得到同一段常量文本
{
  const { gate, ag, sections } = makeGate(true);
  const sec = sections.find((s) => s.name === 'dsh-ondemand-tools:prompt');
  if (!sec) { fails.push('没有注册 dsh-ondemand-tools:prompt section'); }
  else {
    const txt = sec.text({ agent: ag, session: ag.session, scope: ag });
    const txt2 = sec.text({ agent: { session: { id: 'hot-other', agentPreset: 'yuansheng' } }, session: { id: 'hot-other' } });
    if (!txt.includes('tool_search') || !txt.includes('run_code')) fails.push('surface 提示段没有告诉模型怎么查参数/直调：' + txt);
    if (/其余 \d+ 组是「/.test(txt)) fails.push('surface 提示段不应再带会变化的组表：' + txt);
    if (txt !== txt2) fails.push('surface 提示段随 agent 变化，会触发系统消息追加');
    if (gate.states.size !== 0) fails.push('前置条件：只调 section 回调不应安装 state');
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
