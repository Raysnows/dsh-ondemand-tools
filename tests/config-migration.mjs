// config-migration.mjs — 旧配置一次性继承到 dsh-ondemand-tools.json（旧文件原样不动）。
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + ' ' + (x || '')); } };
const toolUrl = 'file:///' + root.replace(/\\/g, '/') + '/toolgate.js';
for (const legacyName of ['agi-toolgate.json', 'dsh-toolgate.json']) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dtg-mig-'));
  const legacyPath = path.join(home, legacyName);
  fs.writeFileSync(legacyPath, JSON.stringify({ cfgVersion: 13, enabled: false, seam: 'surface', residentGroups: ['core'], presetGroups: {}, decayTurns: 0, activated: {}, usage: {} }), 'utf8');
  const childCode = [
    "import { createToolGate } from '" + toolUrl + "';",
    "const g = createToolGate({ tools: { register: () => () => {}, restrict: () => () => {} }, systemPrompt: { section: () => () => {} }, on: () => () => {}, effect: (f) => { f(); return () => {}; }, logger: { warn: () => {} } }, {});",
    "g.setConfig({ enabled: true });",
  ].join('\n');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', childCode], { env: { ...process.env, DSH_HOME: home }, encoding: 'utf8' });
  const newPath = path.join(home, 'dsh-ondemand-tools.json');
  ok('来自 ' + legacyName + ' 的子进程挂载并生成新配置', r.status === 0 && fs.existsSync(newPath), r.stderr.slice(-200));
  ok('来自 ' + legacyName + ' 的配置内容被继承且后续只写新文件', JSON.parse(fs.readFileSync(newPath, 'utf8')).enabled === true && JSON.parse(fs.readFileSync(legacyPath, 'utf8')).enabled === false);
  fs.rmSync(home, { recursive: true, force: true });
}
// 两个旧文件同时存在时优先 dsh-toolgate.json（离最新更近）
{
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dtg-mig-both-'));
  fs.writeFileSync(path.join(home, 'agi-toolgate.json'), JSON.stringify({ enabled: false }), 'utf8');
  fs.writeFileSync(path.join(home, 'dsh-toolgate.json'), JSON.stringify({ enabled: true }), 'utf8');
  const child = "import { createToolGate } from '" + toolUrl + "'; createToolGate({ tools: { register: () => () => {} }, systemPrompt: { section: () => () => {} }, on: () => () => {}, effect: (f) => { f(); return () => {}; } }, {});";
  spawnSync(process.execPath, ['--input-type=module', '-e', child], { env: { ...process.env, DSH_HOME: home }, encoding: 'utf8' });
  ok('同时有两个旧文件时优先继承较新的 dsh-toolgate.json', JSON.parse(fs.readFileSync(path.join(home, 'dsh-ondemand-tools.json'), 'utf8')).enabled === true);
  fs.rmSync(home, { recursive: true, force: true });
}
console.log('\nRESULT ' + (fail ? 'FAIL' : 'PASS') + '  ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
