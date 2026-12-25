// config-migration.mjs — 从主插件旧 agi-toolgate.json 一次性继承到独立 dsh-toolgate.json，旧文件不动。
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dtg-mig-'));
const legacyPath = path.join(home, 'agi-toolgate.json');
fs.writeFileSync(legacyPath, JSON.stringify({ cfgVersion: 13, enabled: false, seam: 'surface', residentGroups: ['core'], presetGroups: {}, decayTurns: 0, activated: {}, usage: {} }), 'utf8');
const childCode = [
  "import { createToolGate } from " + JSON.stringify('file:///' + root.replace(/\\/g, '/') + '/toolgate.js') + ";",
  "const g = createToolGate({ tools: { register: () => () => {}, restrict: () => () => {} }, systemPrompt: { section: () => () => {} }, on: () => () => {}, effect: (f) => { f(); return () => {}; }, logger: { warn: () => {} } }, {});",
  "g.setConfig({ enabled: true });",
  "console.log(JSON.stringify({ panel: g.panelState() }));"
].join('\n');
const r = spawnSync(process.execPath, ['--input-type=module', '-e', childCode], { env: { ...process.env, DSH_HOME: home }, encoding: 'utf8' });
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n); } };
ok('子进程挂载成功', r.status === 0);
const newPath = path.join(home, 'dsh-toolgate.json');
ok('首次启动生成独立 dsh-toolgate.json', fs.existsSync(newPath));
ok('首次继承旧 enabled:false 配置后再改为 true', JSON.parse(fs.readFileSync(newPath, 'utf8')).enabled === true);
ok('旧 agi-toolgate.json 原样保留不被覆写', JSON.parse(fs.readFileSync(legacyPath, 'utf8')).enabled === false);
fs.rmSync(home, { recursive: true, force: true });
console.log('\nRESULT ' + (fail ? 'FAIL' : 'PASS') + '  ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
