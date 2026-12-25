process.env.DTG_PLUGIN_URL = process.env.DTG_PLUGIN_URL || new URL('..', import.meta.url).href.replace(/\/$/, '');
// toolgate 回归：藏工具被调时不能抛 ReferenceError，且冷却按轮次算。
// 背景：catch 块引用 try 内 const → "n is not defined"，被宿主报成工具自身失败。
// 跑法：node tests/toolgate-hook.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'agiep-tg-'));
fs.writeFileSync(path.join(HOME, 'dsh-ondemand-tools.json'), JSON.stringify({
  cfgVersion: 10, enabled: true, mode: 'active', searchName: 'tool_search',
  residentGroups: ['core'], activated: { 'session:s1': {} }, usage: { 'session:s1': {} }, decayTurns: 2,
  // 显式写空数组 = 这个模式不做全组常驻（不写的话会套用 v10 默认的 yuansheng:['*']，
  // 那样一个组都不藏，这条用例就没得测了）
  presetGroups: { yuansheng: [] },
}), 'utf8');

const probe = `
const { createToolGate } = await import(process.env.DTG_PLUGIN_URL + '/toolgate.js');
const hooks = new Map();
const NAMES = ['read','web_search','web_fetch','shotcraft_search'];
const tools = {
  register: () => () => {},
  view() { const v = new Map(); for (const n of NAMES) v.set(n, { description: n });
    return { visible: v, registrations: new Map(), restrictableNames: new Set(v.keys()) }; },
  restrict() { return () => {}; },
  execute: async () => { throw new Error('unknown tool "x": only \\\`run_code\\\` is callable directly'); },
};
const ag = { session: { id: 's1', agentPreset: 'yuansheng' }, ctx: { tools,
  on: (ev, fn) => { if (!hooks.has(ev)) hooks.set(ev, []); hooks.get(ev).push(fn); return () => {}; },
  effect: (fn) => { fn(); return () => {}; },
  logger: { warn: () => {} },
  systemPrompt: { section: () => () => {}, getSectionOrder: () => 1 } } };
const ctx = { tools, on: ag.ctx.on, effect: ag.ctx.effect, logger: ag.ctx.logger, systemPrompt: ag.ctx.systemPrompt };
const gate = createToolGate(ctx, { logger: () => {} });
for (const fn of (hooks.get('agent/created') || [])) await fn({ agent: ag });
const pre = hooks.get('tools/pre-execute') || [];
const step = hooks.get('agent/pre-step') || [];
const out = { hook: null, hookErr: null };
try {
  out.hook = await pre[0]({ name: 'shotcraft_search', arguments: {}, agent: ag, callId: 'c1' }, async () => ({ kind: 'allow' }));
} catch (e) { out.hookErr = e.name + ': ' + e.message; }
const groupOf = (name) => gate.panelState().groups.find((g) => (g.sample || []).includes(name)) || {};
const state = () => { const g = groupOf('shotcraft_search'); return { id: g.id, activated: g.activated, dropped: g.dropped }; };
out.afterLoad = state();
const runPre = async (payload) => { const dispatch = (i) => { const fn = step[i]; return fn ? fn(payload, () => dispatch(i + 1)) : Promise.resolve({ kind: 'enter' }); }; return dispatch(0); }; for (let t = 1; t <= 4; t++) await runPre({ step: 1, turn: t, agent: ag });
out.afterIdle = state();
console.log(JSON.stringify(out));
`;
fs.writeFileSync(path.join(HOME, 'probe.mjs'), probe, 'utf8');

const NODE = process.env.AGIEP_NODE || process.execPath;
let rows;
try {
  rows = JSON.parse(execFileSync(NODE, [path.join(HOME, 'probe.mjs')], {
    encoding: 'utf8', env: { ...process.env, DSH_HOME: HOME }, cwd: process.cwd(),
  }).trim().split('\n').pop());
} catch (e) {
  console.log('FAIL 子进程跑不起来：' + String(e.stderr || e.message).slice(0, 400));
  process.exit(1);
}

const fails = [];
if (rows.hookErr) fails.push('藏工具被调时抛错：' + rows.hookErr);
if (!rows.hook || rows.hook.kind !== 'deny') fails.push('藏工具没有返回 deny，而是 ' + JSON.stringify(rows.hook));
if (rows.afterLoad && rows.afterLoad.activated !== true) fails.push('刚加载的组应为已加载');
if (rows.afterIdle && rows.afterIdle.dropped !== true) fails.push('闲置超过 decayTurns 轮后应收起（现在 dropped=' + rows.afterIdle.dropped + '）');
console.log(fails.length ? 'FAIL ' + fails.join(' | ') : 'PASS 钩子不抛错、加载生效、闲置按轮次收起');
process.exit(fails.length ? 1 : 0);
