// panel-regression.mjs — 设置页「加载」按钮反复跳变回归：面板与点击必须作用于同一会话状态，且并发点击不重复提交。
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ondemand-panel-')); process.env.DSH_HOME = HOME;
fs.writeFileSync(path.join(HOME, 'dsh-ondemand-tools.json'), JSON.stringify({ cfgVersion: 13, enabled: true, mode: 'active', seam: 'surface', residentGroups: ['core'], presetGroups: {}, decayTurns: 0, activated: {}, usage: {} }), 'utf8');
let pass = 0, fail = 0; const ok = (n, c) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n); } };
const hooks = new Map(); const on = (ev, fn) => { if (!hooks.has(ev)) hooks.set(ev, []); hooks.get(ev).push(fn); return () => {}; };
const def = (name) => ({ name, description: name + ' desc', parameters: { type: 'object', properties: {} }, output: { schema: {} } });
const visibleA = new Map([['tool_search', def('tool_search')], ['web_fetch', def('web_fetch')], ['read', def('read')]]);
const visibleB = new Map([['web_fetch', def('web_fetch')], ['read', def('read')]]);
const tools = { register: (t) => { if (t && t.name === 'tool_search') tools.registered = true; return () => {}; }, visible: (ag) => (ag.__defer ? visibleA : visibleB), schemas: () => [...visibleB.values()], restrict: () => () => {}, get: (n) => def(n), execute: async () => ({ results: [] }) };
const logger = { warn: () => {} }; const systemPrompt = { section: () => () => {}, getSectionOrder: () => 1 };
const mk = (id, defer) => ({ __defer: defer, session: { id }, ctx: { tools, on, effect: (fn) => { fn(); return () => {}; }, logger, systemPrompt } });
const ctx = { tools, on, effect: (fn) => { fn(); return () => {}; }, logger, systemPrompt };
const { createToolGate } = await import(new URL('../toolgate.js', import.meta.url).href + '?t=' + Date.now());
const gate = createToolGate(ctx, { logger: () => {}, renderSdk: { ts: (s) => 'interface ToolArgsMap\n' + s.map((x) => x.name).sort().join(',') } });
const a = mk('s1', true), b = mk('s1', false);
for (const fn of hooks.get('agent/created') || []) { await fn({ agent: a }); await fn({ agent: b }); }
const p0 = gate.panelState();
ok('装上门控且首帧读到 live 会话', p0.ok === true && p0.live === true && p0.deferred === false);
const ids0 = p0.groups.map((g) => g.id).join(',');
ok('首帧里网络组是未加载', p0.groups.some((g) => g.id === 'network' && g.activated === false));
const p1 = gate.setGroup('network', true);
ok('点加载后面板展示的会话立即变已加载（旧逻辑会改到让位会话上）', p1.groups.some((g) => g.id === 'network' && g.activated === true));
ok('切换加载状态不重排列表（按钮不再从鼠标下换位置）', p1.groups.map((g) => g.id).join(',') === ids0);
const p2 = gate.setGroup('network', false);
ok('再点一次能正常切回未加载', p2.groups.some((g) => g.id === 'network' && g.activated === false));
// ---- 浏览器半边：点击后锁住，响应回来前重复点击无效，响应只应用一次 ----
let defClient = null; const sandbox = { window: { __ModuleLoader__: { load: (d) => { defClient = d; } } } };
vm.runInNewContext(fs.readFileSync(path.join(root, 'client.js'), 'utf8'), sandbox, { filename: 'client.js' });
const hookState = { list: [], effects: new Map(), pending: [], idx: 0 };
const fakeReact = {
  createElement: (type, props, ...kids) => ({ type, props: props || {}, kids: kids.flat() }),
  useState: (init) => { const i = hookState.idx++; if (!(i in hookState.list)) hookState.list[i] = init; return [hookState.list[i], (v) => { if (typeof v === 'function') hookState.list[i] = v(hookState.list[i]); else hookState.list[i] = v; }]; },
  useRef: (init) => { const i = hookState.idx++; if (!(i in hookState.list)) hookState.list[i] = { current: init }; return hookState.list[i]; },
  useEffect: (fn, deps) => { const i = hookState.idx++; if (!hookState.effects.has(i)) { hookState.effects.set(i, deps || []); hookState.pending.push(fn); } },
  Component: class { constructor(props) { this.props = props; this.state = {}; } },
};
const mod = defClient.factory((name) => name === 'react' ? fakeReact : null);
const regs = []; mod.apply({ slots: { inject: (n, fn) => { fn(); return () => {}; }, register: (meta, comp) => { regs.push({ meta, comp }); return meta; } } });
const Safe = regs.find((r) => r.meta.name === 'settings.section').comp;
const base = { ok: true, enabled: true, version: '1.2.0', groups: [{ id: 'network', label: '网络', size: 2, source: { pkg: 'x' }, activated: false, resident: false }], seam: 'surface', visible: 2, hidden: 0 };
const calls = []; let resolveAct = null;
const fetchMock = (url) => { calls.push(String(url)); if (String(url).includes('/act')) return new Promise((r) => { resolveAct = r; }); return Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify(base) }); };
const draw = () => { hookState.idx = 0; const el = new Safe({}).render(); const tree = el.type(el.props); while (hookState.pending.length) hookState.pending.shift()(); return tree; };
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const buttons = (tree, out = []) => { if (!tree || typeof tree !== 'object') return out; if (tree.type === 'button') out.push(tree); for (const k of tree.kids || []) buttons(k, out); return out; };
const label = (b) => (b.kids || []).join('');
const find = (tree, text) => buttons(tree).find((b) => label(b) === text);
globalThis.fetch = fetchMock; sandbox.fetch = fetchMock;
let tree = draw(); await flush(); calls.length = 0; tree = draw();
const b1 = find(tree, '加载'); ok('首帧渲染出可点的「加载」按钮', !!b1 && b1.props.disabled === false);
b1.props.onClick();
ok('点击后发出 1 次 toolgroup 请求', calls.length === 1 && calls[0].includes('toolgroup'));
tree = draw(); const mid = find(tree, '处理中'); ok('请求途中按钮显示「处理中」且禁用', !!mid && mid.props.disabled === true);
if (mid) mid.props.onClick(); ok('请求未完成时的重复点击不会再发请求', calls.length === 1);
const activatedBase = { ...base, groups: [{ ...base.groups[0], activated: true }] };
resolveAct({ ok: true, status: 200, text: async () => JSON.stringify(activatedBase) }); await flush(); tree = draw();
ok('响应回来后按钮只切换一次并显示「已加载」', !!find(tree, '已加载') && !find(tree, '加载'));
ok('没有额外请求把状态又覆盖回去', calls.length === 1);
const b2 = find(tree, '已加载'); b2.props.onClick(); ok('再次点击「已加载」发 1 次卸载请求', calls.length === 2 && calls[1].includes('toolgroup'));
resolveAct({ ok: true, status: 200, text: async () => JSON.stringify(base) }); await flush(); tree = draw();
ok('卸载响应回来稳定停在「加载」', !!find(tree, '加载') && calls.length === 2);
console.log('\nRESULT ' + (fail ? 'FAIL' : 'PASS') + '  ' + pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
