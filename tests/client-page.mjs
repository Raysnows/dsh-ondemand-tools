// client-page.mjs — 独立设置页 client.js 注册与渲染冒烟（ModuleLoader 格式 + 无外部组件依赖）。
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let def = null;
const sandbox = { window: { __ModuleLoader__: { load: (d) => { def = d; } } } };
vm.runInNewContext(fs.readFileSync(path.join(root, 'client.js'), 'utf8'), sandbox, { filename: 'client.js' });
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n); } };
ok('client.js 经 __ModuleLoader__ 注册且 id=dsh-ondemand-tools', !!def && def.id === 'dsh-ondemand-tools');
const regs = []; const injects = [];
const fakeReact = {
  createElement: (t, p, ...kids) => ({ type: t, props: p || {}, kids }),
  useState: (v) => [v, () => {}],
  useEffect: () => {},
  useRef: (v) => ({ current: v }),
  Component: class { constructor(props) { this.props = props; this.state = {}; } },
};
const mod = def.factory((name) => name === 'react' ? fakeReact : null);
ok('导出 apply 且 inject=[slots]', typeof mod.apply === 'function' && JSON.stringify(mod.inject) === JSON.stringify(['slots']));
const ctx = { slots: { inject: (name, fn) => { injects.push(name); fn(); return () => {}; }, register: (meta, comp) => { regs.push({ meta, comp }); return meta; } } };
mod.apply(ctx);
const sec = regs.find((r) => r.meta && r.meta.name === 'settings.section' && r.meta.id === 'dsh-ondemand-tools');
ok('注册 settings.section「工具按需加载」', !!sec && sec.meta.label() === '工具按需加载');
ok('组件可正常构造渲染首帧', (() => { try { const Comp = sec.comp; const el = Comp.prototype && Comp.prototype.render ? new Comp({}).render() : Comp({}); return !!el; } catch { return false; } })());
console.log('\nRESULT ' + (fail ? 'FAIL' : 'PASS') + '  ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
