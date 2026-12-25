const { createToolGate } = await import(process.env.DTG_PLUGIN_URL + '/toolgate.js');
const mode = process.argv[2];
const hooks = new Map();
const restrictCalls = [];
const NAMES = ['read', 'diagram_apply', 'web_search'];
const LONG = '对工作区里的 DrawAI 画布文档施加一组结构化编辑，并自动布局写回。支持加节点、连边、改标签、改样式、移动、删除、高亮、导出、按位图描矢量；每个操作都有自己的字段约定，ops 里一旦自带几何就不再重排，想重排请显式给 layout，未传则沿用文档里已有的坐标。ops 的每一项形如 {op:"addNode"} / {op:"addEdge"}；改接一条边用 setEdge；边上文字压线用 setLabelPos；顺序用 order；再复制一份用 duplicate；图层用 addLayer；导出用 export。';
const render = (schemas) => {
  const head = '## Writing code for run_code\n\n```ts\ninterface ToolArgsMap {\n';
  const args = schemas.map((s) => '  /** ' + s.description + ' */\n  ' + s.name + ': {\n    path?: string;\n  } & Record<string, JsonValue>;\n').join('');
  const outs = schemas.map((s) => '  ' + s.name + ': {\n    ok: boolean;\n  };\n').join('');
  return head + args + '}\n\ninterface ToolOutputMap {\n' + outs + '}\n```\n';
};
const tools = {
  register: () => () => {},
  view() {
    const v = new Map();
    for (const n of NAMES) v.set(n, { name: n, description: n === 'diagram_apply' ? LONG : n + ' desc', parameters: { type: 'object', properties: { path: { type: 'string' } } }, output: { schema: { type: 'object' } } });
    return { visible: v, registrations: new Map(), restrictableNames: new Set(v.keys()) };
  },
  visible() { return tools.view().visible; },
  restrict() { restrictCalls.push(1); return () => {}; },
  get(name) { return { name, output: { schema: { type: 'object' } } }; },
  execute: async (input) => ({ results: [{ callId: input.callId, result: { ok: true } }] }),
};
const ag = { session: { id: 's1', agentPreset: 'ptc' }, ctx: {
  tools,
  on: (ev, fn) => { if (!hooks.has(ev)) hooks.set(ev, []); hooks.get(ev).push(fn); return () => {}; },
  effect: (fn) => { fn(); return () => {}; },
  logger: { warn: () => {} },
  systemPrompt: { section: () => () => {}, getSectionOrder: () => 1 },
} };
const ctx = { tools, on: ag.ctx.on, effect: ag.ctx.effect, logger: ag.ctx.logger, systemPrompt: ag.ctx.systemPrompt };
const gate = createToolGate(ctx, { logger: () => {}, renderSdk: { ts: render } });
for (const fn of (hooks.get('agent/created') || [])) await fn({ agent: ag });
const all = NAMES.map((n) => ({ name: n, description: n === 'diagram_apply' ? LONG : n + ' desc', parameters: { type: 'object', properties: { path: { type: 'string' } } }, output: { type: 'object' } }));
const fullText = render(all);
const assemble = (hooks.get('system-prompt/assemble') || [])[0];
const mk = () => ({ sections: [{ name: 'tools:sdk', text: fullText }], contexts: [], variables: {} });
const call = async () => (await assemble(mk(), { scope: ag, toolSet: undefined }, async () => mk())).sections[0].text;
const once = await call();
const twice = await call();
const brace = (s) => { let d = 0; for (const c of s) { if (c === '{') d++; else if (c === '}') d--; } return d; };
const names = (s) => [...new Set([...s.matchAll(/^  ([a-z_][a-z0-9_]*): \{/gm)].map((m) => m[1]))];
const code = once.slice(once.indexOf('interface ToolArgsMap'), once.lastIndexOf('```'));
const out = {
  mode, restrictCalls: restrictCalls.length, changed: once !== fullText,
  noOutputMap: !/interface ToolOutputMap/.test(once),
  hasArgsMap: /interface ToolArgsMap/.test(once),
  balanced: brace(code) === 0,
  declared: names(once), idempotent: once === twice,
  longDocKept: once.includes(LONG), textLen: once.length, fullLen: fullText.length,
};
console.log(JSON.stringify(out));