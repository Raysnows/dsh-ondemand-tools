// SDK 段压缩：只改提示词文本，不碰注册表和执行面。
// 纯字符串变换，供 tests/toolsdk-compress.mjs 逐条验证。

/** 找以 'interface <name> {' 开头的块，返回 [start,end) 区间（end 在块后换行之后）。 */
export function interfaceRange(text, name) {
  const head = 'interface ' + name + ' {';
  const i = text.indexOf(head);
  if (i < 0) return null;
  // 用行首的孤立 } 作块尾（注释里的花括号不影响），比逐字符配平稳
  const close = text.indexOf('\n}', i);
  if (close < 0) return null;
  let end = close + 2;
  if (text[end] === '\n') end++;
  return [i, end];
}

/** 在 TS 类型串里从 '<' 起找配对的 '>'（跳过字符串字面量类型与块注释）。返回闭合 '>' 后的下标，找不到返回 -1。 */
function matchTypeAngle(src, ltIdx) {
  let depth = 0;
  for (let i = ltIdx; i < src.length; i++) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); if (e < 0) return -1; i = e + 1; continue; }
    if (c === "'" || c === '"' || c === String.fromCharCode(96)) {
      const q = c;
      i++;
      while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; }
      continue;
    }
    if (c === '<') depth++;
    else if (c === '>') { depth--; if (depth === 0) return i + 1; }
  }
  return -1;
}

/**
 * 去掉工具返回值类型，参数表与参数注释逐字节保留：
 * 1) 0.3 格式：删掉 interface ToolOutputMap 整块；
 * 2) DSH 0.4 格式：把工具签名里的 => Promise<{…长返回值结构…}> 收成 => Promise<any>
 *    （PTC 运行用 stripTypeScriptTypes 只剥类型、不跑类型检查，调用方只需要参数规格）。
 */
export function stripOutputTypes(text) {
  let out = String(text || '');
  const r = interfaceRange(out, 'ToolOutputMap');
  if (r) out = out.slice(0, r[0]) + out.slice(r[1]);
  if (out.indexOf('=> Promise<') < 0) return out;
  const fenceOpen = String.fromCharCode(96,96,96) + 'ts\n';
  const fenceClose = '\n' + String.fromCharCode(96,96,96);
  return out.replace(/```ts\n([\s\S]*?)\n```/g, (full, code) => {
    if (!/\btools\.[A-Za-z_$][\w$]*\s*:/.test(code) || code.indexOf('=> Promise<') < 0) return full;
    let res = '', pos = 0;
    const re = /=> Promise</g;
    let m;
    while ((m = re.exec(code)) !== null) {
      const ltIdx = m.index + m[0].length - 1;
      const end = matchTypeAngle(code, ltIdx);
      if (end < 0) continue;
      res += code.slice(pos, m.index) + '=> Promise<any>';
      pos = end;
      re.lastIndex = end;
    }
    if (!res) return full;
    return fenceOpen + res + code.slice(pos) + fenceClose;
  });
}

const KEY = /^  ([a-z_][a-z0-9_]*): /;
const DOC = /^  \/\*\* (.+) \*\/$/;

/** 文档注释在 key 之前，所以要先缓存注释、等下一个 key 到了再决定压不压。 */
export function trimToolDescriptions(text, opts = {}) {
  const max = opts.max ?? 120;
  const skip = new Set(opts.skip || []);
  const out = [];
  const trimmed = [];
  let pending = -1;
  let body = '';
  for (const ln of text.split('\n')) {
    const key = ln.match(KEY);
    if (key) {
      if (pending >= 0 && !skip.has(key[1])) {
        // 中文句子以“。”/“！”/“？”结尾，通常不带空格；英文句点后才有空格。
        // 以前只认 [。.]\s，中文首句永远匹配不到，只能硬切到 max 字符（实测 24 条中文描述被腰斩）。
        const cut = body.search(/[。！？]|\.\s/);
        let s = cut > 0 ? body.slice(0, cut + 1) : body;
        if (s.length > max) s = s.slice(0, max) + '…';
        if (s.length < body.length) {
          out[pending] = '  /** ' + s + ' */';
          trimmed.push({ tool: key[1], before: body.length, after: s.length });
        }
      }
      pending = -1; body = '';
      out.push(ln);
      continue;
    }
    const doc = ln.match(DOC);
    // 注释属于它后面的那个 key：连续两条时以最后一条为准
    if (doc) { pending = out.length; body = doc[1]; out.push(ln); continue; }
    out.push(ln);
  }
  return { text: out.join('\n'), trimmed };
}

