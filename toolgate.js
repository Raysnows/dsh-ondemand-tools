// 工具按需加载（自研）：常驻核心工具，其余按组藏到 tool_search 后面。
// 依据 dsh-lazy-tools@0.2.1 的实测行为：restrict({deny}) 藏工具、view(agent) 拿受限后的表、
// tools/pre-execute 拦下直接调用并顺手加载。与它的区别：
//   1) 核心工具写死保护名单，任何配置都不会被藏；
//   2) 作用域只有两档：仅当前会话 / 全局（没有 cwd 这一档）；
//   3) 关掉插件时立即撤掉 restrict，工具表恢复全量，不用重启。
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync, readdirSync, statSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripOutputTypes, trimToolDescriptions, loadBearingTools, parseSdkEntries, filterSdkTools } from './sdkfold.js'
import { buildCatalogDelta } from './catalogdelta.js'

const SEARCH = 'tool_search'
const CALL = 'tool_call'
// 认 DSH_HOME：不认的话，任何用临时目录跑的用例都会写进真实用户配置（这件事真的发生过一次）
const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const CONFIG_PATH = join(DSH_HOME, 'dsh-ondemand-tools.json')
const LEGACY_CONFIG_PATHS = [join(DSH_HOME, 'dsh-toolgate.json'), join(DSH_HOME, 'agi-toolgate.json')]

/**
 * 保护名单：只放内置核心与门控自身。
 * 本插件自己的 experience_* / dialectic_* / jargon_* / team_* 不在这里——
 * 旧版把 20 个 AGI 工具也写了进来，结果首轮没加载任何组就先常驻 8.4k 字符声明（36 个工具），
 * 「常驻只放内置核心」这句话在注释里成立、在行为上不成立。AGI 工具归 agi 组，按需加载。
 */
export const CORE_PROTECT = [
  'read', 'write', 'edit', 'grep', 'glob', 'pwsh', 'bash', 'run_code',
  'working_directory', 'load_workspace_dependencies', 'todo_write', 'skill', 'present', 'ask_user_question',
  'create_goal', 'get_goal', 'update_goal',
  'compress', 'decompress', 'search_context',
  SEARCH, 'tool_call', 'gate_probe',
]

/**
 * 真·来源索引：扫 profile 的 node_modules，把每个插件包里注册的工具名抓出来。
 * 宿主不给注册来源（view().registrations 只有 definition 和 when），只能由插件包自己认领。
 * 结果缓存 60 秒：装了新插件不用改配置，重新打开面板就会重新扫。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
let srcIndex = { at: 0, key: '', map: new Map() }
/**
 * 真·来源索引：只扫 node_modules（跟随 link: 符号链接并用 realpath 去重）。
 * 强证据优先：先收 `.register({ ... name: 'xxx' })` 注册调用块里的名字，避免把分组配置/说明文字里的工具名错算给别人；
 * 弱兜底只认 `name: 'xxx'` 字段写法。缓存按「工具名集合 key + 30 秒 TTL」失效：新装/移除工具导致工具集变化立刻重扫。
 */
