process.env.DTG_PLUGIN_URL = process.env.DTG_PLUGIN_URL || new URL('..', import.meta.url).href.replace(/\/$/, '');
// 技能目录增量回归（2026-12-18）：
// 宿主 dsh-tool-skill 在目录变化时把整份目录（8–13k 字符）作为 user/message 再发一次。
// toolgate 的 agent/pre-step 外层钩子把它改写成增量：只列新增/修改/移除 + 当前全部名字，
// source.entries 保持不动（宿主还要用它算 digest / catalogHistory）。
// 断言：第一次更新写成增量；没有可见的完整目录时不压缩（保留宿主原文，压缩后也能重新发全量）。
// 跑法：node tests/skill-catalog-delta.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const { buildCatalogDelta } = await import(process.env.DTG_PLUGIN_URL + '/catalogdelta.js');
process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'agiep-catdelta-'));
fs.writeFileSync(path.join(process.env.DSH_HOME, 'dsh-ondemand-tools.json'), JSON.stringify({ cfgVersion: 13, enabled: true, seam: 'surface', residentGroups: ['core'], presetGroups: {}, decayTurns: 0, activated: {}, usage: {} }), 'utf8');
const { createToolGate } = await import(process.env.DTG_PLUGIN_URL + '/toolgate.js');
const long = (s) => (s + ' ').repeat(30).trim();
const keeps = Array.from({ length: 10 }, (_, i) => ({ name: 'keep' + i, description: long('keep skill ' + i) }));
const prevEntries = [
  { name: 'read', description: 'read a file' },
  { name: 'old', description: 'old skill' },
  { name: 'same', description: 'same desc' },
  ...keeps,
];
const nextEntries = [
  { name: 'read', description: long('read a file or a list') },
  { name: 'same', description: 'same desc' },
  { name: 'new', description: long('new skill desc') },
  ...keeps,
];
const fullText = (entries) => ['<system-reminder>', 'The available skill catalog changed. This complete catalog replaces every earlier available-skills list in this session:', '', '<available_skills>', ...entries.map((e) => '- `' + e.name + '`: ' + e.description), '</available_skills>', '', 'Use only names in this replacement catalog.', '</system-reminder>'].join('\n');
const prevText = fullText(prevEntries);
const hostText = fullText(nextEntries);
const prevEvent = { type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: prevText }], source: { kind: 'skill-catalog', form: 'catalog', entries: prevEntries } } };
function build(prevVisible) {
  const pre = [];
  const on = (ev, fn, opts) => { if (ev === 'agent/pre-step') { if (opts && opts.prepend) pre.unshift(fn); else pre.push(fn); } return () => {}; };
  const tools = { register: () => () => {}, restrict: () => () => {}, visible: () => new Map(), get: () => null, execute: async () => ({ results: [] }) };
  const logger = { warn: () => {} };
  const systemPrompt = { section: () => () => {}, getSectionOrder: () => 1 };
  const ctx = { tools, on, effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {}; }, logger, systemPrompt };
  const ag = { session: { id: prevVisible ? 'cat-visible' : 'cat-none', surface: { nodes: prevVisible ? [1] : [] }, eventAt: (seq) => (prevVisible && seq === 1 ? prevEvent : undefined) }, ctx: { tools, on, effect: ctx.effect, logger, systemPrompt } };
  const gate = createToolGate(ctx, { logger: () => {}, renderSdk: { ts: () => '' } });
  // 模拟宿主 dsh-tool-skill：排在后面（在 next() 返回之后加整份目录消息）。
  pre.push(async (payload, next) => { const d = await next(); return { ...d, messages: [...(d.messages || []), { role: 'user', id: 'cat-2', content: [{ type: 'text', text: hostText }], source: { kind: 'skill-catalog', form: 'catalog', update: true, entries: nextEntries } }] }; });
  const defaultDecision = { kind: 'enter', messages: [] };
  const dispatch = (i, payload) => i >= pre.length ? Promise.resolve(defaultDecision) : pre[i](payload, () => dispatch(i + 1, payload));
  return { gate, ag, pre, dispatch };
}
const fails = [];
// 1) 有可见完整目录 → 被改写成增量
{
  const { ag, pre, dispatch } = build(true);
  if (!pre.length) fails.push('toolgate 没有注册 agent/pre-step');
  const out = await dispatch(0, { agent: ag });
  const msg = out.messages.find((m) => m.source && m.source.kind === 'skill-catalog');
  const text = msg ? msg.content[0].text : '';
  if (text === hostText) fails.push('没有压缩：仍是宿主整份目录');
  if (msg && msg.source.entries.length !== nextEntries.length) fails.push('source.entries 应保持完整 ' + nextEntries.length + ' 条');
  if (msg && JSON.stringify(msg.source.entries) !== JSON.stringify(nextEntries)) fails.push('source.entries 被改了（宿主 digest 会错）');
  if (!text.includes('新增：') || !text.includes('new skill desc')) fails.push('增量里缺新增项');
  if (!text.includes('修改：') || !text.includes('read a file or a list')) fails.push('增量里缺修改项');
  if (!text.includes('移除') || !text.includes('`old`')) fails.push('增量里缺删除项');
  if (!text.includes('当前技能名（' + nextEntries.length + ' 个）') || !text.includes('same')) fails.push('增量里缺当前全部技能名');
  if (text.includes('old skill')) fails.push('增量不该带未变的旧描述');
  if (text.length >= hostText.length * 0.8) fails.push('增量没有明显变短：' + text.length + ' vs ' + hostText.length);
  console.log('visible: host', hostText.length, '→ delta', text.length);
}
// 2) 没有可见完整目录（例如刚压缩过）→ 不压缩，保留宿主全量
{
  const { ag, pre, dispatch } = build(false);
  const out = await dispatch(0, { agent: ag });
  const msg = out.messages.find((m) => m.source && m.source.kind === 'skill-catalog');
  if (!msg || msg.content[0].text !== hostText) fails.push('没有可见完整目录时不该压缩（应保留宿主全量）');
}
// 3) 纯函数：不值得（变化太大，省不到 20%）→ null
{
  const bigPrev = Array.from({ length: 30 }, (_, i) => ({ name: 'p' + i, description: 'old desc ' + i }));
  const bigNext = Array.from({ length: 30 }, (_, i) => ({ name: 'p' + i, description: 'new desc ' + i }));
  if (buildCatalogDelta(bigPrev, bigNext, fullText(bigNext)) !== null) fails.push('变化太大时应返回 null（退回宿主全量）');
}
console.log(fails.length ? 'FAIL ' + fails.join(' | ') : 'PASS 技能目录更新压成增量；无可叠加的完整目录时保留宿主全量');
process.exit(fails.length ? 1 : 0);