process.env.DTG_PLUGIN_URL = process.env.DTG_PLUGIN_URL || new URL('..', import.meta.url).href.replace(/\/$/, '');
// 系统提示「同会话多个 agent 对象各拿一份组表」回归（2026-12-14）。
// 事故：同一个会话里除主循环 agent 外，还有标题/压缩/视觉路由这类派生 agent —— 不同对象、同一个
// session.id。toolgate 按 agent 对象登记状态（install 一次一个），于是同一会话有两份组表。
// 两份的 preset 判定还可能不一样：主循环那个 session 带着 agentPreset='yuansheng'（配了 '*'，全组常驻），
// 派生那个的 session 对象没有这个字段 → presetAll=false → 走过滤。
// 结果：一步不过滤（宿主原文，110 条声明 / 16 万字符），一步过滤（72 条 / 10.5 万字符），
// 宿主每步都判「系统提示变了」，各追加一份 system/message。
// 实测 session-2ad2e7c4 turn 185：16 步里两种长度交替 11 次，存活 system 消息 14 份、
// 189 万字符 ≈ 47 万 tokens，就是「上下文已用 56% / 系统提示词 474K」那张图。
// 跑法：node tests/toolgate-session-identity.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'agiep-twoagents-'));
process.env.DSH_HOME = HOME;
fs.writeFileSync(path.join(HOME, 'dsh-ondemand-tools.json'), JSON.stringify({
  cfgVersion: 12, enabled: true, mode: 'active', searchName: 'tool_search',
  residentGroups: ['core'], presetGroups: { yuansheng: ['*'] }, decayTurns: 0,
  seam: 'surface', activated: {}, usage: {},
}), 'utf8');

const hooks = new Map();
const NAMES = ['read', 'office_render', 'web_search', 'job_list'];
const render = (schemas, pf) => 'interface ToolArgsMap' + String.fromCharCode(10) + '[' + pf + '] ' + schemas.map((s) => s.name).sort().join(',');
const tools = {
  register: () => () => {},
  view() {
    const v = new Map();
    for (const n of NAMES) v.set(n, { description: n + ' desc', parameters: { type: 'object', properties: { a: { type: 'string' } } } });
    return { visible: v, registrations: new Map(), restrictableNames: new Set(v.keys()) };
  },
  restrict() { return () => {}; },
  schemas() { return NAMES.map((n) => ({ name: n, description: n + ' desc', parameters: { type: 'object', properties: { a: { type: 'string' } } } })); },
  get(name) { return { name, output: { schema: { type: 'string' } } }; },
  execute: async () => ({ results: [] }),
};
const mk = (session) => ({ session, ctx: {
  tools,
  on: (ev, fn) => { if (!hooks.has(ev)) hooks.set(ev, []); hooks.get(ev).push(fn); return () => {}; },
  effect: (fn) => { fn(); return () => {}; },
  logger: { warn: () => {} },
  systemPrompt: { section: () => () => {}, getSectionOrder: () => 1 },
} });

// 主循环 agent：session 带着预设名
const main = mk({ id: 's1', agentPreset: 'yuansheng' });
// 派生 agent（标题/压缩这类）：同一个 session.id，但手上那个 session 对象没有预设名
const derived = mk({ id: 's1' });
const ctx = { tools, on: main.ctx.on, effect: main.ctx.effect, logger: main.ctx.logger, systemPrompt: main.ctx.systemPrompt };
const { createToolGate } = await import(process.env.DTG_PLUGIN_URL + '/toolgate.js');
const gate = createToolGate(ctx, { logger: () => {}, renderSdk: { ts: render } });
for (const fn of (hooks.get('agent/created') || [])) await fn({ agent: main });
for (const fn of (hooks.get('agent/created') || [])) await fn({ agent: derived });

const all = NAMES.map((n) => ({ name: n, description: n + ' desc', parameters: { type: 'object', properties: {} }, output: { type: 'string' } }));
const full = render(all, 'function-body');
const assembly = { sections: [{ name: 'tools:sdk', text: full }], contexts: [], variables: {} };
const assemble = (hooks.get('system-prompt/assemble') || [])[0];
const run = async (scope) => { const after = await assemble(assembly, { scope, toolSet: undefined }, async () => assembly); return after.sections[0].text; };

const a1 = await run(main);
const b1 = await run(derived);
const a2 = await run(main);
const b2 = await run(derived);

// 多装配几次，确认不会因为任何一次同步而重新分叉。
const a3 = await run(main);
const b3 = await run(derived);
const out = {
  mainLen: a1.length, derivedLen: b1.length,
  stillSameAfterLoads: a3 === b3,
  sameAcrossAgents: a1 === b1,
  stableForMain: a1 === a2,
  stableForDerived: b1 === b2,
};
const fails = [];
if (!out.sameAcrossAgents) fails.push('同一会话两个 agent 拿到的声明不同（' + out.mainLen + ' vs ' + out.derivedLen + '）→ 宿主每步判成系统提示变更');
if (!out.stableForMain) fails.push('主循环 agent 连续两次装配结果不一致');
if (!out.stableForDerived) fails.push('派生 agent 连续两次装配结果不一致');
if (!out.stillSameAfterLoads) fails.push('多次装配之后两个 agent 又分叉了（会话账本没共用）');
console.log(JSON.stringify(out, null, 1));
console.log(fails.length ? 'FAIL ' + fails.join(' | ') : 'PASS 同一会话的多个 agent 对象共用一份组表，声明不再逐步抖动');
process.exit(fails.length ? 1 : 0);