process.env.DTG_PLUGIN_URL = process.env.DTG_PLUGIN_URL || new URL('..', import.meta.url).href.replace(/\/$/, '');
// tools:sdk 压缩的回归测试（2026-12-14）。
// 目的：回答“压缩声明会不会影响插件使用”。分两层验：
//   A 执行面：压缩是纯字符串函数，不碰注册表/绑定 —— 用“零依赖、无副作用”证明。
//   B 提示词面：压完 ToolArgsMap 的工具名/参数一条不少，ToolOutputMap 干净移除，语法结构完整。
//   C 风险面：列出“描述是唯一规格来源”的工具，这些不许压 —— 测出来的名单就是白名单。
// 跑法：node tests/toolsdk-compress.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripOutputTypes, trimToolDescriptions, loadBearingTools, interfaceRange, parseSdkEntries, filterSdkTools } from '../sdkfold.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, 'fixtures', 'tools-sdk-ptc.txt');
let fail = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fail++; };

if (!fs.existsSync(fixture)) { console.log('SKIP 没有 fixture: ' + fixture); process.exit(0); }
const src = fs.readFileSync(fixture, 'utf8');

// ---- A. 纯函数、零依赖 ----
const mod = fs.readFileSync(path.join(here, '..', 'sdkfold.js'), 'utf8');
ok(!/^\s*import\s/m.test(mod), 'A1 sdkfold.js 不 import 任何宿主模块（不可能改到注册表）');
ok(!/ctx\.|tools\.register|restrict/.test(mod), 'A2 sdkfold.js 不引用 ctx/tools/restrict');

// ---- B1. 工具清单不变 ----
const argsRange = interfaceRange(src, 'ToolArgsMap');
ok(!!argsRange, 'B1 fixture 里有 ToolArgsMap');
const argsMap = src.slice(argsRange[0], argsRange[1]);
const names = (s) => [...s.matchAll(/^  ([a-z_][a-z0-9_]*): \{\}$/gm)].map((m) => m[1]);
const names1 = [...new Set([...argsMap.matchAll(/^  ([a-z_][a-z0-9_]*): \{/gm)].map((m) => m[1]))];
console.log('     工具数（fixture 原始）: ' + names1.length);

// ---- B2. 去掉 ToolOutputMap ----
const noOut = stripOutputTypes(src);
ok(!/interface ToolOutputMap/.test(noOut), 'B2.1 ToolOutputMap 已移除');
const argsAfter = noOut.slice(noOut.indexOf('interface ToolArgsMap'), noOut.indexOf('interface ToolArgsMap') + argsMap.length);
ok(argsAfter === argsMap, 'B2.2 ToolArgsMap 逐字节不变');
const braceBal = (s) => { let d = 0; for (const c of s) { if (c === '{') d++; else if (c === '}') d--; } return d; };
const codeBlock = noOut.slice(noOut.indexOf('interface ToolArgsMap'), noOut.lastIndexOf('```'));
ok(braceBal(codeBlock) === 0, 'B2.3 压缩后 TS 代码块花括号配平');
const savedOut = src.length - noOut.length;
console.log('     去掉返回值类型省: ' + savedOut + ' 字符');

// ---- B3. 压缩描述 ----
const risky = loadBearingTools(src);
const skip = risky.map((r) => r.tool);
console.log('     描述是唯一规格的工具（不许压）: ' + skip.length + ' 条 -> ' + skip.join(', '));
ok(skip.length > 0, 'B3.1 能识别出“不可压”工具（证明这个检查不是空转）');
const tr = trimToolDescriptions(noOut, { max: 120, skip });
// B3.2 用“不跳过任何工具”的全量压一遍，验证这个变换确实能压到 120 上下
const trAll = trimToolDescriptions(noOut, { max: 120, skip: [] });
const tooLong = [...trAll.text.matchAll(/^  \/\*\* (.+) \*\/$/gm)].filter((m) => m[1].length > 161).map((m) => m[1].slice(0, 30));
ok(tooLong.length === 0, 'B3.2 全量压描述后没有超过 161 字符的注释' + (tooLong.length ? '（残留: ' + tooLong.join(' / ') + '）' : ''));
// B3.3 只比较“参数骨架”：两边都去掉 /** */ 注释行后必须逐字节相等
const skeleton = (s) => s.split('\n').filter((l) => !/^  \/\*\* .+ \*\/$/.test(l)).join('\n');
const r2b = interfaceRange(tr.text, 'ToolArgsMap');
const after2 = tr.text.slice(r2b[0], r2b[1]);
ok(skeleton(after2) === skeleton(argsMap), 'B3.3 压描述不动参数类型/字段');
const names2 = [...new Set([...tr.text.matchAll(/^  ([a-z_][a-z0-9_]*): \{/gm)].map((m) => m[1]))];
ok(names2.length === names1.length, 'B3.4 工具条数不变: ' + names2.length);
const savedDesc = noOut.length - tr.text.length;
console.log('     压描述再省: ' + savedDesc + ' 字符');

// ---- C. 按条目过滤（不重渲染，直接删块）----
const entries = parseSdkEntries(src);
const argsEntries = entries.filter((e) => e.map === 'args');
const outEntries = entries.filter((e) => e.map === 'output');
ok(argsEntries.length > 100, 'C1 解析出参数条目 ' + argsEntries.length + ' 条');
ok(outEntries.length === argsEntries.length, 'C2 输出条目与参数条目一一对应');
const coreKeep = ['read', 'write', 'edit', 'grep', 'glob', 'pwsh', 'todo_write', 'skill', 'present', 'ask_user_question', 'create_goal', 'get_goal', 'update_goal'];
const filt = filterSdkTools(src, coreKeep);
ok(filt.removed.length > 80, 'C3 过滤掉 ' + filt.removed.length + ' 条非核心声明');
const keptBlocks = argsEntries.filter((e) => coreKeep.includes(e.name)).map((e) => src.split('\n').slice(e.start, e.end + 1).join('\n'));
ok(keptBlocks.every((b) => filt.text.includes(b)), 'C4 保留的条目逐字节不变（' + keptBlocks.length + ' 条）');
ok(!/android_tap_row:/.test(filt.text), 'C5 被删条目确实消失');
const fcode = filt.text.slice(filt.text.indexOf('interface ToolArgsMap'), filt.text.lastIndexOf('```'));
ok(braceBal(fcode) === 0, 'C6 过滤后花括号仍配平');
const coreCnt = (filt.text.match(/^  [a-z_][a-z0-9_]*: /gm) || []).length;
ok(coreCnt === coreKeep.length * 2, 'C7 参数+输出各留 ' + coreKeep.length + ' 条（共 ' + coreCnt + ' 行）');
console.log('     按条目过滤: ' + src.length + ' -> ' + filt.text.length + ' 字符（省 ' + ((1 - filt.text.length / src.length) * 100).toFixed(1) + '%）');

// ---- D. 总账 ----
const total = src.length - tr.text.length;
const pct = (total / src.length * 100).toFixed(1);
console.log('');
console.log('原始 ' + src.length + ' 字符 -> 压缩后 ' + tr.text.length + ' 字符，省 ' + total + ' (' + pct + '%)');
console.log('按 3.2 字符/token 估算: 约 ' + Math.round(src.length / 3.2) + ' -> ' + Math.round(tr.text.length / 3.2) + ' tokens');
if (fail) { console.log('\n失败 ' + fail + ' 项'); process.exit(1); }
console.log('\n全部通过');