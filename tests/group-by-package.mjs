// group-by-package.mjs — 同一插件多个前缀的工具合并为一组（不重复）+ 动态新增工具 refresh 立即出现 + 标签全局唯一。
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dtg-gp-'));
process.env.DSH_HOME = home;
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) { pass++; console.log('PASS ' + n + (x ? '  ' + x : '')); } else { fail++; console.log('FAIL ' + n + ' ' + (x || '')); } };
const names = new Map([
  ['alpha_probe_one', { name: 'alpha_probe_one', description: 'a' }],
  ['beta_probe_two', { name: 'beta_probe_two', description: 'b' }],
  ['gamma_probe_three', { name: 'gamma_probe_three', description: 'c' }],
  ['mcp__test__tool', { name: 'mcp__test__tool', description: 'm' }],
]);
const srcMap = new Map([
  ['alpha_probe_one', 'dsh-local-probe-fixture'],
  ['beta_probe_two', 'dsh-local-probe-fixture'],
  ['gamma_probe_three', 'dsh-local-probe-fixture'],
]);
const hooks = new Map();
const ctx = {
  tools: { register: () => () => {}, restrict: () => () => {}, visible: () => names, get: () => null },
  systemPrompt: { section: () => () => {} },
  on: (ev, fn) => { if (!hooks.has(ev)) hooks.set(ev, []); hooks.get(ev).push(fn); return () => {}; },
  effect: (fn) => { try { fn(); } catch {} return () => {}; },
  logger: { warn: () => {} },
};
const { createToolGate } = await import('../toolgate.js');
const gate = createToolGate(ctx, { toolSources: srcMap });
const ag = { session: { id: 's-pkg-1', agentPreset: 'standard' }, ctx };
for (const fn of (hooks.get('agent/created') || [])) await fn({ agent: ag });
const st1 = gate.refresh();
const sameRows = st1.groups.filter((g) => g.label === 'dsh-local-probe-fixture');
ok('同一包 3 个不同前缀工具合并成 1 行（不再拆成 3 行同名）', sameRows.length === 1 && sameRows[0].size === 3, JSON.stringify(sameRows.map(g=>({id:g.id,size:g.size}))));
const mcpRows = st1.groups.filter((g) => g.id === 'auto:mcp');
ok('动态 MCP 工具归入 auto:mcp 友好中文名组', mcpRows.length === 1 && mcpRows[0].label === 'MCP 工具（动态）' && mcpRows[0].size === 1);
const labels1 = st1.groups.map((g) => g.label);
ok('全部分组标签无重复', new Set(labels1).size === labels1.length);
// 动态新增一个全新前缀工具 omega_probe_new 且属于同一插件：refresh 后立刻进同一组并变成 size=4
names.set('omega_probe_new', { name: 'omega_probe_new', description: 'n' });
srcMap.set('omega_probe_new', 'dsh-local-probe-fixture');
const st2 = gate.refresh();
const row2 = st2.groups.filter((g) => g.id === 'pkg:dsh-local-probe-fixture')[0];
ok('动态新增工具后 refresh 立即并入同包组（size 3→4，含新工具，无需等心跳）', row2 && row2.size === 4 && row2.sample.includes('omega_probe_new'));
const labels2 = st2.groups.map((g) => g.label);
ok('刷新后标签仍无重复', new Set(labels2).size === labels2.length);
fs.rmSync(home, { recursive: true, force: true });
console.log('\nRESULT ' + (fail ? 'FAIL' : 'PASS') + '  ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