export function scanToolSources(wanted, opts = {}) {
  const now = Date.now()
  const key = wanted.slice().sort().join('\u0001')
  if (!opts.force && srcIndex.key === key && now - srcIndex.at < 30_000) return srcIndex.map
  const strong = new Map()
  const literal = new Map()
  const want = new Set(wanted)
  const roots = []
  const addRoot = (r) => { if (r && existsSync(r) && !roots.includes(r)) roots.push(r) }
  // 从本模块位置向上收集所有祖先 node_modules（兼容 pnpm .pnpm 虚拟目录与 hoisted 两种布局）
  for (let d = HERE; ; d = dirname(d)) {
    if (d.endsWith('node_modules')) addRoot(d)
    const next = dirname(d)
    if (!next || next === d) break
  }
  // 再补 pnpm 虚拟商店里未提升到顶层 node_modules 的插件包目录
  for (const r of [...roots]) {
    try {
      const pnpmDir = join(r, '.pnpm')
      if (!existsSync(pnpmDir)) continue
      for (const e of readdirSync(pnpmDir, { withFileTypes: true })) {
        if (e.name.startsWith('.') || !/dsh/i.test(e.name)) continue
        addRoot(join(pnpmDir, e.name, 'node_modules'))
      }
    } catch {}
  }
  try { addRoot(join(HERE, 'node_modules')) } catch {}
  if (!roots.length) { srcIndex = { at: now, key, map: new Map() }; return srcIndex.map }
  const seenDirs = new Set()
  const visit = function (dir, depth) {
    let real = dir
    try { real = realpathSync(dir) } catch { return }
    if (seenDirs.has(real)) return
    seenDirs.add(real)
    let entries = []
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const name = e.name
      if (!name || name.startsWith('.') || name === 'test' || name === 'tests' || name === '__tests__' || name === 'fixtures' || name === 'node_modules') continue
      let isDir = e.isDirectory()
      if (!isDir && e.isSymbolicLink()) { try { isDir = statSync(join(dir, name)).isDirectory() } catch { isDir = false } }
      if (!isDir) continue
      const sub = join(dir, name)
      if (name.startsWith('@') && depth < 1) { visit(sub, depth + 1); continue }
      let pkg = '', isPlugin = false
      try {
        const pj = JSON.parse(readFileSync(join(sub, 'package.json'), 'utf8'))
        pkg = String(pj.name || '')
        isPlugin = !!pj.dsh || /^(@[^/]+\/)?dsh-/.test(pkg)
      } catch { pkg = '' }
      if (!pkg || !isPlugin) continue
      const files = []
      const collect = function (d, d2) {
        let list = []
        try { list = readdirSync(d, { withFileTypes: true }) } catch { return }
        for (const x of list) {
          if (x.name.startsWith('.') || x.name === 'node_modules' || x.name === 'test' || x.name === 'tests' || x.name === '__tests__' || x.name === 'fixtures') continue
          const full = join(d, x.name)
          if (x.isDirectory() || x.isSymbolicLink()) { try { if (statSync(full).isDirectory() && d2 < 3) collect(full, d2 + 1) } catch {} continue }
          if (!/\.(js|mjs|cjs)$/.test(x.name)) continue
          try { if (statSync(full).size > 3 * 1024 * 1024) continue } catch { continue }
          files.push(full)
        }
      }
      collect(sub, 0)
      for (const file of files) {
        let text = ''
        try { text = readFileSync(file, 'utf8') } catch { continue }
        let m
        const strongRe = /\.register\(\s*\{[\s\S]{0,500}?\bname:\s*['"]([a-z][a-z0-9_]{2,60})['"]/g
        while ((m = strongRe.exec(text))) { const n = m[1]; if (want.has(n) && !strong.has(n)) strong.set(n, pkg) }
        const litRe = /\bname:\s*['"]([a-z][a-z0-9_]{2,60})['"]/g
        while ((m = litRe.exec(text))) { const n = m[1]; if (want.has(n) && !strong.has(n) && !literal.has(n)) literal.set(n, pkg) }
      }
    }
  }
  for (const r of roots) visit(r, 0)
  const map = new Map(strong)
  for (const [n, pkg] of literal) if (!map.has(n)) map.set(n, pkg)
  srcIndex = { at: now, key, map }
  return map
}
/** 已知来源：前缀 → 是哪家插件的工具。没登记的前缀不猜，按「未登记来源：前缀」显示。 */
export const SOURCES = {
  document_: { name: 'Office', pkg: 'dsh-tool-document' },
  office_: { name: 'Office', pkg: 'dsh-office' },
  diagram_: { name: '画布', pkg: 'dsh-drawai' },
  motion_: { name: '画布·动效', pkg: 'dsh-drawai' },
  audio_: { name: '音视频', pkg: 'dsh-audio' },
  android_: { name: '安卓', pkg: '@zseven-w/dsh-android' },
  computer: { name: '桌面', pkg: 'dsh-computer-use' },
  job_: { name: '后台任务', pkg: 'dsh-tool-jobs' },
  schedule_: { name: '定时', pkg: 'dsh-schedule' },
  session_: { name: '会话', pkg: 'dsh-api-session-controller' },
  subagent: { name: '子代理', pkg: 'dsh-subagent' },
  mnemon_: { name: '记忆', pkg: 'dsh-mnemon' },
  web_: { name: '网络', pkg: 'dsh-web-search' },
  tool_: { name: '工具加载', pkg: 'dsh-agent-pro' },
  experience_: { name: '经验库', pkg: 'dsh-agent-pro' },
  dialectic_: { name: '方法论', pkg: 'dsh-agent-pro' },
  jargon_: { name: '表达口径', pkg: 'dsh-agent-pro' },
  team_: { name: '团队', pkg: 'dsh-agent-pro' },
};

export const DEFAULT_CONFIG = {
  cfgVersion: 14,  // 14 = 经验库 4 工具单独成组并常驻；13 = 保护名单只留核心 / 内置代理独立成组 / 工具组拆运维 / surface 不再自动加载；12 = office_* → document_*
  enabled: true,
  autoRun: true,           // true = 被藏的工具被调到时，先自动加载再用 ctx.tools.execute 本轮跑完；false = 只加载，交给 tool_call
  mode: 'active',          // active = 真的藏；shadow = 只算不藏（上线前对照用）
  // 加载记录只按会话算：别的会话加载了什么，跟这个会话没关系，也不该影响它的工具表。
  searchName: SEARCH,
  // 技能目录更新：宿主每次目录变了就整份重发（8–13k 字符/次）。旧目录还在可见面里时只发增量。
  // 设成 false 就关掉，恢复宿主原文（files 里没有 UI 开关）。
  skillCatalogDelta: true,
  // 常驻 = 内置核心 + 经验库 4 个工具（experience_*）。1.2.0 在 PTC 下连核心都不声明、只声明 tool_search，
  // 模型看不到常用工具的参数表，用起来更依赖猜或绕路；现在常驻组 + tool_search 恒定声明（不随会话/加载变化，仍不触发系统提示追加）。
  // 经验库工具若被藏起来，模型几乎不主动写经验，所以和核心一起常驻；其余插件工具仍按需。
  residentGroups: ['core', 'experience'],
  // 模式工具按模式加载：preset 名 → 组 id 列表，这些组对该模式算常驻。
  // '*' = 该模式全部组常驻（一上来就不藏）。surface 接缝下工具本来就能直接调，按需查参数即可；
  // 默认不让渊声全组常驻：全量 138+ 组声明约 14.6 万字符（≈4 万 tokens）压在每步系统提示里，吃掉大量上下文与预填时间。
  // 首个请求本来就要全量未命中，把组放在那一刻一起给出去，之后工具表恒定，成本最低。
  presetGroups: { yuansheng: [] },
  // 「怎么藏」的两条接缝：
  //   restrict = 用 tools.restrict({deny}) 从注册表视图里删（现状）。被藏工具 dispatch 阶段即 UNKNOWN_TOOL，
  //              必须先点亮才能调；点亮会改写系统提示 → 废一次前缀缓存。
  //   surface  = 注册表一个字节不动，只重渲染模型看到的 tools:sdk 声明段（PTC）。被藏工具一直可执行，
  //              所以桥不需要点亮 → 工具表恒定 → 零改写。宿主侧依据：dsh 0.3.0-rc.1
  //              （tools.getAll + 从 @deepseek-ai/dsh-tool-registry-ptc 导出的 renderToolsSdk；0.2.3-alpha.2 前的旧包名 tool-executor-ptc 仍作回退）。
  seam: 'surface',
  // surface 模式下 tools:sdk 之外还要不要额外注入声明（以后做 warm 用）。0 = 纯桥，永不一致披露。
  warm: 0,
  // tools:sdk 瘦身（只改这段提示词文本，不碰注册表）：
  //   dropOutputTypes = 去掉返回值类型（0.3 的 ToolOutputMap 整块 + 0.4 的 => Promise<…> 收成 Promise<any>）。参数表逐字节不动。
  //   trimDescriptions = 把工具文档注释压到第一句；参数里带 JsonValue/unknown 的工具自动跳过（描述是唯一规格）。
  dropOutputTypes: true,
  trimDescriptions: false,
  trimMax: 120,
  // 诊断开关：true 时注册 gate_probe（不点亮、直接让宿主执行被藏工具），用来验证「纯桥」可行性。
  diag: false,
  // 多少轮没用就冷却（按这个会话自己的轮次算）。0 = 不冷却。
  // 回收一次 = 系统提示少一段 → 前缀作废一次全量重读，比省下的那段声明贵几十倍，
  // 而且下次用到还要再点亮一次（又是一次作废）。默认不回收。
  decayTurns: 0,
  protect: CORE_PROTECT,
  groups: {
    // 核心 = 文件/命令/计划这些地基；AGI 自己的工具归 agi 组，别被 core 的 match 全吞了
    core: { name: '核心', match: ['read', 'write', 'edit', 'grep', 'glob', 'pwsh', 'bash', 'run_code', 'working_directory', 'load_workspace_dependencies', 'todo_write', 'skill', 'present', 'ask_user_question', 'compress', 'decompress', 'search_context', 'create_goal', 'get_goal', 'update_goal', 'apply_patch', 'run_tests', 'verify_exemption', 'read_image'] },
    // 内置代理：DSH 0.3 自带的 subagent* 与 agent-team 的 team_task_*，不是本插件的工具。
    // 以前它们被 agi 的 subagent / team_ 前缀吞进来（AGI 组 32 个里 10 个是系统工具）；
    // 而且 team_task_* 与我们的 team_board_* 是两套任务板，同屏出现。放在 agi 之前，旧配置里 agi.match 也抢不走。
    builtinAgents: { name: '内置代理', match: ['subagent', 'subagent_fork', 'send_message', 'list_agents', 'wait_agent', 'list_subagent_models', 'team_task_create', 'team_task_list', 'team_task_get', 'team_task_update'] },
    experience: { name: '经验库', prefix: ['experience_'] },
    agi: { name: '智能体Pro', prefix: ['dialectic_', 'jargon_', 'team_'] },
    network: { name: '网络', prefix: ['web_', 'read_url'], match: ['web_fetch', 'web_search'] },
    context: { name: '上下文', prefix: ['acp_'] },
    jobs: { name: '后台任务', prefix: ['job_', 'schedule_'] },
    session: { name: '会话', prefix: ['session_'] },
    tools: { name: '工具', prefix: ['tool_'], match: ['plugin_manager', 'ui_design'] },
    // 运维：重且低频的开发/运维工具（test_drive 一条就 3.7k 字符）。单独成组，别让搜一次 plugin_manager 就整组塞进来。
    ops: { name: '运维', prefix: ['pwsh7_'], match: ['test_drive', 'drive_report'] },
    office: { name: 'Office', prefix: ['document_', 'office_'] },
    diagram: { name: '画布', prefix: ['diagram_'] },
    media: { name: '音视频', prefix: ['audio_', 'motion_', 'remotion_', 'mg_', 'shotcraft_'] },
    android: { name: '安卓', prefix: ['android_'] },
    memory: { name: '记忆', prefix: ['mnemon_', 'weknora_'] },
    desktop: { name: '桌面', prefix: ['computer'], match: ['cua'] },
  },
  aliases: {
    '存文件': 'write', '写文件': 'write', '读文件': 'read', '改文件': 'edit',
    '搜内容': 'grep', '找文件': 'glob', '跑命令': 'pwsh', '命令行': 'pwsh',
    '上网查': 'web_search', '抓网页': 'web_fetch',
    '截图': 'computer', '画布': 'diagram_read', '画图': 'diagram_apply',
    '做PPT': 'document_render', '表格': 'document_render',
    '记忆': 'experience_search', '经验': 'experience_search',
    '派活': 'team_assign', '开团队': 'team_create',
  },
}

function readJson(p, fallback) {
  try { if (!existsSync(p)) return fallback; return JSON.parse(readFileSync(p, 'utf8')) } catch { return fallback }
}
function writeJson(p, v) {
  try {
    mkdirSync(dirname(p), { recursive: true })
    const tmp = p + '.' + process.pid + '.tmp'
    writeFileSync(tmp, JSON.stringify(v, null, 2), 'utf8')
    renameSync(tmp, p)
    return true
  } catch { return false }
}
function clip(t, max = 90) {
  const s = String(t ?? '').replace(/\s+/g, ' ').trim()
  return s.length > max ? s.slice(0, max) + '…' : s
}

/**
 * @param {object} ctx 宿主插件上下文
 * @param {{logger?: (m: string) => void}} [opts]
 */
export function createToolGate(ctx, opts = {}) {
  // 首次启动继承：优先继承过渡配置 dsh-toolgate.json，再继承主插件内置版 agi-toolgate.json（旧文件一律原样保留）
  if (!existsSync(CONFIG_PATH)) {
    const src = LEGACY_CONFIG_PATHS.find((p) => existsSync(p));
    if (src) { try { writeJson(CONFIG_PATH, JSON.parse(readFileSync(src, 'utf8'))) } catch { /* 旧文件损坏则用默认 */ } }
  }
  if (!existsSync(CONFIG_PATH)) writeJson(CONFIG_PATH, DEFAULT_CONFIG)
  const rawCfg = readJson(CONFIG_PATH, {})
  const cfg = Object.assign({}, DEFAULT_CONFIG, rawCfg)
  // 迁移：3 = 分组表按来源重排一次（老 core.match 会把 AGI 工具吞掉）
  //       4 = 常驻组补到常用那几组（已废弃：插件工具不该常驻）
  //       5 = 常驻回落到 core；加载记录从 [组] 改成 {组: 最后使用时间}
  const cfgVer = Number(rawCfg.cfgVersion || 0)
  if (cfgVer < 5) {
    const keepActivated = (readJson(CONFIG_PATH, {}) || {}).activated || {}
    if (cfgVer < 3) { cfg.groups = DEFAULT_CONFIG.groups; cfg.protect = DEFAULT_CONFIG.protect }
    const converted = {}
    for (const [k, v] of Object.entries(keepActivated)) {
      if (Array.isArray(v)) { const m = {}; for (const gid of v) m[String(gid)] = Date.now(); converted[k] = m }
      else if (v && typeof v === 'object') converted[k] = v
    }
    cfg.residentGroups = DEFAULT_CONFIG.residentGroups
    cfg.cfgVersion = 6
    writeJson(CONFIG_PATH, Object.assign({}, cfg, { activated: converted }))
  }
  if (cfgVer >= 5 && cfgVer < 6) {
    // 6：加载记录不动，多一层 usage（按会话的使用时钟），写一次把版本号落盘
    cfg.cfgVersion = 6
    const all = readJson(CONFIG_PATH, {})
    if (!all.usage || typeof all.usage !== 'object') all.usage = {}
    writeJson(CONFIG_PATH, Object.assign({}, all, { cfgVersion: 6 }))
  }
  if (cfgVer < 8) {
    // 8：去掉 scope。旧的 (global) 那份账没有主了，直接扔掉；各会话的账保留。
    cfg.cfgVersion = 8
    const all = readJson(CONFIG_PATH, {})
    if (all.activated && typeof all.activated === 'object') delete all.activated['(global)']
    delete all.scope
    writeJson(CONFIG_PATH, Object.assign({}, all, { cfgVersion: 8 }))
  }
  if (cfgVer < 7) {
    // 7：冷却从时间改成轮次。旧的 usage 存的是时间戳（1.79e12 这种），当轮次用会永远算成负差，
    // 等于永不冷却——所以整本账清掉，各会话按新规则重新起算（刚加载的还有 10 轮宽限）。
    cfg.cfgVersion = 7
    cfg.decayTurns = DEFAULT_CONFIG.decayTurns
    const all = readJson(CONFIG_PATH, {})
    all.usage = {}
    if ('decayHours' in all) delete all.decayHours
    writeJson(CONFIG_PATH, Object.assign({}, all, { cfgVersion: 7, decayTurns: cfg.decayTurns, usage: {} }))
  }
  if (Number(readJson(CONFIG_PATH, {}).cfgVersion || 0) < 9) {
    // 9：修掉 activate() 把 Date.now() 写进 usage 的老 bug。已经写坏的那本账（值在 1.7e12 量级）
    // 当轮次用会永远算出负差，冷却永不触发，所以整本 usage 清掉重起算；activated（真时间戳）保留。
    const all = readJson(CONFIG_PATH, {})
    all.usage = {}
    cfg.cfgVersion = 9
    writeJson(CONFIG_PATH, Object.assign({}, all, { cfgVersion: 9, usage: {} }))
  }
  if (Number(readJson(CONFIG_PATH, {}).cfgVersion || 0) < 11) {
    // 11：v10 的迁移只跑一次，但**老插件实例**在重载前还会用内存里的旧 cfg 把 decayTurns=10 写回盘，
    // 于是文件停在 10 而版本号已是 10，迁移再也不会跑。这里补一刀：等于老默认值 10 的就纠正成 0。
    const all = readJson(CONFIG_PATH, {})
    if (Number(all.decayTurns) === 10) { all.decayTurns = 0; cfg.decayTurns = 0 }
    all.cfgVersion = 11
    writeJson(CONFIG_PATH, all)
  }
  if (Number(readJson(CONFIG_PATH, {}).cfgVersion || 0) < 10) {
    // 10：旧默认 decayTurns=10 会在会话中途把用过的组收回去。收回 = 系统提示少一段 =
    // 前缀缓存整段作废（PTC 下工具声明在系统提示里），省下的那段声明远抵不过一次全量重读，
    // 而且下次再用到还要再点亮一次（第二次作废）。默认改成不回收。
    const all = readJson(CONFIG_PATH, {})
    const d = Number(all.decayTurns)
    if (!Number.isFinite(d) || d === 10) all.decayTurns = 0
    cfg.decayTurns = Number.isFinite(Number(all.decayTurns)) ? Number(all.decayTurns) : 0
    // 历史默认（v10）：渊声全组常驻；v14 起默认改为非全量常驻（见 DEFAULT_CONFIG.presetGroups），保留旧用户文件不强行覆盖。
    const pg = all.presetGroups && typeof all.presetGroups === 'object' ? all.presetGroups : null
    if (!pg || !Object.keys(pg).length) { all.presetGroups = { yuansheng: ['*'] }; cfg.presetGroups = all.presetGroups }
    all.cfgVersion = 10
    writeJson(CONFIG_PATH, all)
  }
  if (Number(readJson(CONFIG_PATH, {}).cfgVersion || 0) < 12) {
    // 12：DSH 0.2.3-alpha.2 把 office_* 工具改名为 document_*。老配置里存着一整份 groups/aliases，
    // 不跟着改的话新工具会掉进「未登记来源」，别名也指向不存在的 office_render。
    // 只补不删：老会话里仍可能记着 office_* 的名字。
    const all = readJson(CONFIG_PATH, {})
    const g = all.groups && typeof all.groups === 'object' ? all.groups : null
    if (g && g.office && Array.isArray(g.office.prefix) && !g.office.prefix.includes('document_')) {
      g.office.prefix = ['document_', ...g.office.prefix]
      cfg.groups = Object.assign({}, cfg.groups || {}, { office: g.office })
    }
    const al = all.aliases && typeof all.aliases === 'object' ? all.aliases : null
    if (al) {
      for (const k of ['做PPT', '表格']) if (al[k] === 'office_render') al[k] = 'document_render'
      cfg.aliases = Object.assign({}, cfg.aliases || {}, al)
    }
    all.cfgVersion = 12
    writeJson(CONFIG_PATH, all)
  }
  if (Number(readJson(CONFIG_PATH, {}).cfgVersion || 0) < 13) {
    // 13（2026-12-16）：工具门控自检。
    // ① 保护名单只留内置核心与门控自身：旧默认把本插件 20 个 experience/dialectic/jargon/team_*
    //    一起写进 protect → 它们永远常驻（实测首轮 36 个声明、8.4k 字符），按需加载形同虚设。
    // ② DSH 0.3 自带 team_task_*（@deepseek-ai/dsh-tool-agent-team）与 subagent*：单独归「内置代理」组，
    //    不再被 AGI 的 team_/subagent 前缀吞进去（AGI 组 32 个里 10 个是系统工具）。
    // ③ 工具组拆出「运维」（test_drive / drive_report / pwsh7_*）：一次搜索不再顺带塞进 8k+ 字符声明。
    // ④ surface 模式：tool_search 不再自动加载组；旧账里自动点亮的分组声明清掉，旧会话否则仍顶在 44K。
    const all = readJson(CONFIG_PATH, {})
    const own = (n) => /^(experience_|dialectic_|jargon_|team_)/.test(String(n))
    if (Array.isArray(all.protect)) {
      all.protect = all.protect.filter((n) => !own(n))
      cfg.protect = all.protect
    }
    if (!all.groups || typeof all.groups !== 'object') all.groups = {}
    all.groups.builtinAgents = DEFAULT_CONFIG.groups.builtinAgents
    all.groups.agi = { name: (all.groups.agi && all.groups.agi.name) || DEFAULT_CONFIG.groups.agi.name, prefix: ['experience_', 'dialectic_', 'jargon_', 'team_'] }
    all.groups.tools = DEFAULT_CONFIG.groups.tools
    all.groups.ops = DEFAULT_CONFIG.groups.ops
    if (all.seam === 'surface') {
      all.activated = {}
      all.usage = {}
      cfg.activated = {}
      cfg.usage = {}
    }
    cfg.groups = Object.assign({}, cfg.groups || {}, all.groups)
    all.cfgVersion = 13
    cfg.cfgVersion = 13
    writeJson(CONFIG_PATH, all)
  }
  if (Number(readJson(CONFIG_PATH, {}).cfgVersion || 0) < 14) {
    // 14（2026-12-30）：经验库 4 个工具单独成「经验库」组并加入常驻组，让模型在声明里看得到经验工具。
    // 同时 surfaceKeep 改为保留常驻组声明（不再只留 tool_search），核心工具也不再隐形。
    const all = readJson(CONFIG_PATH, {})
    if (!all.groups || typeof all.groups !== 'object') all.groups = {}
    all.groups.experience = DEFAULT_CONFIG.groups.experience
    // 经验工具已单独成组：agi 组不再重复声明 experience_ 前缀
    if (all.groups.agi && Array.isArray(all.groups.agi.prefix)) {
      all.groups.agi.prefix = all.groups.agi.prefix.filter((x) => x !== 'experience_')
    }
    const rg = Array.isArray(all.residentGroups) ? all.residentGroups.map(String) : []
    if (rg.indexOf('experience') < 0) rg.push('experience')
    all.residentGroups = rg
    all.cfgVersion = 14
    writeJson(CONFIG_PATH, all)
    cfg.cfgVersion = 14
    cfg.groups = Object.assign({}, cfg.groups || {}, all.groups)
    cfg.residentGroups = rg
  }
  // 主插件更名 dsh-agent-pro（设置页显示名「智能体Pro」）：旧配置里 agi 组的显示名跟着改
  {
    const rawNow = readJson(CONFIG_PATH, {})
    const rg = rawNow.groups && rawNow.groups.agi
    if (rg && typeof rg === 'object' && rg.name === 'AGI 探索') {
      rg.name = DEFAULT_CONFIG.groups.agi.name
      writeJson(CONFIG_PATH, rawNow)
      cfg.groups = Object.assign({}, cfg.groups || {}, { agi: rg })
    }
  }
  // 保护名单与常驻组取并集：文件里删了某条也不会把核心工具放出去
  const protect = new Set([...(Array.isArray(cfg.protect) ? cfg.protect : []), ...CORE_PROTECT])
  const groups = Object.assign({}, DEFAULT_CONFIG.groups, cfg.groups || {})
  const aliases = Object.assign({}, DEFAULT_CONFIG.aliases, cfg.aliases || {})
  const resident = () => new Set(Array.isArray(cfg.residentGroups) ? cfg.residentGroups : DEFAULT_CONFIG.residentGroups)
  const warn = (m) => { try { const f = opts.logger || ((s) => ctx.logger?.warn?.(s)); f('[dsh-ondemand-tools] ' + m) } catch {} }
const toolsSvc = () => { try { const t = typeof ctx.get === 'function' ? ctx.get('tools') : null; if (t) return t } catch {} return ctx.tools }
  // DSH 0.3 删了 tools.schemas/definitions，但 surface 接缝还有第二条路：tools.visible(agent)
  // 回的是 ToolDefinition，schema 直接从里面投影（见 schemasOf）。0.3 的 PTC 根注册表按自己的
  // bindingEntries 渲染 tools:sdk，**不认 restrict**——所以这里不能再退回 restrict，否则工具藏了
  // 但声明还在，提示词反而更大。只有 visible 也没有时才退回 restrict。
  // DSH 0.3+ 的 PTC 根注册表不认 tools.restrict，旧配置里的 seam=restrict 留不住声明：
  // 系统提示里的 tools:sdk 会保持全量（本机实测 0.4 上约 442K 字符，上下文直接爆掉）。
  // 只要宿主提供 visible/schemas 又不再有 0.2 的 view()，就把旧配置升级到 surface 并落盘。
  try {
    const t0 = toolsSvc()
    const surfaceCapable = typeof t0.visible === 'function' || typeof t0.schemas === 'function'
    if (surfaceCapable && typeof t0.view !== 'function' && cfg.seam !== 'surface') {
      cfg.seam = 'surface'
      const allNow = readJson(CONFIG_PATH, {})
      if (allNow && allNow.seam !== 'surface') writeJson(CONFIG_PATH, Object.assign({}, allNow, { seam: 'surface' }))
      warn('旧配置 seam=restrict 在新版 DSH 里无法隐藏工具声明，已自动切到 surface')
    }
  } catch {}
  if (cfg.seam === 'surface' && typeof toolsSvc().visible !== 'function' && typeof toolsSvc().schemas !== 'function') {
    cfg.seam = 'restrict'
    warn('宿主既没有 tools.visible 也没有 tools.schemas，surface 接缝不可用，本轮退回 restrict')
  }
  // surface 模式要用宿主的 SDK 渲染器；测试可通过 opts.renderSdk 注入，避免依赖真实宿主包。
  let sdkRenderers = null
  let sdkRendererPromise = null
  function ensureSdkRenderers() {
    if (sdkRendererPromise) return sdkRendererPromise
    // 2026-12-18：以前这是异步 fire-and-forget，第一次装配（尤其重启后的第一个请求）时
    // sdkRenderers 还是 null，applySdkSection 直接 return assembly → 整个 151 个工具、186K 字符
    // 的未过滤 SDK 被当一次 system/message 写进上下文，下一步才恢复。现在装配钩子必须 await 这个 promise。
    sdkRendererPromise = (async () => {
      try {
        if (opts.renderSdk && typeof opts.renderSdk.ts === 'function') { sdkRenderers = opts.renderSdk; return sdkRenderers }
        if (typeof opts.loadSdk === 'function') {
          const m = await opts.loadSdk()
          if (typeof m.renderToolsSdk === 'function') {
            sdkRenderers = { ts: m.renderToolsSdk, py: typeof m.renderToolsSdkPy === 'function' ? m.renderToolsSdkPy : null }
          }
          return sdkRenderers
        }
        // 动态 import：宿主没这个包（旧版本）时 surface 模式会退化成「不改写」，不会把对话搞坏。
        // 0.2.0/0.2.1 的渲染器还在 dsh-tools 里；0.2.3-alpha.2 起移到 tool-registry-ptc（旧名 tool-executor-ptc）。
        for (const mod of ['@deepseek-ai/dsh-tool-registry-ptc', '@deepseek-ai/dsh-tool-executor-ptc', '@deepseek-ai/dsh-tools']) {
          try {
            const m = await import(mod)
            if (typeof m.renderToolsSdk === 'function') {
              sdkRenderers = { ts: m.renderToolsSdk, py: typeof m.renderToolsSdkPy === 'function' ? m.renderToolsSdkPy : null }
              return sdkRenderers
            }
          } catch {}
        }
      } catch (e) { warn('加载 SDK 渲染器失败（surface 模式不改写声明）: ' + ((e && e.message) ?? e)) }
      return sdkRenderers
    })()
    return sdkRendererPromise
  }

  const states = new Map()
  // 见过的工具定义缓存：restrict 接缝下 view.visible 会把被藏的工具排除掉，
  // 可 tool_search 还得靠这些工具的分组/描述把它们加载回来。首次装配时先记下全集，
  // 之后每次同步都用它补齐，避免「藏起来 → 下次同步后分组整个消失」。
  const knownDefs = new Map()
  // resync 的执行计数 + tools/change 的合并定时器 + 自触发时间窗
  // （见下面 ctx.on('tools/change') 的注释）
  let resyncBusy = 0
  let changeTimer = null
  let ignoreChangeUntil = 0
  /** 心跳周期：窗口里被丢的外部变更，最多等这么久补回来。 */
  const HEARTBEAT_MS = 10000

  let localSrcMap = new Map()

  function groupIdOf(name) {
    let best, bestScore = -1
    for (const [id, g] of Object.entries(groups)) {
      let score = -1
      if (Array.isArray(g.match) && g.match.includes(name)) score = 100000
      else if (Array.isArray(g.prefix)) {
        for (const p of g.prefix) {
          if (typeof p === 'string' && p && name.startsWith(p) && p.length > score) score = p.length
        }
      }
      if (score > bestScore) { bestScore = score; best = id }
    }
    if (best !== undefined) return best
    // 未命中已配置分组时按「来源插件包」归组：同一包不同前缀的工具合成一组，不再拆成十几个同名小组
    const owner = localSrcMap.get(name)
    if (owner) return 'pkg:' + owner
    const cut = name.indexOf('_')
    return 'auto:' + (cut > 0 ? name.slice(0, cut) : name)
  }
  /** 显示名按来源走：配过的组用中文名，没配过的按前缀查来源表，查不到就老实说未登记。 */
  function labelOf(id, src) {
    const named = groups[id]?.name
    if (typeof named === 'string' && named) return named
    // pkg: 组以完整包名做标签（Map 键唯一 -> 标签必然唯一）；auto: 组用中文格式，与 npm 包名字符集不相交，永不重名
    if (id.startsWith('pkg:')) return id.slice(4)
    if (id.startsWith('auto:')) {
      const seg = id.slice(5)
      return seg === 'mcp' ? 'MCP 工具（动态）' : '其他 · ' + seg
    }
    return id
  }
  /** 一组工具到底来自哪个插件：先看组本身登记过没，再按成员前缀投票，投不出来就算内置。 */
  function sourceOf(id, members) {
    if (id === 'core') return { prefix: '', pkg: '内置（DSH 本体）', builtin: true }
    if (id.startsWith('pkg:')) return { prefix: '', pkg: id.slice(4) }
    // 真来源优先：成员里票数最多的包名
    const real = localSrcMap
    if (real.size && Array.isArray(members)) {
      const tally = new Map()
      for (const name of members) { const pk = real.get(String(name)); if (pk) tally.set(pk, (tally.get(pk) || 0) + 1) }
      let best = '', bestN = 0
      for (const [pk, n] of tally) if (n > bestN) { best = pk; bestN = n }
      if (best) return { prefix: id.startsWith('auto:') ? id.slice(5) : '', pkg: best }
    }
    const seg = id.startsWith('auto:') ? id.slice(5) : ''
    const direct = seg ? (SOURCES[seg] || SOURCES[seg + '_']) : null
    if (direct) return { prefix: seg, pkg: direct.pkg }
    const tally = new Map()
    for (const name of (Array.isArray(members) ? members : [])) {
      const first = String(name).split('_')[0]
      const hit = SOURCES[first + '_'] || SOURCES[first]
      if (hit) tally.set(hit.pkg, (tally.get(hit.pkg) || 0) + 1)
    }
    let best = ''
    let bestN = 0
    for (const [pkg, n] of tally) if (n > bestN) { best = pkg; bestN = n }
    return best ? { prefix: seg, pkg: best } : { prefix: seg, pkg: '', builtin: true }
  }
  function isResident(name, residentSet) {
    if (protect.has(name)) return true
    return residentSet.has(groupIdOf(name))
  }

  // 加载记录只按会话记（以前的 scope=global 已去掉：一个会话加载的工具不该偷偷改另一个会话的工具表）。
  function scopeKey(state) {
    return sessionKey(state)
  }
  /** 会话键：使用时钟永远按会话记，跟 scope 无关——回收只收回本会话那一份。 */
  function sessionKey(state) {
    const id = state?.agent?.session?.id
    return typeof id === 'string' && id ? 'session:' + id : '(default)'
  }
  function decayTurns() {
    const n = Number(cfg.decayTurns)
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
  }
  /**
   * 这个 agent 属于哪个模式。
   * 同一个会话可能挂着不止一个 agent 对象（主循环之外还有标题/压缩/视觉路由这类派生 agent）：
   * 派生 agent 手上那个 session 对象常常没有 agentPreset 字段，直接读就变成「没有模式」→
   * 它按「一组都没常驻」过滤，主循环那个按预设（渊声是 '*'，全常驻）不过滤。
   * 于是同一会话相邻两步一份 16 万字符、一份 10.5 万字符，宿主每步都判「系统提示变了」，
   * 各追加一份 system/message（实测 session-2ad2e7c4 turn 185 的 16 步里交替 11 次）。
   * 所以认不出模式时，回同一个会话已登记的那个 agent 上问一次。
   */
  function presetNameFor(agent) {
    try {
      const own = String((agent && agent.session && agent.session.agentPreset) || (agent && agent.preset) || '')
      if (own) return own
      const sid = String((agent && agent.session && agent.session.id) || '').replace(/^session-/, '')
      if (!sid) return ''
      for (const other of states.keys()) {
        const oid = String((other && other.session && other.session.id) || '').replace(/^session-/, '')
        if (oid !== sid) continue
        const got = String((other.session && other.session.agentPreset) || (other && other.preset) || '')
        if (got) return got
      }
      return ''
    } catch { return '' }
  }
  /** 这个模式配了哪些组（原样返回，可能含 '*'）。 */
  function presetListFor(agent) {
    try {
      const name = presetNameFor(agent)
      const map = cfg.presetGroups && typeof cfg.presetGroups === 'object' ? cfg.presetGroups : {}
      const list = name && Array.isArray(map[name]) ? map[name] : []
      return list.map(String).filter(Boolean)
    } catch { return [] }
  }
  function presetSetFor(agent) {
    return new Set(presetListFor(agent).filter((id) => id !== '*'))
  }
  /** '*' = 这个模式全部组常驻（不藏任何组，工具表从第一步起就恒定）。 */
  function presetAllFor(agent) {
    return presetListFor(agent).indexOf('*') >= 0
  }
  /** 这个组当前算不算已加载：常驻 / 模式自带 / 加载过且没超过冷却轮数。 */
  function isOn(state, gid) {
    if (state.presetAll) return true
    if (resident().has(gid)) return true
    if (state.presetSet && state.presetSet.has(gid)) return true
    if (state.dropped && state.dropped.has(gid)) return false
    if (!state.activated.has(gid)) return false
    const limit = decayTurns()
    if (!limit) return true
    const used = state.usage.get(gid)
    if (used === undefined) return true
    return state.turn - used <= limit
  }
  function loadActivated(state) {
    const all = readJson(CONFIG_PATH, {})
    const saved = all.activated && all.activated[scopeKey(state)]
    const now = Date.now()
    const out = new Map()
    if (Array.isArray(saved)) { for (const gid of saved) out.set(String(gid), now); return out }
    // 这里不做超时判断：加载记录是共享的（scope=global 时全会话一份），
    // 过期与否按会话各自的时钟算，见 prune()。
    if (saved && typeof saved === 'object') {
      for (const [gid, ts] of Object.entries(saved)) out.set(String(gid), Number(ts) || now)
    }
    return out
  }
  /** 本会话的使用账：组 → 最后用到它的那一轮（轮次，不是时间戳）。 */
  function loadUsage(state) {
    const all = readJson(CONFIG_PATH, {})
    const saved = all.usage && all.usage[sessionKey(state)]
    const out = new Map()
    if (saved && typeof saved === 'object') for (const [gid, t] of Object.entries(saved)) out.set(String(gid), Number(t) || 0)
    return out
  }
  function saveActivated(state) {
    const all = readJson(CONFIG_PATH, {})
    if (!all.activated || typeof all.activated !== 'object') all.activated = {}
    const obj = {}
    for (const [gid, ts] of state.activated) obj[gid] = Number(ts) || Date.now()
    all.activated[scopeKey(state)] = obj
    // 使用时钟按会话存：这是一个会话自己的账，不动别人的、也不动全局加载记录
    if (!all.usage || typeof all.usage !== 'object') all.usage = {}
    const u = {}
    for (const [gid, t] of state.usage) u[gid] = Number(t) || 0
    all.usage[sessionKey(state)] = u
    all.enabled = cfg.enabled !== false
    all.mode = cfg.mode
    all.decayTurns = Number(cfg.decayTurns) || 0
    writeJson(CONFIG_PATH, all)
  }
  /** 用到了就记下第几轮用的：一次 Map.set，不算时间、不写文件。 */
  function touch(state, gid) {
    if (!gid || !state.activated.has(gid)) return
    state.usage.set(gid, state.turn)
    state.dropped.delete(gid)
  }
  /**
   * 衰减只在**本会话**生效：太久没用的组在这个会话里收回（进 dropped），
   * 全局加载记录和别的会话一概不动——别的会话还在用，就不该被我这里的一笔账牵连。
   * 调用点负责时机（装配时 / 回合开始前），不在一步中间动工具表。
   */
  function prune(state) {
    const limit = decayTurns()
    if (!limit) return false
    if (state.presetAll) return false
    let changed = false
    for (const gid of state.activated.keys()) {
      if (state.dropped.has(gid)) continue
      if (resident().has(gid)) continue
      if (state.presetSet && state.presetSet.has(gid)) continue
      const used = state.usage.get(gid)
      if (used === undefined) continue
      if (state.turn - used > limit) { state.dropped.add(gid); changed = true }
    }
    if (!changed) return false
    saveActivated(state)
    resync(state)
    return true
  }

  ctx.on('agent/created', ({ agent }) => { try { install(agent) } catch (e) { warn('install failed: ' + (e?.message ?? e)) } })
  ctx.on('agent/disposed', ({ agent }) => uninstall(agent))
  // tools/change 会在 resync 自己调 view()/dispose() 时再次触发。以前直接在这里同步调 resync，
  // 形成 resync → view → emit(tools/change) → resync 的活锁（2026-12-11 实测：主进程 100% CPU、
  // 内存涨到 1.9G、HTTP 端口 6 秒不响应，界面全卡在“正在加载”）。
  // 两道闸：resync 执行期间忽略自己引发的变更；刚动过工具层后的 100ms 内一律当自己引发的丢掉。
  // 为什么是"丢"而不是"延后一拍再看"（2026-12-11 mock 实测）：view() 自己就会发 tools/change，
  // 延后一拍 → 这一拍又造成新的 emit → 又被延后，变成 10 次/秒的慢速活锁（600ms 里 6 次 view，
  // 永不收敛）。丢弃才能在一次 view 后收敛。
  // 被丢掉的真实变更（别的插件刚注册完工具之类）由下面的心跳兜底，不靠这条事件链自愈。
  ctx.on('tools/change', () => {
    if (resyncBusy > 0) return
    if (Date.now() < ignoreChangeUntil) return
    if (changeTimer) return
    changeTimer = setTimeout(() => {
      changeTimer = null
      for (const s of states.values()) { try { resync(s) } catch (e) { warn('resync failed: ' + (e?.message ?? e)) } }
    }, 0)
  })

  // 心跳兜底（不挂在 tools/change 上，所以不会自己喂自己）：
  // 上面 100ms 窗口里被丢掉的真实变更，靠它补回来；代价是每个 state 最多 10 秒一次 resync，
  // 稳态下 sameSet 早退，只花一次 view()。ctx.effect 负责随插件卸载清掉定时器。
  try {
    ctx.effect(() => {
      const t = setInterval(() => {
        const now = Date.now()
        for (const s of states.values()) {
          if (now - (s.syncedAt || 0) < HEARTBEAT_MS) continue
          try { resync(s) } catch (e) { warn('heartbeat resync failed: ' + (e?.message ?? e)) }
        }
      }, HEARTBEAT_MS)
      try { t.unref?.() } catch {}
      return () => clearInterval(t)
    }, 'agiep-2048: 工具门控心跳')
  } catch (e) { warn('heartbeat not installed: ' + (e?.message ?? e)) }

  /** 宿主工具表视图：0.2 是 tools.view(agent)，0.3 把同一份东西改叫 tools.visible(agent) 且只回 Map。 */
  function viewOf(agent) {
    const t = toolsSvc()
    if (typeof t.view === 'function') return t.view(agent)
    const visible = typeof t.visible === 'function' ? t.visible(agent) : new Map()
    return { visible, restrictableNames: [...visible.keys()] }
  }
  /** 别的插件（如 dsh-lazy-tools）已经占了 tool_search 这个名字时先让位：不藏、不注册同名工具。
   *  抽成函数是为了让异常在调用点被接住——以前写成对象字面量里的 IIFE，靠外层 catch 兜底，读代码看不出它会抛。 */
  function shouldDefer(agent) {
    try { return new Set([...viewOf(agent).visible.keys()]).has(cfg.searchName) } catch { return false }
  }
  /**
   * 一个会话只有一本账。
   *
   * 以前这些字段直接挂在 state 上，而 state 是按 **agent 对象**登记的。同一个会话里除主循环 agent 外
   * 还有标题/压缩/视觉路由这类派生 agent —— 不同对象、同一个 session.id，于是同一会话有了两本账：
   * A 加载过 13 组（内存里 9 组没藏），B 那本还是初始的（22 组全藏）。宿主装配系统提示时按 scope 落到
   * 哪个 agent，就按哪本账算，相邻两步的 tools:sdk 声明因此一大一小来回跳，宿主每步都判「系统提示变了」，
   * 各追加一份 system/message。
   *
   * 实测 session-2ad2e7c4 turn 185：16 步里 10.5 万 / 16 万字符交替 11 次，存活 system 消息 14 份、
   * 189 万字符 ≈ 47 万 tokens —— 就是「上下文已用 56% / 系统提示词 474K」那张图。
   *
   * 所以这些字段改成按会话共享，state 上用访问器转过去：所有读写点一个都不用改。
   */
  const sessionLedgers = new Map()
  function ledgerFor(agent) {
    const key = sessionKey({ agent })
    let rec = sessionLedgers.get(key)
    if (!rec) {
      rec = {
        activated: loadActivated({ agent }),
        usage: loadUsage({ agent }),
        dropped: new Set(),
        turn: 0,
        presetSet: presetSetFor(agent),
        presetAll: presetAllFor(agent),
        // 轮次计数只能由一个 agent 加：同一个会话的派生 agent 也会收到 agent/pre-step，
        // 每个都加一次就等于一轮算两轮，冷却会提前生效。
        primary: agent,
      }
      sessionLedgers.set(key, rec)
    }
    return rec
  }
  /** 会话账本里还有没有别的 agent 在用（决定 uninstall 时能不能把它一起扔掉）。 */
  function ledgerStillUsed(key) {
    for (const a of states.keys()) if (sessionKey({ agent: a }) === key) return true
    return false
  }

  function install(agent) {
    if (states.has(agent)) return
    const residentSet = resident()
    const led = ledgerFor(agent)
    const state = {
      agent, catalog: [], groups: new Map(), hidden: new Set(),
      disposer: null, offs: [], syncing: false, syncedAt: 0,
      // 它一退场（下次应用启动），这里自然接管，不用改配置。
      defer: shouldDefer(agent),
      searchName: cfg.searchName,
    }
    // 会话级字段一律走账本（同一个会话的多个 agent 共用一份）
    for (const k of ['activated', 'usage', 'dropped', 'turn', 'presetSet', 'presetAll']) {
      Object.defineProperty(state, k, {
        enumerable: true, configurable: true,
        get() { return led[k] },
        set(v) { led[k] = v },
      })
    }
    states.set(agent, state)
    if (state.defer) { try { resync(state) } catch {} return }
    try {
      state.offs.push(agent.ctx.tools.register(buildSearchTool(state)))
      state.offs.push(agent.ctx.on('tools/pre-execute', async (exec, next) => {
        // n / gid 必须声明在 try 外面：catch 里要用它们拼提示语。
        // 以前写成 try 内的 const，失败分支一引用就抛 ReferenceError "n is not defined"，
        // 看起来像宿主坏了，其实是这段 catch 自己炸掉，且把「藏工具自动加载」整条路堵死。
        let n = ''
        let gid = ''
        try {
          // surface 模式：工具一直可执行，pre-execute 什么都不用干（拦一下反而白费一步）
          if (cfg.seam === 'surface') return next()
          n = String(exec?.name || '')
          if (n === '' || n === state.searchName || n === CALL) return next()
          if (!state.hidden.has(n)) { touch(state, groupIdOf(n)); return next() }
          gid = groupIdOf(n)
          activate(state, gid, true)
          // 宿主的 PreToolDecision 只有 allow/deny/cancel/ask，**没有"直接返回结果"这一档**，
          // 所以被藏的工具没法在这一轮"照常执行"。两条路：
          //   1) 默认 autoRun：这里替模型用 ctx.tools.execute 同轮跑完，把输出放进拒绝原因（会显示成一次拒绝）；
          //   2) autoRun:false：只加载不执行，让模型自己用 tool_call。
          if (cfg.autoRun !== false && typeof ctx.tools.execute === 'function' && exec?.agent) {
            const rawArgs = exec.arguments !== undefined ? exec.arguments : (exec.input !== undefined ? exec.input : {})
            const callId = String(exec.callId || 'auto') + '~gate'
            const out = await toolsSvc().execute({
              callId, name: n, arguments: rawArgs, agent: exec.agent,
              ...(exec.signal ? { signal: exec.signal } : {}),
              calls: [{ type: 'tool-call', id: callId, name: n, arguments: JSON.stringify(rawArgs) }],
              maxParallelToolCalls: 1,
            })
            const item = out && Array.isArray(out.results) ? out.results.find((x) => x && x.callId === callId) : out
            const value = item && item.result !== undefined ? item.result : item
            const flat = JSON.stringify(value || '')
            // PTC 模式（本机就是）：直接执行被宿主拒成 "only run_code is callable directly"，
            // 这条路走不通，就别把这条错误当工具输出糊给模型，老实说下一轮可用。
            if (flat.indexOf('only \u0060run_code\u0060 is callable directly') >= 0 || flat.indexOf('unknown tool') >= 0) {
              return { kind: 'deny', reason: '工具「' + n + '」已加载「' + labelOf(gid) + '」整组，下一步直接可用（PTC 模式下这一步拿不到被藏的工具）。' }
            }
            return { kind: 'deny', reason: '「' + n + '」是藏在按需加载里的工具：已自动加载「' + labelOf(gid) + '」并在本轮执行完，输出如下——\n' + String(typeof value === 'string' ? value : JSON.stringify(value)).slice(0, 6000) }
          }
          return { kind: 'deny', reason: '工具「' + n + '」当前不可见（已加载「' + labelOf(gid) + '」整组，下一步直接可用）。下一步直接可用，不用再搜。' }
        } catch (e) {
          // 任何执行侧异常（PTC、别的模式、宿主版本差异）都不往下游丢：加载已经做完，回一句可用的提示
          try { ctx.logger?.warn?.('[dsh-ondemand-tools] autoRun failed: ' + (e && e.message)) } catch {}
          return { kind: 'deny', reason: '工具「' + (n || '?') + '」已加载「' + labelOf(gid) + '」整组（本模式无法当步执行被藏工具，下一步直接可用）。' }
        }
      }))
      // 轮次计数 + 冷却检查都放在回合开始前：改了也影响不到当步工具表（已实测），
      // 但能让冷却的组在下一步消失，不会切进压缩插件正算着的那一窗里。
      // 一轮 = step 1 开头 +1；冷却只是整数相减，没有时间、没有 I/O。
      state.offs.push(agent.ctx.on('agent/pre-step', async (payload, next) => {
        try {
          // 只有本会话的主 agent 加轮次：派生 agent（标题/压缩）也收这个事件，
          // 每个都加一次会让一轮被算成两轮，冷却提前生效。
          if (payload && payload.step === 1 && led.primary === agent) {
            state.turn += 1
            if (state.activated.size > 0) prune(state)
          }
        } catch (e) { warn('prune failed: ' + (e && e.message ? e.message : e)) }
        return next()
      }))
      resync(state)
      try { prune(state) } catch {}
    } catch (e) {
      // 任何失败都不能抛回宿主：agent/created 里抛出去会让这个对话创建失败（实测过：对话打不开）。
      // 降级成「让位」：撤掉自己注册的东西，剩下的交给别人或全量工具表。
      try { for (const off of state.offs) { try { off() } catch {} } } catch {}
      state.offs = []
      state.defer = true
      warn('install degraded（不再抛错，对话可正常打开）: ' + (e?.message ?? e))
    }
  }

  /** 按需自装：热重载不会给已存在的会话补 agent/created，任何门控工具被调用时补一次。 */
  function ensure(agent) {
    if (!agent) return null
    try {
      if (!states.has(agent)) install(agent)
      return states.get(agent) || null
    } catch (e) { warn('ensure failed: ' + (e?.message ?? e)); return null }
  }

  function uninstall(agent) {
    const s = states.get(agent)
    if (!s) return
    const key = sessionKey({ agent })
    states.delete(agent)
    try { s.disposer?.() } catch {}
    for (const off of s.offs) { try { off() } catch {} }
    // 会话账本要等这个会话的所有 agent 都退场才能扔：先退场的往往是派生 agent，
    // 这时主循环还拿着同一本账在用（扔了它就要重新读盘，加载记录白丢）。
    if (!ledgerStillUsed(key)) sessionLedgers.delete(key)
  }

  /** 两个集合元素完全一样？用来判断工具层需不需要动。 */
  function sameSet(a, b) {
    if (a.size !== b.size) return false
    for (const x of a) if (!b.has(x)) return false
    return true
  }

  function resync(state) {
    if (state.syncing) return
    state.syncing = true
    resyncBusy++
    ignoreChangeUntil = Date.now() + 100
    try {
      // 模式可能晚于 agent/created 才落到会话上（团队会话、恢复的会话）：每次同步都重算一遍，
      // 只在真变了的时候继续算工具表。模式带 '*' 时 deny 直接为空 → 工具表从第一步起恒定。
      const psNow = presetSetFor(state.agent)
      const paNow = presetAllFor(state.agent)
      if (paNow !== state.presetAll || !sameSet(psNow, state.presetSet || new Set())) { state.presetSet = psNow; state.presetAll = paNow }
      // 先算目标集合，再决定要不要动工具层。
      // 旧写法每拍都先 dispose 旧的 restrict、再 view()、再重新 restrict；而 dispose 和 view()
      // 都会触发 tools/change，监听器又调回 resync —— 形成
      // resync → view → emit(tools/change) → resync 的活锁。
      // 现在集合没变就完全不碰 disposer，回环自然断掉。
      const view = viewOf(state.agent)
      // 先记下这一拍可见的定义（全量装配时就是全集），被藏的工具靠这份缓存补回来。
      for (const [name, def] of view.visible) knownDefs.set(name, def)
      // 目录名以注册表全集（restrictableNames）为准：restrict 只挡可见性，不改这个集合。
      // 0.3 的降级路径没有 restrictableNames（只有 visible），此时退回可见集。
      const liveNames = new Set()
      for (const n of (view.restrictableNames || [])) liveNames.add(String(n))
      for (const n of view.visible.keys()) liveNames.add(n)
      // 真被插件注销掉的工具要清出缓存：只有拿得到全集（Set）时才敢删，数组（0.3 降级）只补不删。
      if (view.restrictableNames instanceof Set) {
        const keep = new Set([...view.restrictableNames].map(String))
        for (const n of knownDefs.keys()) if (!keep.has(n)) knownDefs.delete(n)
      }
      // 先刷新来源索引（工具名集合变了立即重扫；新装插件的新工具立刻归入所属包组）
      try { localSrcMap = opts.toolSources instanceof Map ? opts.toolSources : scanToolSources([...liveNames]) } catch (e) { warn('scanToolSources failed: ' + (e?.message ?? e)) }
      const catalog = []
      const bucket = new Map()
      for (const name of liveNames) {
        if (name === state.searchName || name === CALL) continue
        const def = view.visible.get(name) || knownDefs.get(name)
        if (!def) continue
        const gid = groupIdOf(name)
        catalog.push({ name, description: String(def?.description ?? ''), group: gid, parameters: def?.parameters })
        if (!bucket.has(gid)) bucket.set(gid, [])
        bucket.get(gid).push(name)
      }
      state.catalog = catalog
      state.groups = bucket

      // surface 模式：注册表一个字节都不动。hidden 只作为「延迟工具」清单给面板和 tool_search 用，
      // 不落到 restrict 上——延迟工具必须保持可执行，桥才能不点亮直接调。
      if (cfg.seam === 'surface') {
        const residentSet = resident()
        const deferred = new Set()
        if (cfg.enabled !== false && cfg.mode !== 'shadow' && !state.defer) {
          for (const n of view.restrictableNames) {
            if (n === state.searchName || n === CALL) continue
            if (isResident(n, residentSet)) continue
            if (!isOn(state, groupIdOf(n))) deferred.add(n)
          }
        }
        if (state.disposer) { try { state.disposer() } catch {}; state.disposer = null }
        state.hidden = deferred
        return
      }

      const off = cfg.enabled === false || cfg.mode === 'shadow' || state.defer
      const next = new Set()
      if (!off) {
        const residentSet = resident()
        const names = [...view.restrictableNames].filter((n) => n !== state.searchName && !isResident(n, residentSet))
        for (const n of names) if (!isOn(state, groupIdOf(n))) next.add(n)
      }
      // 集合没变：不 dispose、不重新 restrict，直接收工。
      if (state.disposer && sameSet(state.hidden, next)) { state.hidden = next; return }
      if (state.disposer) { try { state.disposer() } catch {}; state.disposer = null }
      state.hidden = next
      if (next.size > 0) state.disposer = state.agent.ctx.tools.restrict({ deny: [...next] })
    } catch (e) { warn('resync failed: ' + (e?.message ?? e)) } finally { state.syncing = false; state.syncedAt = Date.now(); resyncBusy-- }
  }

  function activate(state, gid, persist) {
    if (!gid) return []
    // 不认这个组（拼错的组名 / 宿主里一个工具都没有的空组）就别往账里写：
    // 否则 tool_search({group:"Office"}) 这种调用会把幽灵键写进 activated，配置越攒越脏。
    const members = state.groups.get(gid)
    if (!members) return []
    state.activated.set(gid, Date.now())
    // usage 存的是「第几轮用过」，不是时间戳。以前这里写 Date.now()，
    // isOn/prune 拿 turn - used 一算就是几十亿的负数，冷却永远不触发。
    state.usage.set(gid, state.turn)
    state.dropped.delete(gid)
    if (persist) saveActivated(state)
    resync(state)
    return members
  }

  // 实测（2026-12-02）：宿主的工具表在 agent/pre-step 之前就装配完，
  // 在 pre-step 里放组对当步无效（同样的组已放出来，当步 tools.motion_setup 仍是 not a function）。
  // 所以不做"按关键词预放"——那条路根本走不通。跨会话的加速只能靠 scope=global 的 activated 记录。
  function buildSearchTool(state) {
    const surface = cfg.seam === 'surface'
    return {
      name: state.searchName,
      description: surface
        ? '找当前没写进工具声明的工具：query 按关键词、group 点名分组、names 精确查名。不确定有没有对应工具时先查这里，别直接说没有；找到后直接在 run_code 里 await tools.<名字>(参数) 调用——surface 模式不加载、不改声明。不带参数列出分组。'
        : '找出当前不可见的工具（已藏起来省 token 的那些）。命中一个就连带加载整组：加载后**下一步**即可直接用（PTC 模式下工具的可见性在发请求前就定好，这一步看不到）。不带参数会列出所有分组。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          query: { type: 'string', description: '关键词，匹配工具名、描述和中文别名，多个词用空格分隔' },
          names: { type: 'array', items: { type: 'string' }, description: surface ? '精确工具名（只查，不加载）' : '精确工具名列表，加载各自所在的组' },
          group: { type: 'string', description: surface ? '直接点名一个组（组 id 或中文名），列出成员与参数' : '直接点名一个组（组 id 或中文名），整组加载' },
          limit: { type: 'integer', description: 'query 最多返回几条，默认 8' },
        },
      },
      output: {
        schema: {
          type: 'object', additionalProperties: false,
          properties: {
            matched: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { name: { type: 'string' }, group: { type: 'string' }, status: { type: 'string' }, description: { type: 'string' } } } },
            groups: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { id: { type: 'string' }, name: { type: 'string' }, size: { type: 'integer' }, activated: { type: 'string' }, sample: { type: 'array', items: { type: 'string' } } } } },
          },
        },
        render: (_a, v) => {
          const lines = []
          const gs = Array.isArray(v?.groups) ? v.groups : []
          if (gs.length) {
            lines.push('分组：')
            for (const g of gs) {
              const sample = Array.isArray(g.sample) && g.sample.length ? '：' + g.sample.join(' ') : ''
              const more = Array.isArray(g.sample) && g.size > g.sample.length ? ' …' : ''
              lines.push('- ' + g.id + '「' + g.name + '」' + g.size + ' 个' + (g.activated === '已加载' ? ' [已加载]' : '') + sample + more)
            }
          }
          const ms = Array.isArray(v?.matched) ? v.matched : []
          if (ms.length) {
            if (lines.length) lines.push('')
            for (const m of ms) {
              // surface 模式下延迟工具没有声明，参数只能靠这里给（否则模型照描述猜，错参要重试一次）
              const ent = cfg.seam === 'surface' ? state.catalog.find((e) => e.name === m.name) : null
              const par = ent && ent.parameters ? '\n  参数: ' + JSON.stringify(ent.parameters).slice(0, 600) : ''
              lines.push('- ' + m.name + '  [' + m.group + '] ' + m.status + '\n  ' + clip(m.description) + par)
            }
          }
          if (lines.length) {
            lines.push('')
            lines.push(ms.length
              ? '调用：在 run_code 里 await tools.<名字>(参数)（不用 tool_call）；参数拿不准先 tool_search({names:["<名字>"]}) 看 schema。'
              : '用 tool_search({group:"<分组 id 或中文名>"}) 看成员与参数；或 query / names 直接搜。')
          }
          return [{ type: 'text', text: lines.length ? lines.join('\n') : '没有匹配。换个更短更通用的词，或不带参数先看分组列表。' }]
        },
      },
      execute(args, exec) {
        ensure(exec && exec.agent)
        if (cfg.enabled === false) return Promise.resolve({ matched: [{ name: '-', group: '-', status: '按需加载已关闭：所有工具都可见，不用搜', description: '' }], groups: [] })
        const rawLimit = args?.limit
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : 8
        const surface = cfg.seam === 'surface'
        const known = new Map(state.catalog.map((e) => [e.name, e]))
        const out = []
        for (const v of Array.isArray(args?.names) ? args.names : []) {
          const n = String(v).trim()
          if (!n) continue
          const hit = known.get(n)
          if (!hit) { out.push({ name: n, group: '?', status: '没有这个工具', description: '' }); continue }
          if (surface) { out.push({ name: n, group: hit.group, status: '可直调（surface 不加载）', description: clip(hit.description) }); continue }
          activate(state, hit.group, true)
          out.push({ name: n, group: hit.group, status: '已加载整组「' + labelOf(hit.group) + '」', description: clip(hit.description) })
        }
        const wanted = String(args?.group ?? '').trim()
        if (wanted === '*') {
          if (surface) {
            out.push({ name: '*', group: '全部', status: 'surface 模式：直接 await tools.<名字> 调用，不加载；用 group 点名可看成员与参数', description: '' })
          } else {
            let opened = []
            for (const gid of [...state.groups.keys()]) if (!isOn(state, gid)) opened = opened.concat(activate(state, gid, true))
            out.push({ name: '*', group: '全部', status: opened.length ? '已加载全部 ' + opened.length + ' 个工具' : '本来就全加载了', description: '' })
          }
        } else if (wanted) {
          const byId = groups[wanted] ? wanted : [...state.groups.keys()].find((id) => labelOf(id) === wanted || groups[id]?.name === wanted)
          const gid = byId ?? wanted
          // surface 下工具本来就能直调，activate 只会把整组声明塞进 system prompt、废掉前缀缓存——不点。
          const members = surface ? (state.groups.get(gid) || []) : activate(state, gid, true)
          if (!members.length) out.push({ name: wanted, group: '?', status: '没有这个分组', description: '' })
          else for (const n of members.slice(0, Math.max(limit, 12))) out.push({ name: n, group: gid, status: surface ? '可直调（surface 不加载）' : '已加载', description: clip(known.get(n)?.description) })
        }
        const q = String(args?.query ?? '').trim()
        if (q) {
          const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
          for (const t of [...terms]) { const m = aliases[t]; if (typeof m === 'string' && m) terms.push(m.toLowerCase()) }
          const seen = new Set(out.map((r) => r.name))
          const scored = []
          for (const e of state.catalog) {
            if (seen.has(e.name)) continue
            const nl = e.name.toLowerCase()
            const hay = (e.name + ' ' + e.description + ' ' + labelOf(e.group)).toLowerCase()
            let score = 0
            for (const t of terms) { if (nl.includes(t)) score += 3; else if (hay.includes(t)) score += 1 }
            if (score > 0) scored.push({ e, score })
          }
          scored.sort((a, b) => b.score - a.score || a.e.name.localeCompare(b.e.name))
          const winner = surface ? undefined : (scored.length ? scored[0].e.group : undefined)
          for (const { e } of scored) {
            if (out.length >= limit) break
            out.push({ name: e.name, group: e.group, status: surface ? '可直调（surface 不加载）' : (e.group === winner ? '命中，整组已加载' : '命中，未加载（用 group:"' + labelOf(e.group) + '" 加载它）'), description: clip(e.description) })
          }
          if (winner && !isOn(state, winner)) activate(state, winner, true)
        }
        const listAll = args?.names === undefined && !wanted && !q
        const listed = listAll ? [...state.groups.entries()].map(([id, members]) => ({ id, name: labelOf(id), size: members.length, activated: isOn(state, id) ? '已加载' : '未加载', sample: members.slice(0, 6) })) : []
        return Promise.resolve({ matched: out.slice(0, Math.max(limit, 12)), groups: listed })
      },
    }
  }

  /**
   * 桥工具 tool_call：按真名把被藏起来的工具**在同一轮**跑掉。
   * 依据 dsh-tool-search@0.1.11 的 lib/bridge.js：ctx.tools.execute(input) 接受
   * 单调用和批量两种形状，审批/守卫/事件都按真工具名记录——所以不需要自己造执行器。
   */
  try {
    toolsSvc().register({
      name: CALL,
      description: '按真名执行一个当前不可见的工具（参数照它自己的 schema 给）。审批、守卫、事件都记在真工具名下，执行后它所在的组会被加载。找不到名字就先 tool_search。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          name: { type: 'string', description: '工具名，例如 web_fetch / diagram_read / document_render' },
          arguments: { type: 'object', additionalProperties: true, description: '传给这个工具的参数对象' },
        },
        required: ['name'],
      },
      output: {
        schema: { type: 'object', additionalProperties: true, properties: { ok: { type: 'boolean' }, value: {}, error: { type: 'string' } } },
        render: (_a, v) => [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }],
      },
      async execute(args, exec) {
        const name = String((args && args.name) || '').trim();
        const toolArgs = args && args.arguments && typeof args.arguments === 'object' ? args.arguments : {};
        if (!name) return { ok: false, error: 'name 必填' };
        // surface 接缝下宿主只让 run_code 直调（ctx.tools.execute 会被拒成 "only run_code is callable
        // directly"），而 run_code 里 tools.<name>(…) 对未声明的工具照样可用 —— 所以别用桥，直接调。
        if (cfg.seam === 'surface') {
          return { ok: false, error: '按需加载当前是 surface 模式：直接在 run_code 程序里写 await tools.' + name + '(参数)，宿主会执行它（工具名与参数用 tool_search 查）。不要用 tool_call。' };
        }
        if (name === CALL || name === SEARCH) return { ok: false, error: '桥工具不能通过 tool_call 调自己' };
        // 热重载后门控可能是空的：先用调用者的 agent 补装一次，否则永远查不到工具
        ensure(exec && exec.agent);
        let hit = null;
        for (const s of states.values()) {
          const e = s.catalog.find((x) => x.name === name);
          if (e) { hit = { state: s, entry: e }; break; }
        }
        if (!hit) return { ok: false, error: '没有这个工具（或被别的插件藏了）：' + name + '。先 tool_search 查名字。' };
        if (typeof toolsSvc().execute !== 'function') return { ok: false, error: '宿主没有 tools.execute，同轮执行用不了' };
        // restrict 接缝要先加载它那一组（否则被自己的 deny 挡住）；surface 接缝不需要，
        // 点亮只会改写系统提示、废掉前缀缓存。
        if (cfg.seam !== 'surface') activate(hit.state, hit.entry.group, true);
        const callId = String((exec && exec.callId) || 'bridge') + ':tool:' + name;
        const input = {
          callId, name, arguments: toolArgs,
          ...(exec && exec.signal ? { signal: exec.signal } : {}),
          ...(exec && exec.agent ? { agent: exec.agent } : {}),
          calls: [{ type: 'tool-call', id: callId, name, arguments: JSON.stringify(toolArgs) }],
          maxParallelToolCalls: 1,
        };
        try {
          const executed = await toolsSvc().execute(input);
          const pick = (r) => {
            if (!r || typeof r !== 'object') return undefined;
            if (Array.isArray(r.results)) {
              const item = r.results.find((x) => x && x.callId === callId);
              return item && 'result' in item ? item.result : undefined;
            }
            return r;
          };
          const result = pick(executed);
          if (!result) return { ok: false, error: '工具调用没有返回结果' };
          if (result.isError) {
            const msg = result.error && result.error.message !== undefined ? String(result.error.message) : '工具执行失败';
            return { ok: false, error: msg };
          }
          return { ok: true, name, value: result.value };
        } catch (e) {
          return { ok: false, error: String((e && e.message) || e).slice(0, 400) };
        }
      },
    });
  } catch (e) { warn('tool_call 注册失败: ' + ((e && e.message) ?? e)); }

  /**
   * 这段提示是**每个会话各自一份**的：回调里的 sub 属于哪个会话就必须用哪个会话的组表。
   * 以前偷懒取 states.values()[0]（进程里第一个会话），后果是：A 会话加载/新增一组，
   * B 会话（可能是别的模式）的系统提示跟着变 → B 的前缀缓存白废一次。跨会话连带作废。
   */
  function stateForSub(sub) {
    try {
      if (!states.size) return null
      for (const key of [sub && sub.agent, sub && sub.session]) {
        const hit = key && typeof key === 'object' ? states.get(key) : null
        if (hit) return hit
      }
      const ids = []
      const addSid = (v) => { const s = String(v || '').replace(/^session-/, ''); if (s && ids.indexOf(s) < 0) ids.push(s) }
      try { addSid(sub && sub.session && sub.session.id) } catch {}
      try { addSid(sub && sub.agent && sub.agent.session && sub.agent.session.id) } catch {}
      try { addSid(sub && sub.scope && sub.scope.session && sub.scope.session.id) } catch {}
      try { addSid(sub && sub.scope && sub.scope.agent && sub.scope.agent.session && sub.scope.agent.session.id) } catch {}
      if (ids.length) {
        for (const [agent, st] of states) {
          const aid = String((agent && agent.session && agent.session.id) || '').replace(/^session-/, '')
          if (aid && ids.indexOf(aid) >= 0) return st
        }
      }
      // 只有一个会话时才敢认；多个会话又认不出来 → 交给下面的常量提示，绝不拿别人的表来写
      if (states.size === 1) return [...states.values()][0]
      return null
    } catch { return null }
  }

  /**
   * 这个上下文对应的 agent（用来补装热重载后丢掉的 state）。
   * agent/created 只在创建那一刻触发；插件文件一改被热重载后，老会话的 agent 不会再发一遍，
   * 新实例的 states 是空的 → 装配时找不到 state → 把 152 个工具的声明全放出去。
   * 只要拿得到 agent（assemble 的 context.agent / context.scope 就是），就地 ensure 一次。
   */
  function agentForInstall(o) {
    for (const a of [o && o.agent, o && o.scope && o.scope.agent, o && o.scope]) {
      try {
        if (a && typeof a === 'object' && a.session && a.ctx && a.ctx.tools && typeof a.ctx.tools.register === 'function') return a
      } catch {}
    }
    return null
  }

  /** 模型可见面里最新的 skill-catalog 条目；只有还留着一份完整目录（<available_skills>）才返回。 */
  function visibleSkillCatalog(agent) {
    try {
      const nodes = agent && agent.session && agent.session.surface && agent.session.surface.nodes
      if (!Array.isArray(nodes)) return null
      let latest = null
      let hasFull = false
      for (let i = nodes.length - 1; i >= 0; i--) {
        let ev
        try { ev = agent.session.eventAt(nodes[i]) } catch { continue }
        if (!ev || ev.type !== 'user/message') continue
        const src = ev.data && ev.data.source
        if (!src || src.kind !== 'skill-catalog' || !Array.isArray(src.entries)) continue
        const txt = (ev.data.content || []).filter((c) => c && c.type === 'text').map((c) => c.text || '').join('\n')
        if (!latest) latest = { entries: src.entries }
        if (txt.indexOf('<available_skills>') >= 0) { hasFull = true; break }
      }
      return latest && hasFull ? latest : null
    } catch { return null }
  }

  /** 宿主加了整份目录更新消息后，若旧目录还可见就把它改写成增量（source.entries 原样保留给宿主算 digest）。 */
  function slimSkillCatalogDecision(agent, decision) {
    if (cfg.skillCatalogDelta === false) return decision
    if (!decision || decision.kind !== 'enter' || !Array.isArray(decision.messages)) return decision
    const idx = decision.messages.findIndex((m) => m && m.source && m.source.kind === 'skill-catalog' && m.source.update === true && Array.isArray(m.source.entries))
    if (idx < 0) return decision
    const msg = decision.messages[idx]
    if (msg.source.incomplete === true) return decision
    const prev = visibleSkillCatalog(agent)
    if (!prev) return decision
    const original = (msg.content || []).filter((c) => c && c.type === 'text').map((c) => c.text || '').join('\n')
    const delta = buildCatalogDelta(prev.entries, msg.source.entries, original)
    if (!delta) return decision
    const messages = decision.messages.slice()
    messages[idx] = { ...msg, content: [{ type: 'text', text: delta }] }
    return { ...decision, messages }
  }

  try {
    // prepend：必须在 dsh-tool-skill 的 pre-step 外层——它 await next() 之后才插入整份目录。
    ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next()
      try { return slimSkillCatalogDecision(payload && payload.agent, decision) } catch (e) { warn('skill-catalog delta 失败: ' + ((e && e.message) ?? e)); return decision }
    }, { prepend: true })
  } catch (e) { warn('skill-catalog delta hook 挂不上: ' + ((e && e.message) ?? e)) }

  // 诊断工具（只在 cfg.diag === true 时注册）：不点亮，直接让宿主执行一个被藏起来的工具。
  // 目的：验证「纯桥」方案——不点亮能不能跑通。点亮一定会改写系统提示（PTC 下声明就在系统提示里）。
  if (cfg.diag === true) {
    try {
      ctx.tools.register({
        name: 'gate_probe',
        description: '诊断用：不点亮工具组，直接让宿主执行指定工具，验证 execute 会不会被自己的 deny 挡住。',
        parameters: { type: 'object', additionalProperties: false, properties: {
          tool: { type: 'string', description: '要执行的工具名' },
          args: { type: 'object', additionalProperties: true, description: '工具参数' },
        }, required: ['tool'] },
        output: { schema: { type: 'object', additionalProperties: true, properties: {} }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
        async execute(args, exec) {
          const st = ensure(exec && exec.agent);
          const name = String((args && args.tool) || '').trim();
          if (!st) return { ok: false, error: '这个会话没装上门控' };
          if (!name) return { ok: false, error: 'tool 必填' };
          const a = args && typeof args.args === 'object' && args.args ? args.args : {};
          const before = new Set(st.hidden);
          const callId = 'gateprobe-' + Date.now();
          let out = null; let err = null;
          try {
            out = await toolsSvc().execute({ callId, name, arguments: a,
              ...(exec && exec.signal ? { signal: exec.signal } : {}),
              ...(exec && exec.agent ? { agent: exec.agent } : {}),
              calls: [{ type: 'tool-call', id: callId, name, arguments: JSON.stringify(a) }], maxParallelToolCalls: 1 });
          } catch (e) { err = String((e && e.message) || e).slice(0, 400); }
          const changed = [...st.hidden].length !== before.size || [...st.hidden].some((x) => !before.has(x));
          const item = out && Array.isArray(out.results) ? out.results.find((x) => x && x.callId === callId) : out;
          const result = item && typeof item === 'object' && 'result' in item ? item.result : item;
          const flat = JSON.stringify(result === undefined ? out : result);
          return {
            ok: !err, tool: name, hiddenBefore: before.has(name), hiddenChanged: changed,
            threw: err, isError: !!(result && result.isError),
            error: result && result.error ? String(result.error.message !== undefined ? result.error.message : result.error).slice(0, 300) : null,
            valuePreview: flat ? flat.slice(0, 600) : null,
          };
        },
      });
    } catch (e) { warn('gate_probe 注册失败: ' + ((e && e.message) ?? e)) }
  }

  // ── surface 接缝：注册表不动，只重渲染模型看到的 tools:sdk 段 ──
  // 依据（dsh 0.2.2-rc.5 源码核实）：assemble() 只把 sections/contexts/variables 交给瀑布，
  // 工具表由宿主之后追加 → 声明文本是唯一可改的模型可见面；工具一直可执行，所以桥不用点亮。
  const SDK_SECTION = 'tools:sdk'
  const sdkPfCache = new Map()   // 'ts' | 'py' → programFormat（null = 复现不出来，不改写）
  function stateForScope(scope) {
    try {
      if (!scope || typeof scope !== 'object') return states.size === 1 ? [...states.values()][0] : null
      const direct = states.get(scope)
      if (direct) return direct
      const sid = String((scope.session && scope.session.id) || scope.id || '').replace(/^session-/, '')
      if (sid) for (const [agent, st] of states) {
        const aid = String((agent && agent.session && agent.session.id) || '').replace(/^session-/, '')
        if (aid && aid === sid) return st
      }
      return null
    } catch { return null }
  }
  /** 取本作用域能看到的全部工具 schema。
   *  0.2 用 ctx.tools.schemas()；0.3 删了它，改从 ctx.tools.visible(agent) 的 ToolDefinition 里投影。
   *  surface 接缝下不调 restrict，所以 visible 就是全量声明——这正是重渲染 tools:sdk 需要的全集。 */
  function schemasOf(scope, context) {
    const t = toolsSvc()
    if (typeof t.schemas === 'function') {
      try { const s = t.schemas(scope, context && context.toolSet); if (Array.isArray(s) && s.length) return s } catch {}
    }
    if (typeof t.visible !== 'function') return null
    try {
      const vis = t.visible(scope)
      const out = []
      for (const def of vis.values()) {
        if (!def || typeof def.name !== 'string' || !def.parameters) continue
        // 根注册表自己的 run_code 入口不在 bindings 里，宿主的 renderSdk 也不声明它；
        // 留在全集里会让「逐字节复现自检」失败，整段就改不动了。
        if (def.name === 'run_code') continue
        out.push({
          name: def.name,
          description: String(def.description || ''),
          parameters: def.parameters,
          output: def.output && def.output.schema !== undefined ? def.output.schema : {},
        })
      }
      return out
    } catch { return null }
  }
  function outputSchemaOf(name, scope, toolSet) {
    try {
      const def = typeof toolsSvc().get === 'function' ? toolsSvc().get(name, scope, toolSet) : null
      const out = def && def.output && typeof def.output === 'object' ? def.output.schema : undefined
      return out === undefined ? {} : out
    } catch { return {} }
  }
  /** surface 接缝写进 tools:sdk 的固定声明：常驻组（默认核心 + 经验库）+ tool_search，恒定不随会话/加载账本变化。
   *  1.2.0 曾只留 tool_search，模型看不到核心/经验工具的参数表、容易绕路或凭印象猜参数；
   *  这里保留常驻组声明（仍是常量，不会触发系统提示追加），其余工具用 tool_search 按需查。 */
  function surfaceKeep(declared) {
    const nm = cfg.searchName || SEARCH
    const rs0 = resident()
    return [...declared].filter((n) => n === nm || isResident(n, rs0))
  }
  function applySdkSection(assembly, context) {
    if (cfg.seam !== 'surface' || cfg.enabled === false) return assembly
    if (!assembly || !Array.isArray(assembly.sections)) return assembly
    const sec = assembly.sections.find((s) => s && s.name === SDK_SECTION)
    if (!sec || typeof sec.text !== 'string' || !sec.text) return assembly
    const scope = context && (context.scope || context.agent || context.session)
    // 补装 state 只服务于面板/统计，不参与声明集合的选择；拿不到 agent 时也不影响过滤。
    try { stateForScope(scope) || ensure(agentForInstall(context)) } catch {}
    // 热重载（插件目录里改文件）不会给已存在的会话补发 agent/created：新实例 states 空。
    // surface 的声明集合固定为全局最小集，不再依赖会话/agent 的激活账本；
    // 否则不同 agent 交替装配会一大一小，宿主每一步都追加一条“The following replaces…”系统消息，
    // 旧消息在压缩前不会消失，系统提示词会越滚越大。固定集合也保证热重载后第一次装配就能过滤。
    // 语言只能从段文本认（它是 PTC 语言的唯一公开载体）；认不出就不动，免得换了模型的编程面
    const lang = (sec.text.indexOf('interface ToolArgsMap') >= 0 || sec.text.indexOf('Available `run_code` tool `') >= 0) ? 'ts' : (sec.text.indexOf('TypedDict') >= 0 ? 'py' : '')
    if (!lang) return assembly
    // 瘦身（只改文本，不碰注册表）：两条路径共用
    const finish = (t) => {
      let x = t
      if (cfg.dropOutputTypes) { try { const s = stripOutputTypes(x); if (s && s.length < x.length) x = s } catch {} }
      if (cfg.trimDescriptions) {
        try {
          const skip = loadBearingTools(x).map((r) => r.tool)
          const r = trimToolDescriptions(x, { max: Number(cfg.trimMax) || 120, skip })
          if (r && r.text) x = r.text
        } catch {}
      }
      return x
    }
    // 首选：直接在宿主的原文上按条目删（不重渲染，天然逐字节保真）。
    // 0.3 的 renderToolsSdk 签名没变，但宿主声明集与 visible(agent) 不完全一致，逐字节复现过不了，
    // 那就别再复现——只删该删的块，其余一个字节不动。
    if (lang === 'ts') {
      try {
        const entries = parseSdkEntries(sec.text)
        const declared = new Set(entries.filter((e) => e.map === 'args').map((e) => e.name))
        if (declared.size > 1) {
          const keep = surfaceKeep(declared)
          if (keep.length > 0 && keep.length < declared.size) {
            const res = filterSdkTools(sec.text, keep)
            if (res && res.text && res.text !== sec.text) return { ...assembly, sections: assembly.sections.map((x) => (x && x.name === SDK_SECTION ? { ...x, text: finish(res.text) } : x)) }
          }
        }
      } catch (e) { warn('按条目过滤失败，退回重渲染: ' + ((e && e.message) ?? e)) }
    }
    // 重渲染只是兜底：它需要宿主的 renderToolsSdk。第一条「按条目删」只靠本文件的 sdkfold，
    // 渲染器还在加载 / 加载失败时也能过滤——不再因为一个 null 就把 151 个工具全放出去。
    if (!sdkRenderers || typeof sdkRenderers[lang] !== 'function') return assembly
    const render = sdkRenderers[lang]
    const schemas = schemasOf(scope, context)
    if (!Array.isArray(schemas) || !schemas.length) return assembly
    const all = schemas.map((s) => ({ ...s, output: outputSchemaOf(s.name, scope, context.toolSet) }))
    // programFormat 自检：拿全集必须能逐字节复现宿主当前这段，否则一步都不改（fail-open）
    let pf = sdkPfCache.get(lang)
    if (pf === undefined) {
      pf = null
      for (const cand of ['function-body', 'repl', 'script']) {
        try { if (render(all, cand) === sec.text) { pf = cand; break } } catch {}
      }
      sdkPfCache.set(lang, pf)
      if (!pf) { warn('tools:sdk 无法逐字节复现（programFormat 未知），surface 模式不改写'); return assembly }
    }
    const keep = surfaceKeep(new Set(all.map((s) => s.name)))
    const subset = all.filter((s) => keep.includes(s.name))
    if (!subset.length || subset.length >= all.length) return assembly
    let text = ''
    try { text = render(subset, pf) } catch (e) { warn('渲染子集失败: ' + ((e && e.message) ?? e)); return assembly }
    if (!text) return assembly
    // 瘦身只作用于这段文本：注册表、bindings、执行面都不动（见 tests/toolsdk-compress.mjs 的 A 组断言）
    text = finish(text)
    return { ...assembly, sections: assembly.sections.map((x) => (x && x.name === SDK_SECTION ? { ...x, text } : x)) }
  }
  try {
    ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
      const settled = typeof next === 'function' ? await next() : _assembly
      try {
        // 必须等渲染器就绪再过滤：第一次装配 / 刚重启后是冷启动，异步 import 没 await 的话
        // 这一步会把全量工具声明原样交给宿主（实测 151 工具 185,729 字符），下一步才缩回 19 个。
        if (cfg.seam === 'surface' && cfg.enabled !== false) await ensureSdkRenderers()
        return applySdkSection(settled, context)
      } catch (e) { warn('surface 改写失败: ' + ((e && e.message) ?? e)); return settled }
    })
  } catch (e) { warn('system-prompt/assemble 挂不上: ' + ((e && e.message) ?? e)) }

  // 给模型的提示：这个会话里有几组没加载（只报名字，不占版面）
  try {
    ctx.systemPrompt.section({
      name: 'dsh-ondemand-tools:prompt',
      order: 702,
      text: (sub) => {
        if (cfg.enabled === false) return ''
        // surface 下所有工具本来就能直调，提示必须是全局常量：不能带组数量、已加载状态或任何
        // 依赖 agent 的内容，否则每变一次宿主就追加一条系统消息，旧消息会一直占着上下文。
        if (cfg.seam === 'surface') {
          const nm = cfg.searchName || SEARCH
          return [
            '工具按需加载（照做省一步）：核心工具（read/write/edit/grep/glob/pwsh 等）和常驻组已写进工具声明，也能在 run_code 里 await tools.<名字>(参数) 直接调；其余工具不写进声明，但都已经可用。',
            '遇到需要某种能力却没看到对应工具时，先调 ' + nm + ' 查：query 搜关键词 / names 精确查名 / group 点名分组；不知道有哪些分组就不带参数调（看全表与样例）。别凭印象说没有这个工具，也不用手写脚本硬凑；搜不到换更通用、更短的词或不带参数看分组，连续两次查不到再认为没有。',
            '查到工具名和参数后，直接在 run_code 里写 await tools.<名字>(参数) 即可，同一步可用；不需要 tool_call、也没有加载/卸载步骤。参数不确定先 ' + nm + ' 看 schema，不要猜参数名试错。',
          ].join('')
        }
        // restrict：热重载后第一次装配也要补装 state，否则这条会退化成没有组表的常量提示。
        const s = stateForSub(sub) || ensure(agentForInstall(sub))
        // 认不出是哪个会话：写一句跟会话无关的常量提示。既不失礼，也不会让谁的缓存跟着别人抖。
        if (!s) return '工具按需加载：需要更多工具时先调 ' + (cfg.searchName || SEARCH) + '（不带参数看分组），命中即整组加载。'
        // 全组常驻（渊声默认）或本来就没藏东西：这段提示没有信息量，直接不写
        if (s.presetAll || !s.hidden || !s.hidden.size) return ''
        const all = []
        // 这一段必须逐字节稳定：它一变整个系统提示就重算，压缩插件（dsh-live-compact-x）
        // 按 system/message 量的固定开销也跟着抖。所以只写有哪些组，不写谁已加载；
        // 顺序也不能跟着工具表走——s.groups 是 view() 的顺序，点亮一组就会重排。
        // 固定按配置里的组顺序排，认不出的组排后面按 id 排。
        const canonical = Object.keys(groups)
        const rank = (id) => { const i = canonical.indexOf(String(id)); return i < 0 ? canonical.length : i }
        const ids = [...s.groups.keys()].filter((id) => (s.groups.get(id) || []).length)
        ids.sort((a, b) => rank(a) - rank(b) || String(a).localeCompare(String(b)))
        for (const id of ids) all.push(labelOf(id) + '(' + s.groups.get(id).length + ')')
        if (!all.length) return ''
        const nm = s.searchName || cfg.searchName
        // surface 接缝下没有"加载"这回事：查到名字就能在 run_code 里直接调（声明只是没写给它看）
        const how = cfg.seam === 'surface'
          ? '要用别组先用 ' + nm + ' 查（query 描述 / group 点名 / 不带参数看全表），拿到名字和参数后直接在 run_code 里写 await tools.<名字>(参数) 即可，不需要 tool_call、也没有"加载"这一步。'
          : '要用别组就先调 ' + nm + '（query 描述 / group 点名 / 不带参数看全表），命中即整组加载，下一步直接可用。'
        return '工具按需加载：核心工具常驻，其余 ' + all.length + ' 组是「' + all.join('、') + '」。' + how
      },
    })
  } catch (e) { warn('prompt section failed: ' + (e?.message ?? e)) }

  /** 面板展示和点击操作共用的状态选择：有未让位的会话就优先它。 */
  function panelLiveState() {
    const allStates = [...states.values()]
    return allStates.find((s) => !s.defer) || allStates[0] || null
  }

  function panelState() {
    // 有多个会话时优先展示未让位的会话，避免面板拿让位会话显示成「已藏 0 个」
    const live = panelLiveState()
    const residentSet = resident()
    // 先扫一遍插件包，拿到 工具名→包名，面板才标得出真来源
    if (live) { try { scanToolSources(live.catalog.map((e) => e.name)) } catch {} }
    const list = []
    if (live) {
      for (const [id, members] of live.groups) {
        const src = sourceOf(id, members)
        // 展示用的时间戳只认 activated（那是 Date.now()）；usage 存的是第几轮，不能拿来算小时数。
        const last = Number(live.activated.get(id)) || 0
        const gone = !!(live.dropped && live.dropped.has(id))
        list.push({ id, label: labelOf(id, src), size: members.length, sample: members.slice(0, 8), activated: isOn(live, id), resident: residentSet.has(id), preset: !!(live.presetAll || (live.presetSet && live.presetSet.has(id))), dropped: gone, lastUsedAt: last, ageHours: last ? Math.round((Date.now() - last) / 36e5) : 0, source: src })
      }
    }
    // 排序：常驻最上 → 认出来源的在中间 → 未登记来源垫底；同档按工具数从多到少。
    // 不再按「已加载」重排：分组按一下就从鼠标底下挪走，会让人以为按钮在乱跳。状态由按钮文字表达。
    const known = (g) => (g.source && g.source.pkg ? 1 : 0)
    list.sort((a, b) => (Number(!!b.resident) - Number(!!a.resident)) || (known(b) - known(a)) || (b.size - a.size) || a.id.localeCompare(b.id))
    return {
      ok: true,
      enabled: cfg.enabled !== false,
      mode: cfg.mode === 'shadow' ? 'shadow' : 'active',
      scopeKey: live ? scopeKey(live) : '(panel)',
      searchName: live ? live.searchName : cfg.searchName,
      live: !!live,
      deferred: live ? !!live.defer : false,
      // 热重载不会给已存在的会话补挂载：面板上要说清楚，别显示成全 0 像是坏了
      note: live ? '' : '这个会话还没装上门控（热重载所致）：重启应用或新开一个对话后生效；当前所有工具都是可见的。',
      catalog: live ? live.catalog.length : 0,
      visible: live ? Math.max(0, live.catalog.length - live.hidden.size) : 0,
      hidden: live ? live.hidden.size : 0,
      groups: list,
      decayTurns: Number(cfg.decayTurns) || 0,
      presetAll: live ? !!live.presetAll : false,
      seam: cfg.seam === 'surface' ? 'surface' : 'restrict',
      build: 'v11-seam',
      protect: [...protect],
      path: CONFIG_PATH,
    }
  }

  /**
   * 面板勾一个组：只动面板显示的那个会话。别的会话各有各的账，
   * 点一下就把别人的工具表也改了属于越权（这也是 scope 那一档被去掉的原因）。
   */
  function setGroup(gid, on) {
    // 必须改面板正在展示的那个状态。以前固定取 states[0]：若它是让位状态，
    // 面板展示的却是另一个会话，点「加载」就会一会儿变一会儿不变。
    const one = panelLiveState()
    if (!one) return panelState()
    if (on) one.activated.set(gid, Date.now()); else { one.activated.delete(gid); one.dropped.delete(gid) }
    // 面板手动加载/卸载：usage 记本轮（轮次账），不写时间戳
    one.usage.set(gid, one.turn)
    saveActivated(one)
    // 同一会话的派生 agent 共用一本账，但各自的 groups/hidden 是缓存。全部重算，
    // 避免面板拿到另一份还没刷新的缓存又跳回旧状态。
    const key = sessionKey({ agent: one.agent })
    for (const s of states.values()) {
      if (s === one || (s.agent && sessionKey({ agent: s.agent }) === key)) resync(s)
    }
    return panelState()
  }

  function setConfig(patch) {
    if (typeof patch.enabled === 'boolean') cfg.enabled = patch.enabled
    if (patch.mode === 'active' || patch.mode === 'shadow') cfg.mode = patch.mode
    const ts = toolsSvc()
    const forceSurface = typeof ts.view !== 'function' && (typeof ts.visible === 'function' || typeof ts.schemas === 'function')
    if (patch.seam === 'surface' || (patch.seam === 'restrict' && !forceSurface)) cfg.seam = patch.seam
    if (Number.isFinite(Number(patch.warm)) && Number(patch.warm) >= 0) cfg.warm = Math.floor(Number(patch.warm))
    const all = readJson(CONFIG_PATH, {})
    all.enabled = cfg.enabled !== false
    all.mode = cfg.mode
    all.seam = cfg.seam === 'surface' ? 'surface' : 'restrict'
    all.warm = Number(cfg.warm) || 0
    delete all.scope
    writeJson(CONFIG_PATH, all)
    for (const s of states.values()) resync(s)
    return panelState()
  }

  /** 面板手动刷新：同步重读宿主工具表（含来源归属）再返回，不等 tools/change 或 10 秒心跳。 */
  function refresh() {
    for (const st of states.values()) { try { resync(st) } catch (e) { warn('refresh failed: ' + (e?.message ?? e)) } }
    return panelState()
  }

  return { panelState, refresh, setGroup, setConfig, diag: () => cfg.diag === true, states }
}
