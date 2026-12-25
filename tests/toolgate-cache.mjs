process.env.DTG_PLUGIN_URL = process.env.DTG_PLUGIN_URL || new URL('..', import.meta.url).href.replace(/\/$/, '');
// toolgate 缓存回归（2026-12-11）：
// 1) 默认不再会话内回收（decayTurns=0）——收回一次 = 系统提示变一次 = 前缀缓存全废；
// 2) 新装默认渊声仅核心常驻（presetGroups.yuansheng=[]，避免全量声明吃掉约 4 万 tokens 上下文）；显式配 ['*'] 时仍全组常驻；
// 3) 系统提示里那段「工具按需加载」的组清单顺序固定，点亮一组不能让它重排；
// 4) 提示段按会话各自生成：A 会话的工具集变化不能改写 B 会话的系统提示（跨会话连带作废）。
// 跑法：node tests/toolgate-cache.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'agiep-tgc-'));
const probe = "\nconst { createToolGate } = await import(process.env.DTG_PLUGIN_URL + '/toolgate.js');\nconst mode = process.argv[2];\nconst H = () => { const m = new Map(); return { m, on: (ev, fn) => { if (!m.has(ev)) m.set(ev, []); m.get(ev).push(fn); return () => {}; } }; };\nlet sectionText = null;\nconst VIEW = {};\nconst hooksByAgent = new Map();\nconst globalH = H();\nconst tools = {\n  register: () => () => {},\n  view(agent) {\n    const id = (agent && agent.session && agent.session.id) || 's1';\n    const v = new Map();\n    for (const n of (VIEW[id] || [])) v.set(n, { description: n });\n    return { visible: v, registrations: new Map(), restrictableNames: new Set(v.keys()) };\n  },\n  restrict() { return () => {}; },\n  execute: async () => ({}),\n};\nconst logger = { warn: () => {} };\nconst sysPrompt = { section: (def) => { sectionText = def.text; return () => {}; }, getSectionOrder: () => 1 };\nconst gctx = { tools, on: (e, f) => globalH.on(e, f), effect: (fn) => { fn(); return () => {}; }, logger, systemPrompt: sysPrompt };\nfunction mkAgent(id, preset) {\n  const h = H();\n  const ag = { session: { id, agentPreset: preset }, ctx: {\n    tools, on: h.on, effect: (fn) => { fn(); return () => {}; }, logger, systemPrompt: sysPrompt,\n  } };\n  hooksByAgent.set(id, h);\n  return ag;\n}\nconst gate = createToolGate(gctx, { logger: () => {} });\nconst created = globalH.m.get('agent/created') || [];\nasync function main() {\n  if (mode === 'two') {\n    VIEW.a = ['office_render', 'read', 'web_search', 'android_tap'];\n    VIEW.b = ['office_render', 'read', 'web_search', 'diagram_read'];\n    const agA = mkAgent('a', 'ptc');\n    const agB = mkAgent('b', 'ptc');\n    for (const fn of created) { await fn({ agent: agA }); await fn({ agent: agB }); }\n    const tA = sectionText({ agent: agA });\n    const tB = sectionText({ agent: agB });\n    VIEW.a.push('shotcraft_search');\n    for (const fn of (globalH.m.get('tools/change') || [])) await fn({ agent: agA });\n    await new Promise((r) => setTimeout(r, 30));\n    const tB2 = sectionText({ agent: agB });\n    const unknown = sectionText({});\n    console.log(JSON.stringify({ mode, tA, tB, tBStable: tB === tB2, tAHasCanvas: /画布/.test(tA), tBHasCanvas: /画布/.test(tB), unknownHasList: /组是/.test(unknown), unknownLen: unknown.length }));\n    return;\n  }\n  VIEW.s1 = ['office_render', 'read', 'web_search', 'android_tap', 'shotcraft_search', 'web_fetch'];\n  const ag = mkAgent('s1', mode);\n  for (const fn of created) await fn({ agent: ag });\n  const h = hooksByAgent.get('s1');\n  const panel0 = gate.panelState();\n  const textA = sectionText({ agent: ag });\n  const pre = h.m.get('tools/pre-execute') || [];\n  let hookOut = null;\n  if (pre[0]) hookOut = await pre[0]({ name: 'office_render', arguments: {}, agent: ag, callId: 'c1' }, async () => ({ kind: 'allow' }));\n  const panel1 = gate.panelState();\n  const textB = sectionText({ agent: ag });\n  const step = h.m.get('agent/pre-step') || [];\n  for (let t = 1; t <= 30; t++) if (step[0]) await step[0]({ step: 1, turn: t, agent: ag }, async () => ({ kind: 'enter' }));\n  const office = gate.panelState().groups.find((g) => (g.sample || []).includes('office_render')) || {};\n  console.log(JSON.stringify({ preset: mode, decayTurns: panel0.decayTurns, presetAll: !!panel0.presetAll, hidden0: panel0.hidden, hidden1: panel1.hidden, textSame: textA === textB, textLen: textA.length, officeActivated: office.activated, officeDropped: office.dropped, hookKind: hookOut && hookOut.kind }));\n}\nawait main();\n";
fs.writeFileSync(path.join(HOME, 'probe.mjs'), probe, 'utf8');

