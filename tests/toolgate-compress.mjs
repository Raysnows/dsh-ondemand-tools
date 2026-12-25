process.env.DTG_PLUGIN_URL = process.env.DTG_PLUGIN_URL || new URL('..', import.meta.url).href.replace(/\/$/, '');
// 压缩接缝的集成测试（2026-12-14）：tools:sdk 瘦身只改提示词文本，不动注册表、不改可见工具。
// 跑法：node tests/toolgate-compress.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'agiep-tgc-'));
const probe = fs.readFileSync(path.join(here, 'fixtures', 'toolgate-compress-probe.mjs'), 'utf8');
fs.writeFileSync(path.join(HOME, 'probe.mjs'), probe, 'utf8');

function run(on) {
  const dir = fs.mkdtempSync(path.join(HOME, 'run-'));
  fs.writeFileSync(path.join(dir, 'dsh-ondemand-tools.json'), JSON.stringify({
    cfgVersion: 12, enabled: true, mode: 'active', seam: 'surface', searchName: 'tool_search',
    residentGroups: ['core'], presetGroups: {},
    groups: { core: { name: '核心', match: ['read', 'diagram_apply'] }, network: { name: '网络', match: ['web_search'] } },
    dropOutputTypes: on, trimDescriptions: on, trimMax: 120,
    decayTurns: 0, activated: {}, usage: {},
  }), 'utf8');
  const raw = execFileSync(process.execPath, [path.join(HOME, 'probe.mjs'), on ? 'on' : 'off'], {
    encoding: 'utf8', env: { ...process.env, DSH_HOME: dir }, cwd: process.cwd(),
  }).trim().split('\n').pop();
  return JSON.parse(raw);
}

const fails = [];
let on, off;
try { on = run(true); off = run(false); } catch (e) { console.log('FAIL 子进程失败：' + String(e.stderr || e.message).slice(0, 600)); process.exit(1); }
if (!off.hasArgsMap) fails.push('关闭时应有 ToolArgsMap');
if (!on.hasArgsMap) fails.push('开启后 ToolArgsMap 必须还在');
if (!on.noOutputMap) fails.push('开启后应没有 ToolOutputMap');
if (!on.balanced) fails.push('改写后代码块花括号不配平');
if (!on.idempotent) fails.push('两次渲染结果不一致（会抖缓存）');
if (on.restrictCalls !== 0 || off.restrictCalls !== 0) fails.push('surface 模式不该调用 restrict');
if (on.declared.join(',') !== off.declared.join(',')) fails.push('声明工具集变了：' + on.declared.join(',') + ' vs ' + off.declared.join(','));
if (!on.longDocKept) fails.push('带 inline 语法的 diagram_apply 长描述被压了（应跳过）');
if (!(on.textLen < off.textLen)) fails.push('开启后应更短');
console.log(JSON.stringify({ on: { textLen: on.textLen, fullLen: on.fullLen, declared: on.declared, restrictCalls: on.restrictCalls, balanced: on.balanced }, off: { textLen: off.textLen, declared: off.declared } }, null, 1));
console.log(fails.length ? 'FAIL ' + fails.join(' | ') : 'PASS 压缩只改声明段：注册表未动、可见工具不变、不可压条目保留、结果稳定');
process.exit(fails.length ? 1 : 0);