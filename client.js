// client.js — dsh-ondemand-tools 独立插件的浏览器半边：自己的设置页（不依赖主插件代码或接口）。
window.__ModuleLoader__.load({
  id: 'dsh-ondemand-tools',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    const react = require('react')
    const h = react.createElement

    const SECTION_ID = 'dsh-ondemand-tools'

    async function readJson(r) {
      const text = await r.text()
      try { return JSON.parse(text) } catch (e) { throw new Error('接口未就绪（HTTP ' + r.status + '）：' + String(text || '').trim().slice(0, 40)) }
    }
    function callAct(op, payload) {
      const url = '/api/dsh-ondemand-tools/act?op=' + encodeURIComponent(op) + '&payload=' + encodeURIComponent(JSON.stringify(payload || {}))
      return fetch(url, { headers: { accept: 'application/json' } }).then(async function (r) {
        const j = await readJson(r)
        if (!r.ok || (j && j.ok === false)) throw new Error((j && j.error) || ('HTTP ' + r.status))
        return j
      })
    }

    function DshToolgatePage() {
      const [tg, setTg] = react.useState(null)
      const [pending, setPending] = react.useState('')
      const [err, setErr] = react.useState('')
      const [msg, setMsg] = react.useState('')
      const inflight = react.useRef(null)
      const brand = 'var(--agiep-accent, #4176e6)'
      const dim = 'var(--dsw-alias-label-tertiary, #6b7280)'
      const soft = 'var(--dsw-alias-label-secondary, #4b5563)'
      const line = 'var(--dsw-alias-border-l2, rgba(0,0,0,.12))'

      // 一次只允许一个动作在飞：点击后先锁住，等响应回来再解锁。
      // 以前不锁，连点会同时发几次请求，旧的响应晚到就把新的状态盖回去，按钮看着反复变。
      const begin = function (kind, work) {
        if (inflight.current) return
        const token = {}
        inflight.current = token
        setPending(kind)
        Promise.resolve(work)
          .then(function (j) {
            if (inflight.current !== token) return
            if (j && j.ok !== false) { setTg(j); setErr('') }
            else setErr((j && j.error) || '读不到工具加载状态')
          })
          .catch(function (e) { if (inflight.current === token) setErr(String((e && e.message) || e)) })
          .finally(function () {
            if (inflight.current !== token) return
            inflight.current = null
            setPending('')
          })
      }
      const load = function () {
        begin('load', fetch('/api/dsh-ondemand-tools/state', { headers: { accept: 'application/json' } }).then(readJson))
      }
      react.useEffect(function () {
        load()
        return function () { inflight.current = null }
      }, [])
      const update = function (patch) { begin('update', callAct('toolset', patch)) }
      const toggleGroup = function (id, on) { begin('group:' + id, callAct('toolgroup', { id: id, activated: !!on })) }
      const busy = pending !== ''

      const sw = h('button', { type: 'button', role: 'switch', 'aria-checked': tg && tg.enabled ? 'true' : 'false', disabled: busy,
        onClick: function () { if (tg && !busy) update({ enabled: !tg.enabled }) },
        style: { display: 'flex', alignItems: 'center', gap: '8px', background: 'transparent', border: 'none', padding: 0, cursor: busy ? 'default' : 'pointer', fontFamily: 'inherit', fontSize: '12px', opacity: busy ? .6 : 1 } },
        h('span', { 'aria-hidden': true, style: { width: '32px', height: '18px', borderRadius: '999px', position: 'relative', background: tg && tg.enabled ? brand : 'rgba(120,120,120,.3)' } },
          h('span', { style: { position: 'absolute', top: '2px', left: '2px', width: '14px', height: '14px', borderRadius: '50%', background: '#fff', transform: tg && tg.enabled ? 'translateX(14px)' : 'none', transition: 'transform .18s' } })),
        h('span', null, tg && tg.enabled ? '已启用' : '已关闭'))

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', fontSize: '12px', color: 'inherit', width: '100%', boxSizing: 'border-box' } },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
          h('div', null,
            h('div', { style: { fontSize: '15px', fontWeight: 600 } }, '工具按需加载'),
            h('div', { style: { fontSize: '11px', color: dim, marginTop: '2px' } }, '独立插件 dsh-ondemand-tools v' + ((tg && tg.version) || '1.2.0'))),
          h('button', { type: 'button', onClick: load, disabled: busy, 'aria-busy': pending === 'load' ? 'true' : 'false',
            style: { padding: '5px 12px', borderRadius: '7px', border: '1px solid ' + line, background: 'transparent', cursor: busy ? 'default' : 'pointer', opacity: busy ? .6 : 1 } }, pending === 'load' ? '读取中…' : '重新读取')),
        err ? h('div', { role: 'status', style: { padding: '8px 10px', borderRadius: '8px', border: '1px solid rgba(217,119,6,.3)', color: '#b45309', fontSize: '12px' } }, err) : null,
        h('div', { style: { padding: '12px 14px', borderRadius: '12px', border: '1px solid ' + line, background: 'var(--dsw-alias-bg-layer-2, #fff)', display: 'flex', flexDirection: 'column', gap: '10px' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' } }, sw,
            h('span', { style: { fontSize: '11px', color: dim } }, '核心工具永不隐藏；其余工具按组用 tool_search 按需检索加载。')),
          !tg ? h('div', { style: { color: dim } }, '读取配置…') : h('div', null,
            tg.note ? h('div', { style: { fontSize: '11px', color: '#b45309', marginBottom: '6px' } }, tg.note) : null,
            h('div', { style: { fontSize: '11px', color: soft, marginBottom: '8px' } },
              '常驻可见 ' + (tg.visible || 0) + ' 个 · 已藏 ' + (tg.hidden || 0) + ' 个 · 分组 ' + ((tg.groups || []).length) + ' 组' + (tg.seam ? ' · 接缝 ' + tg.seam : '')),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(96px, 1fr) 44px minmax(96px, 130px) 82px', gap: '8px', padding: '4px 2px', borderBottom: '1px solid ' + line, fontSize: '10px', color: dim } },
              h('span', null, '分组'), h('span', { style: { textAlign: 'right' } }, '工具'), h('span', null, '来源'), h('span', { style: { textAlign: 'right' } }, '状态')),
            (tg.groups || []).map(function (g) {
              return h('div', { key: 'g-' + g.id, title: (g.sample || []).join(' '),
                style: { display: 'grid', gridTemplateColumns: 'minmax(96px, 1fr) 44px minmax(96px, 130px) 82px', alignItems: 'center', gap: '8px', padding: '6px 2px', borderTop: '1px solid color-mix(in srgb, currentColor 8%, transparent)' } },
                h('span', { style: { fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, g.label),
                h('span', { style: { textAlign: 'right', color: dim, fontSize: '11px' } }, g.size),
                h('span', { style: { color: dim, fontSize: '10.5px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, (g.source && g.source.pkg) || '内置'),
                g.resident
                  ? h('span', { style: { textAlign: 'right', color: dim, fontSize: '11px' } }, '常驻')
                  : h('button', { type: 'button', disabled: busy, 'aria-busy': pending === 'group:' + g.id ? 'true' : 'false', onClick: function () { if (!busy) toggleGroup(g.id, !g.activated) }, style: { marginLeft: 'auto', minWidth: '58px', padding: '2px 8px', borderRadius: '999px', border: '1px solid ' + (g.activated ? brand : line), color: g.activated ? brand : soft, background: 'transparent', cursor: busy ? 'default' : 'pointer', fontSize: '11px', opacity: busy ? .6 : 1 } }, pending === 'group:' + g.id ? '处理中' : (g.activated ? '已加载' : '加载')))
            }))),
        msg ? h('div', { style: { fontSize: '11px', color: soft } }, msg) : null,
        h('div', { style: { fontSize: '11px', lineHeight: 1.7, color: dim } },
          h('div', null, tg && tg.path ? '配置文件：' + tg.path : ''),
          h('div', null, '若安装了「智能体Pro」，也可在它的「工具加载」设置页管理本扩展。')))
    }

    class DshToolgatePageSafe extends react.Component {
      constructor(props) { super(props); this.state = { err: '' } }
      static getDerivedStateFromError(err) { return { err: String((err && err.message) || err) } }
      render() {
        if (this.state.err) return h('div', { style: { padding: '12px', color: '#b45309' } }, '设置页渲染出错：' + this.state.err)
        return h(DshToolgatePage, this.props)
      }
    }

    function Icon(props) {
      const s = (props && props.size) || 18
      return h('svg', { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
        h('rect', { x: 3, y: 4, width: 10, height: 3, rx: 1.5, fill: 'currentColor', opacity: .9 }),
        h('rect', { x: 3, y: 9, width: 8, height: 3, rx: 1.5, fill: 'currentColor', opacity: .55 }),
        h('circle', { cx: 15.5, cy: 15.5, r: 4.5, stroke: 'currentColor', strokeWidth: 2 }),
        h('line', { x1: 19, y1: 19, x2: 21.5, y2: 21.5, stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round' }))
    }

    function apply(ctx) {
      ctx.slots.inject('settings.section', function () {
        return ctx.slots.register(
          { name: 'settings.section', id: SECTION_ID, order: 63, label: function () { return '工具按需加载' } },
          DshToolgatePageSafe)
      })
      try {
        ctx.slots.inject('settings.section.icon', function () {
          return ctx.slots.register({ name: 'settings.section.icon', id: SECTION_ID, order: 63 }, Icon)
        })
      } catch (e) { /* 宿主无图标槽时只显示文字入口 */ }
    }
    exports.apply = apply
    exports.inject = ['slots']
    return module.exports
  },
})