function run(mode, cfg) {
  const dir = fs.mkdtempSync(path.join(HOME, 'run-'));
  if (cfg) fs.writeFileSync(path.join(dir, 'dsh-ondemand-tools.json'), JSON.stringify(cfg), 'utf8');
  const out = execFileSync(process.execPath, [path.join(HOME, 'probe.mjs'), mode], {
    encoding: 'utf8', env: { ...process.env, DSH_HOME: dir }, cwd: process.cwd(),
  }).trim().split('\n').pop();
  return JSON.parse(out);
}

const fails = [];
let ys, ysAll, ptc, two, migrated;
try {
  ys = run('yuansheng', null);
  ysAll = run('yuansheng', { cfgVersion: 13, enabled: true, mode: 'active', searchName: 'tool_search', residentGroups: ['core'], presetGroups: { yuansheng: ['*'] }, decayTurns: 0, activated: {}, usage: {} });
  ptc = run('ptc', null);
  two = run('two', null);
  migrated = run('ptc', { cfgVersion: 9, enabled: true, mode: 'active', searchName: 'tool_search', residentGroups: ['core'], presetGroups: {}, decayTurns: 10, activated: {}, usage: {} });
} catch (e) {
  console.log('FAIL 子进程跑不起来：' + String(e.stderr || e.message).slice(0, 600));
  process.exit(1);
}

if (ys.decayTurns !== 0) fails.push('默认 decayTurns 应为 0，实际 ' + ys.decayTurns);
if (ys.presetAll) fails.push('新默认下渊声不应全组常驻（presetAll 应为 false）');
if (!(ys.hidden0 > 0)) fails.push('新默认下渊声应保留按需隐藏组，实际 hidden0=' + ys.hidden0);
if (!(ys.textLen > 0)) fails.push('新默认下渊声应写「工具按需加载」提示段让模型知道去 tool_search');
if (ys.officeDropped === true) fails.push('渊声组被回收了（不该回收）');
if (!ysAll.presetAll) fails.push('显式配置 presetGroups.yuansheng=["*"] 时应仍支持全组常驻');
if (ysAll.hidden0 !== 0) fails.push('显式全组常驻时不应藏组，实际藏了 ' + ysAll.hidden0);
if (ysAll.textLen !== 0) fails.push('显式全组常驻时不应再写提示段（实际 ' + ysAll.textLen + ' 字）');

if (ptc.presetAll) fails.push('ptc 不该全组常驻');
if (!(ptc.hidden0 > 0)) fails.push('ptc 应保留按需加载（藏起非常驻组）');
if (!ptc.textSame) fails.push('ptc 点亮一组后系统提示文本变了（清单重排）→ textLen=' + ptc.textLen);
if (ptc.officeDropped === true) fails.push('默认不回收，30 轮闲置后不该 dropped');
if (migrated.decayTurns !== 0) fails.push('老配置 decayTurns=10 应迁移成 0，实际 ' + migrated.decayTurns);

if (two.tBHasCanvas !== true) fails.push('B 会话的提示里应有自己那组画布');
if (two.tAHasCanvas !== false) fails.push('A 会话没有画布工具，提示里却出现了画布（串了 B 的组表）');
if (two.tBStable !== true) fails.push('A 会话加了新工具后，B 会话的提示文本变了（跨会话连带作废缓存）');
if (two.unknownHasList !== false) fails.push('认不出会话时只该给常量提示，不该列组表');


