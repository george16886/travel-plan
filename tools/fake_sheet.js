// 假的 Google 試算表：讓 tools/test.js 在電腦上跑 WebApi.gs（不連線、不碰真的試算表）。
// 只做 WebApi.gs 用得到的部分；data 是網站讀到的格式 { sheets: { 分頁: { rows, merges } } }
const vm = require('vm');

module.exports = function fakeSheet(code, data, props = { EDIT_TOKEN: 'test1234' }) {
  const cache = {};
  const book = new Map();
  for (const [name, s] of Object.entries(data.sheets)) {
    book.set(name, {
      rows: s.rows.map((r) => r.map((x) => x && { v: x.v, l: x.l, f: typeof x.f === 'string' ? x.f : x.f ? '=GOOGLEMAPS_DURATION(B22, E22, "driving")' : '' })),
      merges: (s.merges || []).map((m) => [...m]),
    });
  }
  const width = (s) => Math.max(1, ...s.rows.map((r) => r.length));
  const overlap = (m, r, c, nr, nc) => m[0] < r + nr && m[2] >= r && m[1] < c + nc && m[3] >= c;

  function sheet(name) {
    const s = book.get(name);
    if (!s) return null;
    const at = (r, c) => s.rows[r]?.[c] || null;
    const put = (r, c, x) => { while (s.rows.length <= r) s.rows.push([]); const row = s.rows[r]; while (row.length <= c) row.push(null); row[c] = x; };
    const last = (f) => { let n = 0; s.rows.forEach((r, i) => r.forEach((x, c) => { if (x && x.v !== '') n = Math.max(n, f(i, c) + 1); })); return n; };
    const shift = (from, by) => s.merges.forEach((m) => { if (m[0] >= from) m[0] += by; if (m[2] >= from) m[2] += by; });
    // r、c 從 0 開始
    const range = (r, c, nr = 1, nc = 1) => {
      const grid = (f) => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, k) => f(at(r + i, c + k))));
      const show = (x) => x?.v ?? '', rich = (x) => ({ getLinkUrl: () => x?.l || null, getRuns: () => [], getText: () => show(x) });
      const R = {
        getRow: () => r + 1, getColumn: () => c + 1, getLastRow: () => r + nr, getLastColumn: () => c + nc, getNumRows: () => nr,
        getSheet: () => api,
        getValue: () => show(at(r, c)), getDisplayValue: () => show(at(r, c)), getFormula: () => at(r, c)?.f || '', getNumberFormat: () => 'General', getRichTextValue: () => rich(at(r, c)),
        getValues: () => grid(show), getDisplayValues: () => grid(show), getFormulas: () => grid((x) => x?.f || ''), getRichTextValues: () => grid(rich),
        setValue: (v) => { put(r, c, { v: String(v).replace(/^'/, '') }); return R; },
        setRichTextValue: (t) => { put(r, c, { v: t.v, l: t.l }); return R; },
        setFormula: (f) => { put(r, c, { v: 'Loading...', f }); return R; },
        clearContent: () => { for (let i = 0; i < nr; i++) for (let k = 0; k < nc; k++) if (at(r + i, c + k)) put(r + i, c + k, null); return R; },
        setFontWeight: () => R, setBackground: () => R,
        getMergedRanges: () => s.merges.filter((m) => overlap(m, r, c, nr, nc)).map((m) => range(m[0], m[1], m[2] - m[0] + 1, m[3] - m[1] + 1)),
        breakApart: () => {
          const hit = s.merges.filter((m) => overlap(m, r, c, nr, nc));
          // 跟真的一樣：範圍要包住整個合併格
          if (hit.some((m) => m[0] < r || m[2] >= r + nr || m[1] < c || m[3] >= c + nc)) throw new Error('範圍要包含整個合併儲存格');
          s.merges = s.merges.filter((m) => !hit.includes(m)); return R;
        },
        mergeAcross: () => {
          if (s.merges.some((m) => overlap(m, r, c, nr, nc))) throw new Error('跟其他合併重疊');
          for (let i = 0; i < nr; i++) s.merges.push([r + i, c, r + i, c + nc - 1]);
          return R;
        },
        copyTo: (d) => { for (let i = 0; i < nr; i++) for (let k = 0; k < nc; k++) put(d.getRow() - 1 + i, d.getColumn() - 1 + k, structuredClone(at(r + i, c + k))); },
      };
      return R;
    };
    const api = {
      getName: () => name, getParent: () => ss,
      getRange: (r, c, nr, nc) => { if (!(r >= 1 && c >= 1)) throw new Error('範圍不對'); return range(r - 1, c - 1, nr, nc); },
      getLastRow: () => last((r) => r), getLastColumn: () => last((_, c) => c),
      getMaxRows: () => Math.max(1000, s.rows.length), getMaxColumns: () => Math.max(26, width(s)),
      insertRowBefore: (r) => { while (s.rows.length < r - 1) s.rows.push([]); s.rows.splice(r - 1, 0, []); shift(r - 1, 1); },
      deleteRow: (r) => { s.rows.splice(r - 1, 1); s.merges = s.merges.filter((m) => !(m[0] === r - 1 && m[2] === r - 1)); shift(r, -1); },
    };
    return api;
  }
  const ss = { getSheetByName: sheet, getName: () => data.title || '測試', getSpreadsheetTimeZone: () => 'Asia/Taipei', getUrl: () => '' };
  const ctx = {
    SpreadsheetApp: { getActive: () => ss, flush() {}, newRichTextValue: () => { const t = { v: '', l: '' }; const b = { setText: (v) => { t.v = v; return b; }, setLinkUrl: (l) => { t.l = l; return b; }, build: () => t }; return b; } },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache[k] ?? null, put: (k, v) => { cache[k] = v; } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: { createTextOutput: (s) => ({ s, setMimeType() { return this; } }), MimeType: { JSON: 1 } },
    Logger: { log() {} },
    GOOGLEMAPS_DURATION() {}, // Code.gs 的公式，真的試算表才會算
  };
  vm.createContext(ctx); vm.runInContext(code, ctx);
  return {
    formula: (name, r, c) => book.get(name).rows[r - 1]?.[c - 1]?.f || '',
    get: () => JSON.parse(ctx.doGet({ parameter: {} }).s),
    post: (body) => JSON.parse(ctx.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify({ token: props.EDIT_TOKEN, ...body }) } }).s),
  };
};
