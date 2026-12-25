process.env.DTG_PLUGIN_URL = process.env.DTG_PLUGIN_URL || new URL('..', import.meta.url).href.replace(/\/$/, '');

// toolgate 在 DSH 0.3 的回归：
// 1) 宿主没有 tools.view，只有 tools.visible(agent)：门控要能建目录/分组；
// 2) 没有 tools.schemas，但 visible 的 ToolDefinition 能投影出 schema：surface 接缝要能重渲染 tools:sdk；
// 3) surface 不能退回 restrict（0.3 的 PTC 根注册表不认 restrict，藏了声明还在，提示词更大）；
// 4) office_* → document_* 的 cfgVersion 12 迁移。
// 跑法：node tests/toolgate-dsh03.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'agiep-03-'));
process.env.DSH_HOME = HOME;

const legacy = {
  cfgVersion: 11,
  enabled: true,
  mode: 'active',
  searchName: 'tool_search',
  residentGroups: ['core'],
  presetGroups: {},
  decayTurns: 0,
  seam: 'surface',
  groups: { office: { name: 'Office', prefix: ['office_'] } },
  aliases: { '做PPT': 'office_render', '表格': 'office_render' },
  activated: {},
  usage: {},
};
fs.writeFileSync(path.join(HOME, 'dsh-ondemand-tools.json'), JSON.stringify(legacy), 'utf8');

const { createToolGate } = await import(process.env.DTG_PLUGIN_URL + '/toolgate.js?t=' + Date.now());

const handlers = new Map();
const on = (ev, fn) => { if (!handlers.has(ev)) handlers.set(ev, []); handlers.get(ev).push(fn); return () => {}; };
const def = (name, description) => ({ name, description, parameters: { type: 'object', properties: {} }, output: { schema: {} } });
const visible = new Map([
  ['read', def('read', 'read a file')],
  ['web_fetch', def('web_fetch', 'fetch')],
  ['document_render', def('document_render', 'render a doc')],
]);
let restrictCalls = 0;
let lastDeny = null;
const tools = {
  register: () => () => {},
  visible: () => visible,
  restrict: ({ deny }) => { restrictCalls++; lastDeny = [...deny]; return () => {}; },
  execute: async () => ({}),
};
const warnings = [];
const logger = { warn: (m) => { warnings.push(String(m)); } };
const sysPrompt = { section: () => () => {}, getSectionOrder: () => 1 };
const mkCtx = (t) => ({
  tools: t, on, logger, systemPrompt: sysPrompt,
  effect: (fn) => { const d = fn(); if (typeof d === 'function') d(); return () => {}; },
});
const render = (schemas) => 'interface ToolArgsMap\n' + schemas.map((s) => s.name).sort().join(',');
const gate = createToolGate(mkCtx(tools), { logger: (m) => warnings.push(String(m)), renderSdk: { ts: render } });

const agent = { session: { id: 's03', agentPreset: 'ptc' }, ctx: { tools, on, logger, systemPrompt: sysPrompt } };
for (const fn of handlers.get('agent/created') || []) await fn({ agent });
await new Promise((r) => setTimeout(r, 30));

// surface 重渲染：宿主当前这段是全集，门控应只留 eager（read / tool_search / tool_call）。
const assembly = { sections: [{ name: 'tools:sdk', text: render([...visible.values()]) }], contexts: [], variables: {} };
let out = assembly;
for (const fn of handlers.get('system-prompt/assemble') || []) {
  out = await fn(assembly, { scope: agent }, async () => assembly);
}
const text = (out.sections.find((s) => s.name === 'tools:sdk') || {}).text || '';

const panel = gate.panelState();
const saved = JSON.parse(fs.readFileSync(path.join(HOME, 'dsh-ondemand-tools.json'), 'utf8'));
const officeGroup = panel.groups.find((g) => g.id === 'office');
const fails = [];
if (panel.seam !== 'surface') fails.push('有 visible 时 surface 应保留，实际 ' + panel.seam);
if (restrictCalls !== 0) fails.push('surface 不该调 restrict，实际 ' + restrictCalls);
if (!text.includes('read')) fails.push('重渲染后的段里没有 read：' + text);
if (text.includes('web_fetch')) fails.push('重渲染后的段里仍声明了 web_fetch');
if (text.includes('document_render')) fails.push('重渲染后的段里仍声明了 document_render');
if (saved.cfgVersion !== 13) fails.push('cfgVersion 应升到 13，实际 ' + saved.cfgVersion);
if (!saved.groups || !saved.groups.office || !saved.groups.office.prefix.includes('document_')) fails.push('office 组前缀没补 document_');
if (!saved.aliases || saved.aliases['做PPT'] !== 'document_render') fails.push('别名没改成 document_render');
if (!officeGroup || !officeGroup.sample.includes('document_render')) fails.push('document_render 没归进 Office 组');

// 宿主连 visible 都没有：这时才退回 restrict。
const bareTools = { register: () => () => {}, restrict: () => { restrictCalls++; return () => {}; }, execute: async () => ({}) };
const gate2 = createToolGate(mkCtx(bareTools), { logger: (m) => warnings.push(String(m)) });
const agent2 = { session: { id: 's03b', agentPreset: 'ptc' }, ctx: { tools: bareTools, on, logger, systemPrompt: sysPrompt } };
for (const fn of handlers.get('agent/created') || []) await fn({ agent: agent2 });
if (gate2.panelState().seam !== 'restrict') fails.push('两者都没有时应退回 restrict，实际 ' + gate2.panelState().seam);
if (!warnings.some((w) => w.includes('surface') && w.includes('restrict'))) fails.push('没有 surface 回退告警');

console.log(JSON.stringify({ seam: panel.seam, text, hidden: lastDeny, cfgVersion: saved.cfgVersion, officePrefix: saved.groups.office.prefix, sample: officeGroup && officeGroup.sample, warnings }, null, 1));
console.log(fails.length ? 'FAIL ' + fails.join(' | ') : 'PASS 0.3 宿主：visible 适配 / surface 从 visible 投影 schema 重渲染 / office 迁移');
process.exit(fails.length ? 1 : 0);