// ---- 2026-12-16 补回归（gate）：restrict 接缝下分组目录不能被藏空 / 空组不写幽灵键 / 中文首句截断 ----
// 忠实模拟宿主 restrict 语义：view() 会把被 restrict 藏掉的工具排除掉（真实宿主就是这样）。
// 修前：装配后再同步一拍，catalog/groups 会只剩可见的那几个，tool_search 找不到也加载不回 office 组。
const probe2 = [
  "import fs from 'node:fs';",
  "const { createToolGate } = await import(process.env.DTG_PLUGIN_URL + '/toolgate.js');",
  "const NAMES = ['read', 'write', 'office_render', 'web_search', 'diagram_read'];",
  "const hidden = new Set(); const reg = []; const hooks = new Map();",
  "const H = () => { const m = new Map(); return { m, on: (ev, fn) => { if (!m.has(ev)) m.set(ev, []); m.get(ev).push(fn); return () => {}; } }; };",
  "const tools = {",
  "  register: (d) => { reg.push(d); return () => {}; },",
  "  view() { const v = new Map(); for (const n of NAMES) if (!hidden.has(n)) v.set(n, { name: n, description: n, parameters: { type: 'object', properties: {} } }); return { visible: v, registrations: new Map(), restrictableNames: new Set(NAMES) }; },",
  "  restrict({ deny }) { const add = []; for (const n of deny) if (!hidden.has(n)) { hidden.add(n); add.push(n); } return () => { for (const n of add) hidden.delete(n); }; },",
  "  execute: async () => ({ results: [] }),",
  "};",
  "const h = H();",
  "const ag = { session: { id: 's1', agentPreset: 'ptc' }, ctx: { tools, on: h.on, effect: (fn) => { fn(); return () => {}; }, logger: { warn: () => {} }, systemPrompt: { section: () => () => {}, getSectionOrder: () => 1 } } };",
  "const ctx = { tools, on: h.on, effect: (fn) => { fn(); return () => {}; }, logger: { warn: () => {} }, systemPrompt: ag.ctx.systemPrompt };",
  "const gate = createToolGate(ctx, { logger: () => {} });",
  "for (const fn of (h.m.get('agent/created') || [])) await fn({ agent: ag });",
  "const st = [...gate.states.values()][0];",
  "const installCount = st.catalog.length;",
  "await new Promise((r) => setTimeout(r, 260));",
  "for (const fn of (h.m.get('tools/change') || [])) await fn({});",
  "await new Promise((r) => setTimeout(r, 30));",
  "const afterCount = st.catalog.length;",
  "const groupsAfter = [...st.groups.keys()];",
  "const search = reg.find((d) => d.name === 'tool_search');",
  "const res = await search.execute({ group: 'office' }, { agent: ag });",
  "const reloaded = (res.matched || []).some((m) => m.name === 'office_render');",
  "await search.execute({ group: 'does_not_exist' }, { agent: ag });",
  "const cfg = JSON.parse(fs.readFileSync(process.env.DSH_HOME + '/dsh-ondemand-tools.json', 'utf8'));",
  "const ghost = !!(cfg.activated['session:s1'] && cfg.activated['session:s1'].does_not_exist);",
  "console.log(JSON.stringify({ installCount, afterCount, groupsAfter, reloaded, ghost }));",
].join('\n');
fs.writeFileSync(path.join(HOME, 'probe2.mjs'), probe2, 'utf8');
let r2 = null;
try {
  const dir2 = fs.mkdtempSync(path.join(HOME, 'run2-'));
  fs.writeFileSync(path.join(dir2, 'dsh-ondemand-tools.json'), JSON.stringify({ cfgVersion: 12, enabled: true, seam: 'restrict', residentGroups: ['core'], presetGroups: {}, decayTurns: 0, activated: {}, usage: {} }), 'utf8');
  const out2 = execFileSync(process.execPath, [path.join(HOME, 'probe2.mjs')], { encoding: 'utf8', env: { ...process.env, DSH_HOME: dir2 }, cwd: process.cwd() }).trim().split('\n').pop();
  r2 = JSON.parse(out2);
} catch (e) { console.log('FAIL restrict 探针跑不起来：' + String(e.stderr || e.message).slice(0, 500)); fails.push('restrict 探针异常'); }
if (r2) {
  if (r2.installCount !== 5) fails.push('装配时应看到全部 5 个工具，实际 ' + r2.installCount);
  if (r2.afterCount !== 5) fails.push('restrict 同步后分组目录被藏空：catalog ' + r2.afterCount + '（应仍为 5）');
  if (!r2.groupsAfter.includes('office')) fails.push('restrict 同步后 office 分组消失（应保留）');
  if (r2.reloaded !== true) fails.push('restrict 同步后 tool_search 无法重新加载 office 组');
  if (r2.ghost !== false) fails.push('tool_search 用不存在的组名把幽灵键写进了 activated');
}
// sdkfold：中文首句应以 。 截断，而不是硬切到 max（修前 24 条中文描述被腰斩）
{
  const sdk = await import(process.env.DTG_PLUGIN_URL + '/sdkfold.js');
  const txt = 'interface ToolArgsMap {\n  /** 第一句。第二句还在继续继续继续继续继续继续继续继续继续继续 */\n  demo_tool: {\n    a?: string;\n  };\n}\n';
  const o = sdk.trimToolDescriptions(txt, { max: 40, skip: [] });
  const doc = (o.text.match(/\/\*\* (.+) \*\//) || [])[1] || '';
  if (!doc.endsWith('。')) fails.push('sdkfold 中文描述没有按首句截断（实际「' + doc + '」）');
  if (doc.indexOf('第二句') >= 0) fails.push('sdkfold 中文描述把第二句也留下了（实际「' + doc + '」）');
}

console.log(JSON.stringify({ ys, ptc, two, migrated }, null, 1));
console.log(fails.length ? 'FAIL ' + fails.join(' | ') : 'PASS 默认不回收 / 渊声新默认核心常驻且显式 ["*"] 可全常驻 / 清单顺序稳定 / 提示按会话隔离 / 老配置迁移 v10');
process.exit(fails.length ? 1 : 0);
