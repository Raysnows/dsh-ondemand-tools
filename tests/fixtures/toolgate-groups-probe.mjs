const { createToolGate } = await import(process.env.DTG_PLUGIN_URL + '/toolgate.js');
const hooks = new Map();
const NAMES = [
  'read','write','edit','grep','glob','pwsh','run_code','apply_patch','run_tests','verify_exemption','read_image',
  'experience_search','dialectic_check','jargon_check','team_create','subagent','send_message','list_agents','wait_agent','list_subagent_models',
  'web_search','web_fetch','read_url','read_url_batch','read_url_links','read_url_site',
  'job_list','job_output','schedule_create','session_spawn','session_list','tool_search','tool_call','plugin_manager','test_drive','drive_report','pwsh7_status',
  'document_render','diagram_read','audio_asset','motion_edit','remotion_health','mg_style','shotcraft_search','android_boot','weknora_search','cua','ui_design'
];
const tools = {
  register: () => () => {},
  view() { const v = new Map(); for (const n of NAMES) v.set(n, { name: n, description: n, parameters: { type: 'object', properties: {} } }); return { visible: v, registrations: new Map(), restrictableNames: new Set(v.keys()) }; },
  visible() { return tools.view().visible; },
  restrict() { return () => {}; },
  get(name) { return { name, output: { schema: { type: 'object' } } }; },
  execute: async () => ({ results: [] }),
};
const ag = { session: { id: 's1', agentPreset: 'ptc' }, ctx: { tools, on: (ev, fn) => { if (!hooks.has(ev)) hooks.set(ev, []); hooks.get(ev).push(fn); return () => {}; }, effect: (fn) => { fn(); return () => {}; }, logger: { warn: () => {} }, systemPrompt: { section: () => () => {}, getSectionOrder: () => 1 } } };
const ctx = { tools, on: ag.ctx.on, effect: ag.ctx.effect, logger: ag.ctx.logger, systemPrompt: ag.ctx.systemPrompt };
const gate = createToolGate(ctx, { logger: () => {}, renderSdk: { ts: () => '' } });
for (const fn of (hooks.get('agent/created') || [])) await fn({ agent: ag });
const ps = gate.panelState();
console.log(JSON.stringify({ groups: ps.groups.map(g => ({ id: g.id, label: g.label, size: g.size, source: g.source && g.source.pkg })) }));