import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { spawnSync } from 'node:child_process';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = fs.readdirSync(path.join(ROOT, 'tests')).filter((f) => f.endsWith('.mjs') && f !== 'run-all.mjs').sort();
let pass = 0, fail = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tests', f)], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
  if (r.status === 0) { pass++; console.log('PASS tests/' + f); }
  else { fail++; console.log('FAIL tests/' + f + ' (exit ' + r.status + ')'); const out = String(r.stdout || '') + '\n' + String(r.stderr || ''); const bad = out.split('\n').filter((l) => /FAIL|Error|error/.test(l)).slice(0, 6); console.log(bad.map((l) => '   ' + l.slice(0, 220)).join('\n')); }
}
console.log('\n' + pass + ' PASS / ' + fail + ' FAIL');
process.exit(fail ? 1 : 0);
