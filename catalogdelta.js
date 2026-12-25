// 技能目录增量压缩：把 DSH 宿主 dsh-tool-skill 的「目录变了就整份重发」改成只发差异。
// 只改模型看到的那条 user/message 的文本；source.entries 保持宿主原样（宿主用它算 digest / catalogHistory）。
// 前提：本会话当前的模型可见面里还留着至少一份完整目录（含 <available_skills>）。没有就返回 null，
// 让宿主按原样发全量（例如刚压缩过，旧目录已经不在 surface 里）。
// 纯函数，无 I/O；由 toolgate.js 的 agent/pre-step 外层钩子调用。

/** 把一份整目录更新改写成增量文本；不值得/不安全时返回 null（保持宿主原文）。 */
export function buildCatalogDelta(prevEntries, nextEntries, originalText) {
  try {
    if (!Array.isArray(prevEntries) || !Array.isArray(nextEntries)) return null
    const original = String(originalText || '')
    if (!original || original.indexOf('<available_skills>') < 0) return null
    const prev = new Map()
    for (const e of prevEntries) if (e && typeof e.name === 'string') prev.set(e.name, String(e.description == null ? '' : e.description))
    const next = new Map()
    for (const e of nextEntries) if (e && typeof e.name === 'string') next.set(e.name, String(e.description == null ? '' : e.description))
    if (!prev.size || !next.size) return null
    // 用宿主已经渲染好的那一行（描述已截断/已转义），别自己拼转义。
    const lineByName = new Map()
    for (const line of original.split('\n')) {
      const m = /^- `([^`]+)`: (.*)$/.exec(line)
      if (m && !lineByName.has(m[1])) lineByName.set(m[1], line)
    }
    const added = [], changed = [], removed = []
    for (const [name, desc] of next) {
      const line = lineByName.get(name) || ('- `' + name + '`: ' + desc)
      if (!prev.has(name)) added.push(line)
      else if (prev.get(name) !== desc) changed.push(line)
    }
    for (const name of prev.keys()) if (!next.has(name)) removed.push(name)
    if (!added.length && !changed.length && !removed.length) return null
    const out = ['<system-reminder>', '技能目录有更新（增量）。把它叠加到本会话里已有的 available_skills 目录：下面列出的以本消息为准，没列出的条目继续有效。', '']
    if (added.length) { out.push('新增：'); out.push(...added); out.push('') }
    if (changed.length) { out.push('修改：'); out.push(...changed); out.push('') }
    if (removed.length) { out.push('移除（不要再使用这些名字）：'); out.push(...removed.map((n) => '- `' + n + '`')); out.push('') }
    out.push('当前技能名（' + next.size + ' 个）：' + [...next.keys()].join('、'))
    out.push('')
    out.push('调用 `skill` 工具时用上面的准确名字；本目录只有摘要，需要正文仍要先用 `skill` 加载，再按技能说明执行。')
    out.push('</system-reminder>')
    const text = out.join('\n')
    // 改完不比原来省多少就不动。
    if (text.length >= original.length * 0.8) return null
    return text
  } catch { return null }
}