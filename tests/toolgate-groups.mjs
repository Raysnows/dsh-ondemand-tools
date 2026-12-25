process.env.DTG_PLUGIN_URL = process.env.DTG_PLUGIN_URL || new URL('..', import.meta.url).href.replace(/\/$/, '');
// 工具分组覆盖测试（2026-12-14）：当前宿主出现的工具都该有实名分组，不再出现「未登记来源」。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
const here = path.dirname(fileURLToPath(import.meta.url));
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'agiep-tgg-'));
fs.copyFileSync(path.join(here, 'fixtures', 'toolgate-groups-probe.mjs'), path.join(HOME, 'probe.mjs'));
const dir = fs.mkdtempSync(path.join(HOME, 'run-'));
fs.writeFileSync(path.join(dir, 'dsh-ondemand-tools.json'), JSON.stringify({ cfgVersion: 12, enabled: true, seam: 'surface', residentGroups: ['core'], presetGroups: {}, decayTurn: 0, activated: {}, usage: {} }), 'utf8');
const raw = execFileSync(process.execPath, [path.join(HOME, 'probe.mjs')], { encoding: 'utf8', env: { ...process.env, DSH_HOME: dir }, cwd: process.cwd() }).trim().split('\n').pop();
const out = JSON.parse(raw);
const unknown = out.groups.filter(g => /^未登记来源/.test(g.label) || g.id.startsWith('auto:'));
console.log(JSON.stringify(out.groups, null, 1));
if (unknown.length) { console.log('FAIL 仍有未登记分组: ' + unknown.map(g => g.id + '(' + g.size + ')').join(', ')); process.exit(1); }
console.log('PASS 所有工具都有实名分组，共 ' + out.groups.length + ' 组');