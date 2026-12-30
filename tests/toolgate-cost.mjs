process.env.DTG_PLUGIN_URL = process.env.DTG_PLUGIN_URL || new URL('..', import.meta.url).href.replace(/\/$/, '');
// toolgate 成本回归（2026-12-16）：
// 1) 旧配置 v12 的 protect 里的 AGI 工具在迁移后不再受保护；首轮只声明核心 + 门控自身
// 2) AGI 组只含本插件工具；DSH 自带的 subagent* / team_task_* 归「内置代理」组，不被 AGI 吞
// 3) 工具组拆出运维组（test_drive / drive_report / pwsh7_* 不进工具组）
// 4) surface 下 tool_search(query / names / group) 都不 activate、不改 tools:sdk 声明
// 跑法：node tests/toolgate-cost.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'agiep-tgc-cost-'));
const probe = [
  "import fs from 'node:fs';",
  "const { createToolGate } = await import(process.env.DTG_PLUGIN_URL + '/toolgate.js');",
  "const hooks = new Map();",
  "const NAMES = ['read','write','apply_patch','experience_search','experience_learn','dialectic_check','jargon_check','team_create','team_board_add','team_list','team_context','team_resume','subagent','subagent_fork','send_message','list_agents','wait_agent','list_subagent_models','team_task_create','team_task_list','team_task_get','team_task_update','plugin_manager','ui_design','test_drive','drive_report','pwsh7_install','pwsh7_status','session_list']; ",
  "const def = (name) => ({ name, description: name + ' desc', parameters: { type: 'object', properties: {} }, output: { schema: {} } });",
  "const schemas = NAMES.map((n) => ({ ...def(n), output: { schema: {} } }));",
  "const render = (arr, pf) => 'interface ToolArgsMap\\n[' + pf + '] ' + arr.map((s) => s.name).sort().join(',');",
  "const reg = [];",
  "const tools = { register: (d) => { reg.push(d); return () => {}; }, visible: () => new Map(NAMES.map((n) => [n, def(n)])), get: (n) => ({ name: n, output: { schema: {} } }), execute: async () => ({ results: [] }), restrict: () => () => {} };",
  "const on = (ev, fn) => { if (!hooks.has(ev)) hooks.set(ev, []); hooks.get(ev).push(fn); return () => {}; };",
  "const warnings = [];",
  "const logger = { warn: (m) => warnings.push(String(m)) };",
  "const systemPrompt = { section: () => () => {}, getSectionOrder: () => 1 };",
  "const ctx = { tools, on, effect: (fn) => { fn(); return () => {}; }, logger, systemPrompt };",
  "const ag = { session: { id: 's1', agentPreset: 'ptc' }, ctx: { tools, on, effect: ctx.effect, logger, systemPrompt } };",
  "const gate = createToolGate(ctx, { logger, renderSdk: { ts: render } });",
  "for (const fn of (hooks.get('agent/created') || [])) await fn({ agent: ag });",
  "const assembly = { sections: [{ name: 'tools:sdk', text: render(schemas, 'function-body') }], contexts: [], variables: {} };",
  "const assemble = async () => { let out = assembly; for (const fn of (hooks.get('system-prompt/assemble') || [])) out = await fn(assembly, { scope: ag }, async () => assembly); return out; };",
  "const declaredOf = (a) => String((a.sections.find((s) => s.name === 'tools:sdk') || {}).text || '').split('] ')[1].split(',').filter(Boolean);",
  "const before = declaredOf(await assemble());",
  "const search = reg.find((d) => d.name === 'tool_search');",
  "const st = [...gate.states.values()][0];",
  "const rQuery = await search.execute({ query: 'plugin_manager' }, { agent: ag });",
  "const afterQuery = declaredOf(await assemble());",
  "const rNames = await search.execute({ names: ['team_task_create'] }, { agent: ag });",
  "const rGroup = await search.execute({ group: 'ops' }, { agent: ag });",
  "const rAgi = await search.execute({ group: 'agi' }, { agent: ag });",
  "const afterAll = declaredOf(await assemble());",
  "const stNow = [...gate.states.values()][0];",
  "const panel = gate.panelState();",
  "const saved = JSON.parse(fs.readFileSync(process.env.DSH_HOME + '/dsh-ondemand-tools.json', 'utf8'));",
  "console.log(JSON.stringify({ before, afterQuery, afterAll, activated: [...stNow.activated.keys()], statusQuery: rQuery.matched.map((m) => m.status), statusNames: rNames.matched.map((m) => m.status), statusGroup: rGroup.matched.map((m) => m.status), statusAgi: rAgi.matched.map((m) => m.status), groups: panel.groups.map((g) => ({ id: g.id, label: g.label, size: g.size, sample: g.sample })), saved: { cfgVersion: saved.cfgVersion, protect: saved.protect, activated: saved.activated, agi: saved.groups.agi, tools: saved.groups.tools, ops: saved.groups.ops, builtinAgents: saved.groups.builtinAgents }, warnings }));",
].join('\n');
fs.writeFileSync(path.join(HOME, 'probe.mjs'), probe, 'utf8');
const cfg = {
  cfgVersion: 12, enabled: true, mode: 'active', searchName: 'tool_search', residentGroups: ['core'], presetGroups: {}, decayTurns: 0, seam: 'surface',
  protect: ['read', 'write', 'apply_patch', 'experience_search', 'dialectic_check', 'jargon_check', 'team_create', 'team_board_add', 'team_list', 'team_context', 'team_resume'],
  groups: {
    agi: { name: 'AGI 探索', prefix: ['experience_', 'dialectic_', 'jargon_', 'team_', 'subagent'], match: ['send_message', 'list_agents', 'wait_agent', 'list_subagent_models'] },
    tools: { name: '工具', prefix: ['tool_', 'pwsh7_'], match: ['plugin_manager', 'test_drive', 'drive_report', 'ui_design'] },
  },
  activated: { 'session:s1': { agi: 1, tools: 1 } }, usage: { 'session:s1': { agi: 1, tools: 1 } },
};
const dir = fs.mkdtempSync(path.join(HOME, 'run-'));
fs.writeFileSync(path.join(dir, 'dsh-ondemand-tools.json'), JSON.stringify(cfg), 'utf8');
let out;
try {
  out = JSON.parse(execFileSync(process.execPath, [path.join(HOME, 'probe.mjs')], { encoding: 'utf8', env: { ...process.env, DSH_HOME: dir }, cwd: process.cwd() }).trim().split('\n').pop());
} catch (e) { console.log('FAIL 探针跑不起来：' + String(e.stderr || e.message).slice(0, 1200)); process.exit(1); }
const fails = [];
const expectCore = ['apply_patch', 'experience_learn', 'experience_search', 'read', 'write'];
if (JSON.stringify(out.before) !== JSON.stringify(expectCore)) fails.push('迁移后首轮声明应为常驻核心+经验库（' + expectCore + '），实际 ' + out.before.join(','));
if (JSON.stringify(out.afterQuery) !== JSON.stringify(out.before)) fails.push('surface 下 tool_search(query) 改写了声明：' + out.afterQuery.join(','));
if (JSON.stringify(out.afterAll) !== JSON.stringify(out.before)) fails.push('surface 下 tool_search 改写了声明：' + out.afterAll.join(','));
if (out.activated.length) fails.push('surface 下 tool_search 不该 activate 任何组，实际 ' + out.activated.join(','));
if (out.statusQuery.some((s) => /已加载/.test(s))) fails.push('surface 下 query 结果仍说已加载：' + out.statusQuery[0]);
if (out.statusNames.some((s) => /已加载/.test(s))) fails.push('surface 下 names 结果仍说已加载：' + out.statusNames[0]);
if (out.statusGroup.some((s) => /已加载/.test(s))) fails.push('surface 下 group 结果仍说已加载：' + out.statusGroup[0]);
if (out.saved.cfgVersion !== 14) fails.push('cfgVersion 应迁移到 14，实际 ' + out.saved.cfgVersion);
if (out.saved.protect.some((n) => /^(experience_|dialectic_|jargon_|team_)/.test(n))) fails.push('迁移后 protect 仍含本插件 AGI 工具：' + out.saved.protect.join(','));
if (!out.saved.protect.includes('read')) fails.push('迁移把核心 read 从 protect 里删了');
if (Object.keys(out.saved.activated || {}).length) fails.push('surface 老账的 activated 没清：' + JSON.stringify(out.saved.activated));
const g = (id) => out.groups.find((x) => x.id === id) || { sample: [], size: 0 };
const agi = g('agi'), ba = g('builtinAgents'), tl = g('tools'), ops = g('ops'), exp = g('experience');
if (agi.sample.includes('team_task_create') || agi.sample.includes('subagent')) fails.push('AGI 组仍吞内置工具：' + agi.sample.join(','));
if (!agi.sample.includes('team_create') || !agi.sample.includes('dialectic_check')) fails.push('智能体Pro组没含团队/方法论工具：' + agi.sample.join(','));
if (!exp.sample.includes('experience_search') || !exp.sample.includes('experience_learn')) fails.push('经验库组缺少经验工具：' + exp.sample.join(','));
for (const n of ['team_task_create', 'subagent', 'send_message', 'list_agents', 'list_subagent_models']) if (!ba.sample.includes(n)) fails.push('内置代理组缺少 ' + n + '：' + ba.sample.join(','));
if (tl.sample.includes('test_drive') || tl.sample.includes('pwsh7_status')) fails.push('工具组没拆干净：' + tl.sample.join(','));
if (!tl.sample.includes('ui_design') || !tl.sample.includes('plugin_manager')) fails.push('工具组应保留 ui_design/plugin_manager：' + tl.sample.join(','));
if (!ops.sample.includes('test_drive') || !ops.sample.includes('pwsh7_status') || !ops.sample.includes('drive_report')) fails.push('运维组缺少重工具：' + ops.sample.join(','));
if (out.warnings.length) fails.push('有告警：' + out.warnings.join(' | '));
console.log(JSON.stringify({ before: out.before, afterQuery: out.afterQuery, afterAll: out.afterAll, activated: out.activated, agi: agi.sample, experience: exp.sample, builtinAgents: ba.sample, tools: tl.sample, ops: ops.sample }, null, 1));
console.log(fails.length ? 'FAIL ' + fails.join(' | ') : 'PASS 保护名单只剩核心 / 内置代理独立成组 / 工具组拆运维 / surface 搜索不改声明');
process.exit(fails.length ? 1 : 0);