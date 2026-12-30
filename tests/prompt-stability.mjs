process.env.DTG_PLUGIN_URL = process.env.DTG_PLUGIN_URL || new URL('..', import.meta.url).href.replace(/\/$/, '');
// prompt-stability.mjs — surface 模式系统提示词稳定性回归（2026-12-26）
// 现场：重启后工具定义只有 1.2K，但系统提示词仍约 65.9K。原因是 DSH 会把变化后的系统提示词作为新的
// system/message 追加进会话历史，压缩前旧消息一直保留。旧实现按 agent/会话的已加载分组改写 tools:sdk 与提示段，
// 同一会话里不同 agent 交替装配时会在历史里累积多份 24K 级别的大声明。
// 本测试用真实 0.4 fixture（120 个工具）验证：无论 agent 预设、可见工具、已加载分组怎么变，
// tools:sdk 与提示段都逐字节一致：surface 恒定保留常驻组声明（核心 + 经验库）+ tool_search。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ondemand-prompt-'));
fs.writeFileSync(path.join(process.env.DSH_HOME, 'dsh-ondemand-tools.json'), JSON.stringify({ cfgVersion: 13, enabled: true, mode: 'active', seam: 'surface', residentGroups: ['core'], presetGroups: { yuansheng: ['*'] }, dropOutputTypes: false, trimDescriptions: false, decayTurns: 0, activated: {}, usage: {} }), 'utf8');
const { createToolGate } = await import(new URL('../toolgate.js', import.meta.url).href + '?t=' + Date.now());
const { parseSdkEntries } = await import('../sdkfold.js');
const fixture = fs.readFileSync(path.join(here, 'fixtures', 'tools-sdk-ptc.txt'), 'utf8');
const fixtureNames = [...new Set(parseSdkEntries(fixture).map((e) => e.name))];
const fails = [];
const check = (cond, msg) => { if (!cond) fails.push(msg); };
check(fixtureNames.length > 100, 'fixture 应含 100+ 工具，实际 ' + fixtureNames.length);
check(fixtureNames.includes('tool_search'), 'fixture 应含 tool_search 声明');
const hooks = new Map();
const sections = [];
const on = (ev, fn) => { if (!hooks.has(ev)) hooks.set(ev, []); hooks.get(ev).push(fn); return () => {}; };
const def = (name) => ({ name, description: name + ' desc', parameters: { type: 'object', properties: {} }, output: { schema: {} } });
const tools = {
  register: () => () => {},
  visible: () => new Map(fixtureNames.map((n) => [n, def(n)])),
  restrict: () => () => {},
  get: (n) => def(n),
  execute: async () => ({ results: [] }),
};
const logger = { warn: () => {} };
const systemPrompt = { section: (d) => { sections.push(d); return () => {}; }, getSectionOrder: () => 1 };
const ctx = { tools, on, effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {}; }, logger, systemPrompt };
const mk = (id, preset) => ({ session: { id, agentPreset: preset }, ctx: { tools, on, effect: ctx.effect, logger, systemPrompt } });
const gate = createToolGate(ctx, { logger: () => {}, renderSdk: { ts: () => { throw new Error('fixture 是 TS 旧格式，不应回退到渲染器'); } } });
const agA = mk('stable-session', 'ptc');
const agB = mk('stable-session', 'yuansheng');
for (const fn of hooks.get('agent/created') || []) { await fn({ agent: agA }); await fn({ agent: agB }); }
const promptSec = sections.find((s) => s.name === 'dsh-ondemand-tools:prompt');
check(!!promptSec, '应注册 dsh-ondemand-tools:prompt');
let promptA = '', promptB = '', promptOther = '';
if (promptSec) {
  promptA = promptSec.text({ agent: agA, session: agA.session, scope: agA });
  promptB = promptSec.text({ agent: agB, session: agB.session, scope: agB });
  promptOther = promptSec.text({ agent: { session: { id: 'unknown-session', agentPreset: 'other' } }, session: { id: 'unknown-session' } });
}
check(promptA === promptB && promptA === promptOther, '提示段应不随 agent/预设/会话变化');
check(promptA.includes('tool_search') && promptA.includes('run_code'), '提示段应说明用 tool_search 查参数、run_code 直调');
check(!/其余 \d+ 组是「/.test(promptA), '提示段不应带会变化的组表');
const hook = (hooks.get('system-prompt/assemble') || [])[0];
check(typeof hook === 'function', '应注册 system-prompt/assemble 钩子');
check(promptA.includes('不需要 tool_call') && promptA.includes('连续两次查不到'), '提示段应强化找不到工具时先查、别硬凑的规则');
const assembly = () => ({ sections: [{ name: 'tools:sdk', text: fixture }], contexts: [], variables: {} });
const run = async (ag) => hook(assembly(), { agent: ag, session: ag.session, scope: ag, toolStep: {} }, async () => assembly());
let outA = '', outB = '', outUnknown = '', outAfterGroup = '';
if (hook) {
  const a = await run(agA);
  const b = await run(agB);
  const u = await run(mk('never-created-session', 'other'));
  outA = String(a.sections.find((s) => s.name === 'tools:sdk').text);
  outB = String(b.sections.find((s) => s.name === 'tools:sdk').text);
  outUnknown = String(u.sections.find((s) => s.name === 'tools:sdk').text);
  const live = gate.panelState();
  const grp = (live.groups || []).find((g) => !g.resident && g.activated === false);
  if (grp) {
    gate.setGroup(grp.id, true);
    const c = await run(agA);
    outAfterGroup = String(c.sections.find((s) => s.name === 'tools:sdk').text);
  } else {
    outAfterGroup = outA;
  }
}
check(outA !== fixture, '装配没有过滤全量 tools:sdk');
check(outA === outB, '两个不同预设 agent 的 tools:sdk 不一致，会触发系统提示词追加');
check(outA === outUnknown, '未创建 state 的会话装配结果与已创建会话不一致');
check(outAfterGroup === outA, '加载一个分组后 tools:sdk 变化，会触发系统提示词追加');
const kept = [...new Set(parseSdkEntries(outA).map((e) => e.name))];
const RESIDENT_NAMES = ['read','write','edit','grep','glob','pwsh','bash','run_code','working_directory','load_workspace_dependencies','todo_write','skill','present','ask_user_question','create_goal','get_goal','update_goal','compress','decompress','search_context','tool_search','tool_call','gate_probe','apply_patch','run_tests','verify_exemption','read_image','experience_search','experience_recall','experience_learn','experience_manage'];
const wantKept = fixtureNames.filter((n) => RESIDENT_NAMES.includes(n)).sort();
check(wantKept.includes('tool_search') && wantKept.includes('read') && wantKept.includes('experience_learn'), 'fixture 应覆盖核心 + 经验库工具');
check(JSON.stringify([...kept].sort()) === JSON.stringify(wantKept), 'surface 声明应只留常驻组（核心 + 经验库）+ tool_search，实际 [' + kept.join(',') + ']');
check(outA.length < fixture.length * 0.30, '声明应明显短于全量: ' + fixture.length + ' -> ' + outA.length);
check(gate.states.size >= 2, '装配时应为两个 agent 补装 state，实际 ' + gate.states.size);
check(gate.panelState().seam === 'surface', 'seam 应保持 surface');
console.log('     声明 ' + fixture.length + ' -> ' + outA.length + ' 字符，保留 ' + kept.length + ' 个工具（常驻核心+经验库+tool_search）；提示段 ' + promptA.length + ' 字符');
console.log(fails.length ? 'FAIL ' + fails.join(' | ') : 'PASS surface 系统提示词与工具声明在多 agent、加载分组变化下逐字节稳定');
process.exit(fails.length ? 1 : 0);
