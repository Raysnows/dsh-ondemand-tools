process.env.DTG_PLUGIN_URL = process.env.DTG_PLUGIN_URL || new URL('..', import.meta.url).href.replace(/\/$/, '');
// toolgate-dsh04.mjs — DSH 0.4 的 tools:sdk 新格式（Available `run_code` tool `name` 块）回归（2026-12-24）
// 旧格式靠 interface ToolArgsMap 识别语言与删条目；0.4 换了格式后 lang 认不出，整段 146K 全量声明直接放行。
// 跑法：node tests/toolgate-dsh04.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'agiep-dsh04-tg-'));
const seed = path.join(process.env.DSH_HOME, 'dsh-ondemand-tools.json');
fs.writeFileSync(seed, JSON.stringify({ cfgVersion: 13, enabled: true, seam: 'surface', residentGroups: ['core'], presetGroups: {}, decayTurns: 0, activated: {}, usage: {} }), 'utf8');
const { createToolGate } = await import(process.env.DTG_PLUGIN_URL + '/toolgate.js');
const { parseSdkEntries, filterSdkTools } = await import(process.env.DTG_PLUGIN_URL + '/sdkfold.js');
const NAMES = ['read', 'web_fetch', 'document_render'];
const def = (name) => ({ name, description: name + ' desc', parameters: { type: 'object', properties: { x: { type: 'string' } } }, output: { schema: {} } });
const allSchemas = NAMES.map((n) => ({ ...def(n), output: {} }));
const render = (schemas) => {
  const pre = '## Writing code for run_code\n\n`run_code` takes two required arguments.\n\n```ts\ntype JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }\n```\n';
  const blocks = [...schemas].sort((a, b) => a.name.localeCompare(b.name)).map((s) =>
    'Available `run_code` tool `' + s.name + '`:\n\n' + s.description + '\n```ts\ntools.' + s.name + ': (args: { x?: string }) => Promise<{}>\n```');
  return pre + '\n' + blocks.join('\n\n\n');
};
const fullText = render(allSchemas);
const fails = [];
const check = (cond, msg) => { if (!cond) fails.push(msg); };

// 1) 纯函数：新格式能解析、能删块且保留的就是原字节
const entries = parseSdkEntries(fullText);
check(entries.length === NAMES.length, '新格式应解析出 ' + NAMES.length + ' 条，实际 ' + entries.length);
check(entries.every((e) => e.map === 'args'), '新格式条目的 map 应为 args');
const keptBlock = fullText.split('\n').slice(entries.find((e) => e.name === 'read').start, entries.find((e) => e.name === 'read').end + 1).join('\n');
const filt = filterSdkTools(fullText, ['read']);
check(filt.removed.length === 2, '应删掉 2 条，实际 ' + filt.removed.length);
check(filt.text.includes(keptBlock), '保留条目应逐字节不变');
check(!filt.text.includes('Available `run_code` tool `web_fetch`:'), '被删条目不应残留');

// 2) 装配钩子：冷启动（没有 agent/created，模拟热重载后）也要按新格式过滤；上下文按 0.4 的 { agent, session, scope, toolStep }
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
const ag = { session: { id: 'dsh04-tg-1', agentPreset: 'ptc' }, ctx: { tools, on, effect: ctx.effect, logger, systemPrompt } };
const gate = createToolGate(ctx, { logger: (m) => { console.log('WARN ' + m); }, renderSdk: { ts: render } });
const assembly = { sections: [{ name: 'tools:sdk', text: fullText }], contexts: [], variables: {} };
const hook = (hooks.get('system-prompt/assemble') || [])[0];
check(typeof hook === 'function', '没有注册 system-prompt/assemble');
if (hook) {
  const out = await hook(assembly, { agent: ag, session: ag.session, scope: ag, toolStep: {} }, async () => assembly);
  const text = String(out.sections.find((s) => s.name === 'tools:sdk').text);
  check(text !== fullText, '第一次装配没有过滤，仍是全量声明');
  check(text.includes('Available `run_code` tool `read`:'), '常驻 read 的声明应保留');
  check(!text.includes('Available `run_code` tool `web_fetch`:'), '未加载组 web_fetch 的声明应被删掉');
  check(!text.includes('Available `run_code` tool `document_render`:'), '未加载组 document_render 的声明应被删掉');
  check(text.startsWith('## Writing code for run_code'), 'preamble 应原样保留');
  const out2 = await hook(assembly, { agent: ag, session: ag.session, scope: ag, toolStep: {} }, async () => assembly);
  check(String(out2.sections[0].text) === text, '第二次装配结果应稳定');
  check(gate.panelState().seam === 'surface', 'seam 应保持 surface');
  check(gate.panelState().hidden >= 2, '应记录至少 2 个隐藏工具');
}
console.log(fails.length ? 'FAIL ' + fails.join(' | ') : 'PASS DSH 0.4 新格式 tools:sdk 能识别语言、按条目过滤且保留字节不变');
process.exit(fails.length ? 1 : 0);