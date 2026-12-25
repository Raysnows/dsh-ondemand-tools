process.env.DTG_PLUGIN_URL = process.env.DTG_PLUGIN_URL || new URL('..', import.meta.url).href.replace(/\/$/, '');
// surface 接缝回归（2026-12-11）：seam='surface' 不动注册表、只重渲染 tools:sdk 段、延迟工具可直调；seam='restrict' 行为不变。
// 跑法：node tests/toolgate-surface.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'agiep-tgs-'));
const probe = "\nconst { createToolGate } = await import(process.env.DTG_PLUGIN_URL + '/toolgate.js');\nconst mode = process.argv[2];\nconst hooks = new Map();\nconst restrictCalls = [];\nconst NAMES = ['read', 'office_render', 'web_search', 'job_list'];\nconst render = (schemas, pf) => 'interface ToolArgsMap\\n[' + pf + '] ' + schemas.map((s) => s.name).sort().join(',');\nconst tools = {\n  register: () => () => {},\n  view() {\n    const v = new Map();\n    for (const n of NAMES) v.set(n, { description: n + ' desc', parameters: { type: 'object', properties: { a: { type: 'string' } } } });\n    return { visible: v, registrations: new Map(), restrictableNames: new Set(v.keys()) };\n  },\n  restrict(opts) { restrictCalls.push(((opts && opts.deny) || []).slice()); return () => {}; },\n  schemas() { return NAMES.map((n) => ({ name: n, description: n + ' desc', parameters: { type: 'object', properties: { a: { type: 'string' } } } })); },\n  get(name) { return { name, output: { schema: { type: 'string' } } }; },\n  execute: async (input) => ({ results: [{ callId: input.callId, result: { ok: true, echo: input.name } }] }),\n};\nconst ag = { session: { id: 's1', agentPreset: 'ptc' }, ctx: {\n  tools,\n  on: (ev, fn) => { if (!hooks.has(ev)) hooks.set(ev, []); hooks.get(ev).push(fn); return () => {}; },\n  effect: (fn) => { fn(); return () => {}; },\n  logger: { warn: () => {} },\n  systemPrompt: { section: () => () => {}, getSectionOrder: () => 1 },\n} };\nconst ctx = { tools, on: ag.ctx.on, effect: ag.ctx.effect, logger: ag.ctx.logger, systemPrompt: ag.ctx.systemPrompt };\nconst gate = createToolGate(ctx, { logger: () => {}, renderSdk: { ts: render } });\nfor (const fn of (hooks.get('agent/created') || [])) await fn({ agent: ag });\nconst out = { mode, restrictCalls: restrictCalls.length, seam: gate.panelState().seam, hiddenCount: gate.panelState().hidden };\nconst allSchemas = NAMES.map((n) => ({ name: n, description: n + ' desc', parameters: { type: 'object', properties: {} }, output: { type: 'string' } }));\nconst fullText = render(allSchemas, 'function-body');\nconst assembly = { sections: [{ name: 'tools:sdk', text: fullText }], contexts: [], variables: {} };\nconst assemble = (hooks.get('system-prompt/assemble') || [])[0];\nlet after = assembly;\nif (assemble) after = await assemble(assembly, { scope: ag, toolSet: undefined }, async () => assembly);\nout.sdkChanged = after.sections[0].text !== fullText;\nout.declared = String(after.sections[0].text).split('] ')[1].split(',').filter(Boolean);\nconst pre = (hooks.get('tools/pre-execute') || [])[0];\nout.preHook = pre ? (await pre({ name: 'office_render', arguments: {}, agent: ag, callId: 'c1' }, async () => ({ kind: 'allow' }))).kind : null;\nconst office = gate.panelState().groups.find((g) => (g.sample || []).includes('office_render')) || {};\nout.officeActivated = !!office.activated;\nconsole.log(JSON.stringify(out));\n";
fs.writeFileSync(path.join(HOME, 'probe.mjs'), probe, 'utf8');

function run(mode) {
  const dir = fs.mkdtempSync(path.join(HOME, 'run-'));
  fs.writeFileSync(path.join(dir, 'dsh-ondemand-tools.json'), JSON.stringify({
    cfgVersion: 10, enabled: true, mode: 'active', searchName: 'tool_search',
    residentGroups: ['core'], presetGroups: { yuansheng: [] }, decayTurns: 0,
    seam: mode, activated: {}, usage: {},
  }), 'utf8');
  return JSON.parse(execFileSync(process.execPath, [path.join(HOME, 'probe.mjs'), mode], {
    encoding: 'utf8', env: { ...process.env, DSH_HOME: dir }, cwd: process.cwd(),
  }).trim().split('\n').pop());
}

const fails = [];
let surface, restrict;
try {
  surface = run('surface');
  restrict = run('restrict');
} catch (e) {
  console.log('FAIL 子进程跑不起来：' + String(e.stderr || e.message).slice(0, 700));
  process.exit(1);
}

if (surface.seam !== 'surface') fails.push('panelState 应报告 seam=surface，实际 ' + surface.seam);
if (surface.restrictCalls !== 0) fails.push('surface 模式不该调用 restrict，实际调了 ' + surface.restrictCalls + ' 次');
if (!surface.sdkChanged) fails.push('surface 模式应把 tools:sdk 重渲染成子集，实际没变');
if (surface.declared.join(',') !== 'read') fails.push('声明里应只剩常驻的 read，实际 ' + surface.declared.join(','));
if (surface.preHook !== 'allow') fails.push('surface 模式延迟工具被直调应放行，实际 ' + surface.preHook);
if (surface.officeActivated) fails.push('surface 模式不该点亮任何组');
if (restrict.restrictCalls === 0) fails.push('restrict 模式应仍然调用 restrict');
if (restrict.preHook !== 'deny') fails.push('restrict 模式延迟工具被直调应 deny，实际 ' + restrict.preHook);

console.log(JSON.stringify({ surface, restrict }, null, 1));
console.log(fails.length ? 'FAIL ' + fails.join(' | ') : 'PASS surface 不动注册表 / 只改声明段 / 延迟工具可直调；restrict 行为不变');
process.exit(fails.length ? 1 : 0);