/** 描述是唯一规格来源的工具：参数里有 JsonValue/unknown/Record，且注释 > 400 字符。 */
export function loadBearingTools(text) {
  const res = [];
  let tool = null;
  let doc = '';
  let pendingDoc = '';
  let pendingCodeish = false;
  let untyped = false;
  let codeish = false;
  const flush = () => {
    // 带 inline 语法（有花括号）的描述天然是规格，压了就丢信息
    if (tool && ((untyped && doc.length > 400) || codeish)) res.push({ tool, docChars: doc.length, doc: doc.slice(0, 80) });
    tool = null; doc = ''; untyped = false; codeish = false;
  };
  for (const ln of text.split('\n')) {
    const key = ln.match(KEY);
    if (key) { flush(); tool = key[1]; doc = pendingDoc; codeish = pendingCodeish; pendingDoc = ''; pendingCodeish = false; continue; }
    const d = ln.match(DOC);
    if (d) { pendingDoc = d[1]; if (/\{/.test(d[1])) pendingCodeish = true; continue; }
    if (tool && /JsonValue\[\]|: unknown;|Record<string, JsonValue>/.test(ln)) untyped = true;
  }
  flush();
  return res;
}

/** 解析 tools:sdk 文本里的工具条目（ToolArgsMap / ToolOutputMap）。条目含前置注释行。 */
export function parseSdkEntries(text) {
  const lines = text.split('\n');
  const entries = [];
  // DSH 0.4 起的 ts 段格式：每个工具是「Available `run_code` tool `<name>`:」标题 + 描述 + 一个 ```ts 签名块，
  // 不再有 interface ToolArgsMap。按标题定位、整块删，保证前缀/其余字节原样不动。
  for (let i = 0; i < lines.length; i++) {
    const head = lines[i].match(/^Available `run_code` tool `([^`]+)`:$/);
    if (!head) continue;
    let fence = -1, close = -1;
    for (let j = i + 1; j < lines.length; j++) {
      if (fence < 0) { if (/^```/.test(lines[j])) fence = j; }
      else if (/^```\s*$/.test(lines[j])) { close = j; break; }
    }
    if (close < 0) continue;
    entries.push({ name: head[1], map: 'args', start: i, end: close });
    i = close;
  }
  if (entries.length) return entries;
  let map = null, depth = 0;
  const strip = (l) => l.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '');
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (/^interface ToolArgsMap \{$/.test(ln)) { map = 'args'; depth = 1; continue; }
    if (/^interface ToolOutputMap \{$/.test(ln)) { map = 'output'; depth = 1; continue; }
    if (!map) continue;
    if (depth === 1 && /^\}$/.test(ln)) { map = null; continue; }
    const key = depth === 1 && ln.match(/^  ([a-z_][a-z0-9_]*): /);
    if (key) {
      let start = i;
      while (start > 0 && /^  (\/\*\*|\*)/.test(lines[start - 1])) start--;
      let d = 0, end = i;
      for (let j = i; j < lines.length; j++) {
        const s = strip(lines[j]);
        for (const c of s) { if (c === '{' || c === '(' || c === '[') d++; else if (c === '}' || c === ')' || c === ']') d--; }
        if (d === 0 && /;\s*$/.test(lines[j])) { end = j; break; }
      }
      entries.push({ name: key[1], map, start, end });
      i = end;
      continue;
    }
  }
  return entries;
}

/** 只保留 keep 里的工具条目，其余整块（含前置注释）删掉。返回 {text, removed, kept}。 */
export function filterSdkTools(text, keep) {
  const entries = parseSdkEntries(text);
  if (!entries.length) return { text, removed: [], kept: [] };
  const keepSet = keep instanceof Set ? keep : new Set(keep || []);
  const drop = entries.filter((e) => !keepSet.has(e.name));
  const kept = entries.filter((e) => keepSet.has(e.name)).map((e) => e.name);
  if (!drop.length) return { text, removed: [], kept };
  const lines = text.split('\n');
  const kill = new Set();
  for (const e of drop) for (let i = e.start; i <= e.end; i++) kill.add(i);
  const out = lines.filter((_, i) => !kill.has(i));
  return { text: out.join('\n'), removed: drop.map((e) => e.name), kept };
}
