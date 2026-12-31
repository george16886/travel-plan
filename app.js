'use strict';
/* 旅遊行程網頁：資料來自 Google 試算表（Apps Script 即時讀寫，或 GitHub Actions 產生的快照）。
 * 所有欄位都記得它在試算表中的位置（分頁、列、欄），編輯時直接寫回那一格。 */

const CFG = window.TRIP_CONFIG || {};
const CACHE_KEY = 'trip-data-v1';
const TOKEN_KEY = 'trip-edit-token';
const PACK_KEY = 'trip-pack-checked';
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
/** 往後 n 天（用年月日算，不加毫秒：有日光節約時間的地方加 24 小時會差一天） */
const addDay = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

const state = {
  data: null,
  view: (location.hash.slice(1).split('/')[0] || 'money'), // 首頁是記帳；#plan/all 直接開行程總覽
  day: location.hash === '#plan/all' ? 'all' : null, // 目前選的日期欄（0 起算），'all' 表示總覽
  edit: false,
  placeFilter: { q: '', kind: 'all', region: 'all', day: 'all', onlyPlanned: false },
  weather: {},
  flightDraft: null,
  needsRender: false,
  afterRender: [],
  geoOutdated: false,
};

/* ---------- 小工具 ---------- */

/** 可愛插圖圖示（icons.js） */
const ico = (n) => h('span', { class: 'ico ico-' + n, html: (window.ICONS || {})[n] || '' });

/** 可以放進 href / src 的網址：http(s)、站內相對路徑、#、mailto:、tel:、blob:（分享圖） */
const safeUrl = (u) => !/^\s*[a-z][\w+.-]*:/i.test(String(u)) || /^\s*(https?|mailto|tel|blob):/i.test(String(u));
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'html') el.innerHTML = v; // 只用在固定字串
      else if ((k === 'href' || k === 'src') && !safeUrl(v)) continue; // 資料裡的連結只放 http(s)：擋掉 javascript: 這類
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const mapUrl = (q) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
const isMapLink = (l) => /^https?:\/\/[^/?#]*(maps\.app\.goo\.gl|google\.[a-z.]+\/maps|goo\.gl\/maps)/i.test(l || '') || /^https?:\/\/(www\.)?google\.[a-z.]+\/maps/i.test(l || '');
/** 查座標時優先用 Google 地圖連結（試算表的 WebApi.gs 是新版、看得懂連結才用） */
const linkGeo = () => (state.data?.kit || 0) >= 2;
const mapQ = (...links) => (linkGeo() && links.find(isMapLink)) || null;
/** 試算表的 WebApi.gs 能不能合併儲存格（新增、刪除住宿和交通，改住幾晚、租車幾天） */
const canShape = () => (state.data?.kit || 0) >= 4;
const fmtMoney = (n) => (Math.round(n) || 0).toLocaleString('zh-TW');
const num = (s) => {
  const n = parseFloat(String(s || '').replace(/[^\d.-]/g, ''));
  return isNaN(n) ? 0 : n;
};
/** 使用者填的數字（15,000、NT$ 15000、4 人）→ '15000'；不是一個數字（2-3、兩萬、1.5萬）→ null */
const plainNum = (s) => {
  const m = /^[^\d.-]*(\d[\d,]*(?:\.\d+)?)[^\d萬万千百kK]*$/.exec(String(s || '').replace(/\s/g, ''));
  return m ? String(num(m[1])) : null;
};
/** 同上，但可以是負數（退款），空白回 ''；不是一個數字回 null（照 JoTrip） */
const numText = (s) => {
  const t = String(s || '').replace(/\s/g, '');
  const neg = /^[^\d.-]*-(?=\d)/.test(t), n = t && plainNum(neg ? t.replace('-', '') : t);
  return n && neg && n !== '0' ? '-' + n : n;
};
const NUM_HINT = '請填一個數字，例如 15000';
function parseDate(s) {
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(s || '');
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}
const md = (d) => `${d.getMonth() + 1}/${d.getDate()}`;
const sameDay = (a, b) => a && b && a.toDateString() === b.toDateString();
function isError(v) { return /^#(ERROR|REF|N\/A|VALUE|NAME)/.test(v || ''); }
function shortUrl(u) {
  try { const x = new URL(u); return x.hostname.replace(/^www\./, '') + (x.pathname.length > 1 ? '/…' : ''); } catch { return u; }
}

function toast(msg, ms = 2600) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), ms);
}

/* ---------- 試算表模型 ---------- */

function sheet(name) { return state.data?.sheets?.[name] || { rows: [], merges: [] }; }
function cell(name, r, c) { return sheet(name).rows[r]?.[c] || null; }
function val(name, r, c) { return cell(name, r, c)?.v || ''; }
function setLocal(name, r, c, v, l) {
  const sh = state.data.sheets[name] || (state.data.sheets[name] = { rows: [], merges: [] });
  while (sh.rows.length <= r) sh.rows.push([]);
  const row = sh.rows[r];
  while (row.length <= c) row.push(null);
  const old = row[c];
  row[c] = v === '' ? null : { ...(old || {}), v, ...(l !== undefined ? { l } : {}) };
  if (row[c] && !row[c].l) delete row[c].l;
}
/** 存檔要等幾秒，先在畫面上加進去：這一欄從 r 列起第一個空格（跟 WebApi.gs 的 append 找的位置一樣） */
function appendLocal(name, r, c, v, l) {
  const rows = sheet(name).rows;
  while (rows[r]?.[c]?.v) r++;
  setLocal(name, r, c, v, l || undefined);
}
/** 新增一整列：畫面上馬上出現（標「儲存中」，存好前不能改），背景只寫一次試算表。
 * 位置照 WebApi.gs 的 findTargetRow_ 找，後面接著改別列時列號才對得上；存好後換成試算表的內容 */
function insertNow(ops) {
  queueOps(ops, { now: true, reload: true });
  for (const o of ops) {
    if (o.op !== 'insert') { setLocal(o.sheet, o.row - 1, o.col - 1, o.v); continue; } // 記帳第一次用時補的欄位標題
    setLocal(o.sheet, 0, 0, val(o.sheet, 0, 0)); // 分頁還沒有資料時先建起來
    // 跟 WebApi.gs 一樣：要寫的格子有東西就跳過；A 欄有字的（記帳、美食景點的分類標題）也跳過，物品分頁除外
    const rows = sheet(o.sheet).rows, check = [...new Set([...(o.checkCols || []), ...Object.keys(o.cols).map(Number), ...(o.sheet !== '物品' ? [1] : [])])];
    const end = o.endRow ? o.endRow - 1 : rows.length;
    let r = o.startRow - 1;
    while (r < end && check.some((c) => rows[r]?.[c - 1]?.v)) r++;
    if (r >= end) { r = end; if (o.endRow) rows.splice(r, 0, []); }
    for (const [c, x] of Object.entries(o.cols)) { setLocal(o.sheet, r, c - 1, x.v, x.l); rows[r][c - 1].tmp = 1; }
  }
}
const savingCard = (rf, el) => (cell(rf.sheet, rf.r, rf.c)?.tmp ? markSaving(el) : el);
const rowSaving = (name, r) => !!sheet(name).rows[r]?.some((x) => x?.tmp);
const savingTag = () => h('span', { class: 'pill saving-tag' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), '儲存中');
/** 還沒存好的那一項：淡一點、不能按 */
function markSaving(el) { el.classList.add('saving'); el.inert = true; return el; }
/** 刪掉整列（記帳、美食景點、備註、日常用語的 ✕）：畫面上馬上拿掉，上方的標籤顯示「已刪除，儲存中…」 */
function deleteRowNow(name, r, c, old) {
  queueOps([{ op: 'deleteRow', sheet: name, row: r + 1, col: c + 1, old }], { now: true, reload: true });
  sheet(name).rows.splice(r, 1);
  render();
}
function findRow(name, label, from = 0) {
  const rows = sheet(name).rows;
  for (let r = from; r < rows.length; r++) if ((rows[r]?.[0]?.v || '').trim() === label) return r;
  return -1;
}
/** 一個可編輯的欄位參照 */
function ref(name, r, c) { const x = cell(name, r, c); return { sheet: name, r, c, v: x?.v || '', l: x?.l || '', f: !!x?.f }; }

/* ---------- 解析：行程表 ---------- */

function parsePlan() {
  const S = '行程表';
  const rows = sheet(S).rows;
  const days = [];
  (rows[0] || []).forEach((x, c) => {
    const d = c > 0 && parseDate(x?.v);
    if (d) days.push({ c, date: d });
  });
  const rRegion = findRow(S, '區域');
  const rAir = findRow(S, '天上交通');
  const rGround = findRow(S, '路上交通');
  const rStay = findRow(S, '住宿');
  // 路上交通可以有好幾段，每段到自己的「Price (NT$)」為止（例如先 JR、再租車）；住宿之前的都算
  const groundLegs = [];
  if (rGround >= 0) {
    const stop = rStay > rGround ? rStay : rows.length;
    const label = (r) => (rows[r]?.[0]?.v || '').trim();
    let from = rGround;
    for (let r = rGround + 1; r < stop; r++) if (label(r) === 'Price (NT$)') { groundLegs.push({ from, to: r, price: r }); from = r + 1; }
    if (!groundLegs.length) groundLegs.push({ from, to: Math.min(from + 3, stop), price: -1 });
    else {
      // 最後一段忘了寫 Price 那列：有填東西就照樣算一段，住宿前面的空白列不算（照 JoTrip 24085df）
      let to = from;
      while (to < stop && !label(to)) to++;
      const filled = (r) => days.some((d) => (rows[r]?.[d.c]?.v || '').trim());
      while (to > from && !filled(to - 1)) to--;
      if (to > from) groundLegs.push({ from, to, price: -1 });
    }
  }
  const rHotel = findRow(S, '酒店', rStay);
  const rAddr = findRow(S, '地址', rStay);
  const rPeople = findRow(S, '人數', rStay);
  const rStayPrice = rStay >= 0 ? findRow(S, 'Price (NT$)', rStay) : -1;
  const rPlan = findRow(S, '行程');

  // 航班：天上交通下面幾列，左右兩欄一組（出發 / 抵達）
  const flightRows = [];
  if (rAir >= 0) {
    const end = rGround >= 0 ? rGround : rAir + 5;
    for (let r = rAir + 1; r < end && flightRows.length < 4; r++) flightRows.push(r);
  }
  const usedCols = new Set();
  flightRows.forEach((r) => (rows[r] || []).forEach((x, c) => x && usedCols.add(c)));
  const cols = [...usedCols].sort((a, b) => a - b);
  const flights = [];
  for (let i = 0; i < cols.length; i++) {
    const a = cols[i], b = cols[i + 1] === a + 1 ? cols[++i] : a + 1;
    flights.push(makeFlight(a, b));
  }
  if (state.flightDraft !== null && !flights.some((f) => f.a === state.flightDraft)) {
    flights.push(makeFlight(state.flightDraft, state.flightDraft + 1));
  }
  function makeFlight(a, b) {
    const dayCol = [a, b].find((c) => days.some((d) => d.c === c));
    // 誰搭這班：寫在航空公司上面那列（「天上交通」那一列），出發或抵達那欄都可以
    const who = [a, b].filter((c) => c > 0).map((c) => ref(S, rAir, c)); // A 欄是「天上交通」標籤，不是名字
    return { a, b, dayCol, who: who.find((x) => x.v) || who[0], dep: flightRows.map((r) => ref(S, r, a)), arr: flightRows.map((r) => ref(S, r, b)) };
  }

  // 住宿：用合併儲存格判斷每段住宿涵蓋哪幾天
  const stays = [];
  if (rStay >= 0) {
    const lastRow = rStayPrice >= 0 ? rStayPrice : rStay + 5;
    const spans = new Map();
    sheet(S).merges.forEach(([r1, c1, r2, c2]) => {
      if (r1 >= rStay && r1 <= lastRow && c1 > 0 && !spans.has(c1)) spans.set(c1, c2);
    });
    for (let r = rStay; r <= lastRow; r++) {
      (rows[r] || []).forEach((x, c) => {
        if (x && c > 0 && ![...spans].some(([s, e]) => c >= s && c <= e)) spans.set(c, c);
      });
    }
    [...spans].sort((a, b) => a[0] - b[0]).forEach(([s, e]) => {
      const st = {
        s, e,
        travel: ref(S, rStay, s),
        name: ref(S, rStay + 1, s),
        hotel: rHotel >= 0 ? ref(S, rHotel, s) : null,
        addr: rAddr >= 0 ? ref(S, rAddr, s) : null,
        people: rPeople >= 0 ? ref(S, rPeople, s) : null,
        price: rStayPrice >= 0 ? ref(S, rStayPrice, s) : null,
      };
      if (st.name.v || st.hotel?.v || st.addr?.v) stays.push(st);
    });
  }

  // 交通：橫向合併好幾天的格子（例如「租車」合併 12/29～12/31），每一天都讀合併範圍最左邊那格，
  // 編輯也改那一格；span 記下涵蓋的欄，畫面上標出是哪幾天
  const spanRef = (r, c) => {
    const m = sheet(S).merges.find(([r1, c1, r2, c2]) => r >= r1 && r <= r2 && c >= c1 && c <= c2 && c2 > c1);
    const x = ref(S, m ? m[0] : r, m ? m[1] : c);
    if (m) x.span = [m[1], m[3]];
    return x;
  };
  days.forEach((d) => {
    d.region = rRegion >= 0 ? ref(S, rRegion, d.c) : null;
    d.legs = groundLegs.map(({ from, to, price }) => {
      const ground = [];
      for (let r = from; r < to; r++) ground.push(spanRef(r, d.c));
      return { ground, price: price >= 0 ? spanRef(price, d.c) : null };
    });
    // 全部段落合在一起（租車判斷、總覽、列印用）；還沒填的「起點」「終點」不算
    d.ground = d.legs.flatMap((l) => l.ground).filter((g) => !isBlankEnd(g.v));
    d.stay = stays.find((s) => d.c >= s.s && d.c <= s.e) || null;
    d.checkout = stays.find((s) => d.c === s.e + 1) || null;
    d.flights = flights.filter((f) => f.dayCol === d.c);
    d.theme = rPlan >= 0 ? ref(S, rPlan, d.c) : null;
    d.items = [];
    if (rPlan >= 0) for (let r = rPlan + 1; r < rows.length; r++) {
      const x = rows[r]?.[d.c];
      if (x) d.items.push(ref(S, r, d.c));
    }
  });
  return { days, flights, stays, rPlan, flightRows, groundLegs, rHotel, rAddr, rPeople, rStayPrice, stayRows: rStay >= 0 ? [rStay, rStayPrice >= 0 ? rStayPrice : rStay + 5] : null };
}

/* ---------- 解析：吃 / 景點 ---------- */

function parsePlaces() {
  const out = [];
  const groups = {};
  ['吃', '景點'].forEach((S) => {
    const rows = sheet(S).rows;
    const head = (rows[0] || []).map((x) => x?.v || '');
    const col = (name) => head.findIndex((x) => x.trim() === name);
    const C = {
      region: col('地點'), name: col('Google map link'), local: col('名稱 in 當地語言'),
      addr: col('Address'), dist: col('與飯店距離'), time: col('交通時間'),
    };
    if (C.name < 0) C.name = 1;
    const g = (groups[S] = []);
    let cat = null;
    for (let r = 1; r < rows.length; r++) {
      const nameCell = rows[r]?.[C.name];
      const first = rows[r]?.[0];
      if (!nameCell && first && C.region === 0) {
        cat = { name: first.v, r };
        g.push(cat);
        continue;
      }
      if (!nameCell) continue;
      out.push({
        sheet: S, r, cat: cat?.name || '', C,
        name: ref(S, r, C.name),
        region: C.region >= 0 ? ref(S, r, C.region) : null,
        local: C.local >= 0 ? ref(S, r, C.local) : null,
        addr: C.addr >= 0 ? ref(S, r, C.addr) : null,
        dist: C.dist >= 0 ? ref(S, r, C.dist) : null,
        time: C.time >= 0 ? ref(S, r, C.time) : null,
      });
    }
    // 每個分類到下一個分類之前是它的範圍
    g.forEach((x, i) => (x.end = g[i + 1]?.r ?? null));
    g.C = C;
  });
  return { list: out, groups };
}

/* ---------- 解析：記帳 ---------- */

function parseMoney() {
  const S = '記帳';
  const rows = sheet(S).rows;
  const head = rows[0] || [];
  const totalCol = head.findIndex((x) => (x?.v || '').toUpperCase() === 'TOTAL');
  const people = [];
  head.forEach((x, c) => { if (x && c !== totalCol && c > 1 && (totalCol < 0 || c < totalCol)) people.push({ name: x.v, c }); });
  const noteCol = totalCol >= 0 ? totalCol : (people.at(-1)?.c ?? 5) + 2;

  // 「item」那一列是支出的標題列；日期放 A 欄，分攤對象放標題寫著「分攤」的欄（沒有就用備註右邊那欄）
  const headRow = rows.findIndex((row) => (row?.[1]?.v || '').toLowerCase() === 'item');
  const start = Math.max(1, headRow + 1);
  const hr = start - 1;
  const dateCol = 0;
  let splitCol = (rows[hr] || []).findIndex((x) => (x?.v || '').trim() === '分攤');
  // 分攤欄可能放在成員和 TOTAL 中間（例如 G 欄），不能被當成成員
  if (splitCol >= 0) { const k = people.findIndex((p) => p.c === splitCol); if (k >= 0) people.splice(k, 1); }
  const lastP = people.at(-1)?.c ?? 5;
  const defaultSplit = lastP + 1 < noteCol && !head[lastP + 1] ? lastP + 1 : noteCol + 1;
  const needHeaders = [];
  if (!rows[hr]?.[dateCol]) needHeaders.push({ op: 'set', sheet: S, row: hr + 1, col: dateCol + 1, v: '日期', old: '' });
  if (splitCol < 0) {
    splitCol = defaultSplit;
    needHeaders.push({ op: 'set', sheet: S, row: hr + 1, col: splitCol + 1, v: '分攤', old: rows[hr]?.[splitCol]?.v || '' });
  }

  const names = people.map((p) => p.name);
  const sections = [];
  const items = [];
  let sec = null;
  let clearRow = null;
  for (let r = start; r < rows.length; r++) {
    const a = rows[r]?.[0], b = rows[r]?.[1];
    if (b?.v === 'Clear') { clearRow = r; continue; }
    if (a && !b && !parseDate(a.v)) { sec = { name: a.v, r }; sections.push(sec); continue; }
    if (!b) continue;
    const paid = people.map((p) => ref(S, r, p.c));
    const split = ref(S, r, splitCol);
    const date = ref(S, r, dateCol);
    items.push({
      r, sec: sec?.name || '', secR: sec?.r ?? -1,
      item: ref(S, r, 1), paid, note: ref(S, r, noteCol), split, date,
      d: parseDate(date.v),
      total: paid.reduce((s, p) => s + num(p.v), 0),
      parts: parseSplit(split.v, names),
    });
  }
  // 分類範圍到下一個分類為止；最後一個分類如果下面有「Clear」列，就到 Clear 為止
  sections.forEach((s, i) => (s.end = sections[i + 1]?.r ?? (clearRow > s.r ? clearRow : null)));
  const paid = people.map((p, i) => items.reduce((sum, it) => sum + num(it.paid[i].v), 0));
  const owed = people.map(() => 0);
  items.forEach((it) => it.parts.forEach((i) => (owed[i] += it.total / it.parts.length)));
  const total = paid.reduce((a, b) => a + b, 0);
  return { people, names, items, sections, paid, owed, total, noteCol, splitCol, start, needHeaders };
}

/** 「Yong,Sophia」→ 成員的索引；空白或對不到人 = 所有人平分 */
function parseSplit(v, names) {
  // 先用逗號、頓號、斜線分；整段對不到名字才再用空白分（名字本身有空白，像「Mary Ann」，也認得出來）
  const low = names.map((n) => n.toLowerCase());
  const toks = String(v || '').split(/[,，、/]+/).map((s) => s.trim().toLowerCase()).filter(Boolean)
    .flatMap((t) => (low.includes(t) ? [t] : t.split(/\s+/)));
  const idx = [...new Set(toks.map((t) => low.indexOf(t)).filter((i) => i >= 0))];
  return idx.length ? idx.sort((a, b) => a - b) : names.map((_, i) => i);
}
const splitText = (parts, names) => (parts.length === names.length ? '' : parts.map((i) => names[i]).join(','));

function settle(names, balances) {
  const cred = [], debt = [];
  balances.forEach((b, i) => { if (b > 0.5) cred.push([i, b]); else if (b < -0.5) debt.push([i, -b]); });
  const out = [];
  let i = 0, j = 0;
  while (i < debt.length && j < cred.length) {
    const x = Math.min(debt[i][1], cred[j][1]);
    out.push({ from: names[debt[i][0]], to: names[cred[j][0]], amount: x });
    debt[i][1] -= x; cred[j][1] -= x;
    if (debt[i][1] < 0.5) i++;
    if (cred[j][1] < 0.5) j++;
  }
  return out;
}

/* ---------- 讀取資料 ---------- */

async function load(force, quiet, auto) {
  if (!force) {
    try {
      const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (cached?.sheets) { state.data = cached; render(); }
    } catch {}
  }
  let data = null;
  const gen = queue.gen;
  const snapP = fetch('data/snapshot.json?t=' + Date.now(), { cache: 'no-store' })
    .then((r) => r.json()).then((j) => (state.snapshot = j)).catch((e) => { console.warn('快照讀取失敗', e); return null; });
  if (CFG.APPS_SCRIPT_URL) {
    try {
      const res = await fetch(CFG.APPS_SCRIPT_URL, { cache: 'no-store' });
      data = await res.json();
      if (!data?.sheets) data = null;
      else state.syncedAt = Date.now(); // 這支手機最後一次成功跟試算表同步的時間（左上角顯示）
    } catch (e) { console.warn('Apps Script 讀取失敗', e); }
  }
  const snap = await snapP;
  if (data && (queue.gen !== gen || queue.busy || queuePending())) return; // 讀取期間又改了東西：這份資料比畫面舊，不用它（存檔完成後會拿到最新的）
  data = data ? mergeLinks(data, snap) : snap;
  if (data) {
    setData(data, { auto });
    if (force && !quiet) toast('已重新載入');
  } else if (!state.data) {
    document.getElementById('app').replaceChildren(h('p', { class: 'loading' }, '讀不到行程資料，請檢查網路連線。'));
  } else {
    toast('離線中，顯示上次的資料');
  }
}

/* 拿掉連結的時間：比這更早的快照還有舊連結，mergeLinks 不拿來補（只記在這支手機）；之後在試算表重新貼上，新的快照照樣會補 */
const UNLINK_KEY = 'trip-unlinked';
const unlinked = new Map((() => { try { return JSON.parse(localStorage.getItem(UNLINK_KEY)) || []; } catch { return []; } })());
function markUnlinked(sheetName, v, off) {
  const k = sheetName + '|' + v;
  if (!off && !unlinked.has(k)) return;
  unlinked.delete(k);
  if (off) unlinked.set(k, Date.now());
  try { localStorage.setItem(UNLINK_KEY, JSON.stringify([...unlinked].slice(-200))); } catch {}
}

/** Apps Script 讀不到「智慧型方塊」（例如 Google 地圖連結）裡的網址，從快照的同一格補回來 */
function mergeLinks(live, snap) {
  if (!snap?.sheets) return live;
  const byText = new Map();
  for (const sh of Object.values(snap.sheets)) for (const row of sh.rows) for (const x of row || []) if (x?.l && !byText.has(x.v)) byText.set(x.v, x.l);
  for (const [name, sh] of Object.entries(live.sheets)) {
    const srows = snap.sheets[name]?.rows || [];
    sh.rows.forEach((row, r) => (row || []).forEach((x, c) => {
      if (!x || x.l) return;
      const off = unlinked.get(name + '|' + x.v);
      if (off && !(Date.parse(snap.updated) > off)) return;
      const sx = srows[r]?.[c];
      const l = sx?.v === x.v && sx.l ? sx.l : off ? '' : byText.get(x.v);
      if (l) x.l = l;
    }));
  }
  return live;
}

/** 新增、刪除住宿／交通／航班前先拿最新的試算表（還沒存完的先存完），列號才不會錯。
 * 拿不到（沒網路、密碼要重打）回傳 false，畫面上的資料不動。不用 load()：它連不上時會改用比較舊的快照 */
async function freshData() {
  let ok = false;
  try { return (ok = await fetchFresh()); } finally {
    // 接下來就會存檔，標籤繼續轉；沒有要存（連不上、剛被別人改過）就收起來
    setTimeout(() => { if (!queue.busy && !queuePending()) setSaveState(''); }, ok ? 500 : 0);
  }
}
async function fetchFresh() {
  for (let i = 0; i < 2; i++) {
    if (!queue.busy) await flush();
    for (let t = 0; queue.busy && t < 150; t++) await new Promise((r) => setTimeout(r, 200));
    if (queue.busy || queuePending()) return false;
    setSaveState('儲存中…'); // 從按下去就開始轉
    const gen = queue.gen;
    let data = null;
    try {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 25000);
      data = await fetch(CFG.APPS_SCRIPT_URL, { cache: 'no-store', signal: ctl.signal }).then((r) => r.json()).finally(() => clearTimeout(timer));
    } catch (e) { console.warn('Apps Script 讀取失敗', e); }
    if (!data?.sheets) return false;
    if (queue.gen !== gen || queue.busy || queuePending()) continue; // 讀取期間又改了東西：存完再讀一次
    state.syncedAt = Date.now();
    setData(mergeLinks(data, state.snapshot));
    return true;
  }
  return false;
}
const OFFLINE_ADD = '現在連不上試算表，還沒新增。打好的字都在，連上網路後再按一次「新增」';
const offlineToast = () => { render(); toast('現在連不上試算表，還沒有改，請稍後再試', 4500); };

function setData(data, { auto = false } = {}) {
  const changed = !state.data || JSON.stringify(state.data.sheets) !== JSON.stringify(data.sheets);
  state.data = data;
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(data)); } catch {}
  if (!changed) { renderHeader(); loadWeather(); return; } // 內容沒變只更新右上角時間，不重畫（避免畫面跳動）；天氣上次沒抓到的話再抓一次
  safeRender();
  if (auto) toast('🔄 行程已更新');
  loadWeather();
}

function safeRender() {
  const a = document.activeElement;
  if (a && /INPUT|TEXTAREA|SELECT/.test(a.tagName) && document.getElementById('app').contains(a)) {
    state.needsRender = true;
  } else {
    render();
  }
}
document.addEventListener('focusout', () => setTimeout(() => {
  if (state.needsRender && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) {
    state.needsRender = false; render();
  }
}, 50));

/* ---------- 天氣（Open-Meteo，免金鑰） ---------- */

const WMO = {
  0: '☀️', 1: '🌤️', 2: '⛅', 3: '☁️', 45: '🌫️', 48: '🌫️', 51: '🌦️', 53: '🌦️', 55: '🌧️', 56: '🌧️', 57: '🌧️',
  61: '🌧️', 63: '🌧️', 65: '🌧️', 66: '🌧️', 67: '🌧️', 71: '🌨️', 73: '🌨️', 75: '❄️', 77: '🌨️',
  80: '🌦️', 81: '🌧️', 82: '⛈️', 85: '🌨️', 86: '❄️', 95: '⛈️', 96: '⛈️', 99: '⛈️',
};
// 天氣代碼 → 可愛插圖（沒有插圖時退回 emoji）
const WICO = { 0: 'sun', 1: 'partly', 2: 'partly', 3: 'cloudy', 45: 'fog', 48: 'fog', 51: 'drizzle', 53: 'drizzle', 80: 'drizzle',
  55: 'rain', 56: 'rain', 57: 'rain', 61: 'rain', 63: 'rain', 65: 'rain', 66: 'rain', 67: 'rain', 81: 'rain',
  71: 'snow', 73: 'snow', 75: 'snow', 77: 'snow', 85: 'snow', 86: 'snow', 82: 'thunder', 95: 'thunder', 96: 'thunder', 99: 'thunder' };
const wIco = (code) => (window.ICONS?.['w-' + WICO[code]] ? ico('w-' + WICO[code]) : WMO[code] || '🌡️');
function placeOf(region) {
  const parts = String(region || '').split(/->|→/);
  const last = parts[parts.length - 1];
  for (const [k, v] of Object.entries(CFG.PLACES || {})) if (last.includes(k)) return [k, v];
  for (const [k, v] of Object.entries(CFG.PLACES || {})) if (region.includes(k)) return [k, v];
  return null;
}
/** 同時只抓一輪；抓的時候又被叫（例如剛加了地點），這輪抓完馬上再跑一輪（只抓還沒有或過期的） */
function loadWeather() {
  if (loadWeather.busy) { loadWeather.again = true; return loadWeather.busy; }
  return (loadWeather.busy = loadWeather_().finally(() => {
    loadWeather.busy = null;
    if (loadWeather.again) { loadWeather.again = false; loadWeather(); }
  }));
}
async function loadWeather_() {
  const { days } = parsePlan();
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const soon = days.filter((d) => d.date >= today && (d.date - today) / 864e5 < 16);
  const places = new Map();
  soon.forEach((d) => { const p = placeOf(d.region?.v); if (p) places.set(p[0], p[1]); });
  let changed = false;
  for (const [name, [lat, lon]] of places) {
    if (state.weather[name] && Date.now() - state.weather[name].at < 3 * 36e5) continue; // 抓過、3 小時內不重抓；沒抓到（網路不穩）下次再試
    try {
      const u = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,snowfall_sum&timezone=Asia%2FTokyo&forecast_days=16`;
      const j = await (await fetch(u)).json();
      const m = { at: Date.now() };
      j.daily.time.forEach((t, i) => (m[t] = {
        code: j.daily.weather_code[i], max: j.daily.temperature_2m_max[i], min: j.daily.temperature_2m_min[i],
        pop: j.daily.precipitation_probability_max[i], snow: j.daily.snowfall_sum[i],
      }));
      state.weather[name] = m;
      changed = true;
    } catch {}
  }
  if (changed) safeRender();
}
function weatherFor(d) {
  const p = placeOf(d.region?.v);
  if (!p) return null;
  const key = `${d.date.getFullYear()}-${String(d.date.getMonth() + 1).padStart(2, '0')}-${String(d.date.getDate()).padStart(2, '0')}`;
  const w = state.weather[p[0]]?.[key];
  return w ? { ...w, place: p[0] } : null;
}

/* ---------- 編輯：寫回 Google 試算表 ---------- */

/* 存檔佇列：ops 是還沒送的；retry 是上次網路斷掉、不確定有沒有存到的那一批（帶同一個 batch 代號重送，
 * 伺服器看到同一個代號就知道已經存過，不會重複新增）。還沒存到的都記在手機裡，關掉 App 再打開會補送。 */
const queue = { ops: [], timer: null, busy: false, retry: null, inflight: null, gen: 0, hold: false }; // hold：密碼不對，等使用者輸入新的
const PENDING_KEY = 'trip-pending';
const queuePending = () => queue.ops.length > 0 || !!queue.retry;
const newBatchId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
function persistQueue() {
  try {
    const p = { retry: queue.inflight || queue.retry, ops: queue.ops };
    if (p.retry || p.ops.length) localStorage.setItem(PENDING_KEY, JSON.stringify(p));
    else localStorage.removeItem(PENDING_KEY);
  } catch {}
}
/** 上次關掉 App 時還沒存到的修改：載入後補送 */
function restoreQueue() {
  let p = null;
  try { p = JSON.parse(localStorage.getItem(PENDING_KEY) || 'null'); } catch {}
  if (!p || !(p.retry?.ops?.length || p.ops?.length)) return;
  queue.retry = p.retry?.ops?.length ? p.retry : null;
  queue.ops.push(...(p.ops || []));
  queue.reload = true;
  toast('補存上次沒存到的修改…');
  clearTimeout(queue.timer);
  queue.timer = setTimeout(flush, 0);
}

function canEdit() { return !!CFG.APPS_SCRIPT_URL; }

function queueOps(ops, { now = false, reload = false } = {}) {
  queue.ops.push(...ops);
  queue.gen++;
  persistQueue();
  queue.reload = queue.reload || reload;
  // 告訴使用者剛剛按的有反應：刪除、新增、其他修改
  if (!queue.busy || reload) queue.what = !reload ? '' : ops.every((o) => o.op === 'deleteRow' || o.del || (o.op === 'set' && o.v === '')) ? '已刪除' : ops.some((o) => o.op === 'append' || o.op === 'insert') ? '已新增' : '';
  setSaveState('待儲存…');
  clearTimeout(queue.timer);
  queue.timer = setTimeout(flush, now ? 0 : 700);
}

async function flush() {
  if (queue.busy || queue.hold || !queuePending()) return;
  if (!localStorage.getItem(TOKEN_KEY)) return askNewToken('還沒輸入編輯密碼'); // 例如密碼不對、還沒補存就關掉網頁，下次打開
  queue.busy = true;
  // 上次沒確定存到的那批先單獨重送（同一個代號），新的修改下一次再送
  const batch = queue.retry || { id: newBatchId(), ops: queue.ops.splice(0) };
  const ops = batch.ops;
  queue.retry = null;
  queue.inflight = batch;
  persistQueue();
  const reload = queue.reload; queue.reload = false;
  setSaveState('儲存中…');
  try {
    const res = await fetch(CFG.APPS_SCRIPT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // 避免 CORS preflight
      body: JSON.stringify({ token: localStorage.getItem(TOKEN_KEY) || '', ops, batch: batch.id }),
    });
    const j = await res.json();
    if (!j.ok) {
      if (j.auth === false) {
        localStorage.removeItem(TOKEN_KEY);
        setEdit(false);
      }
      const err = new Error(j.error || '儲存失敗');
      err.auth = j.auth === false; // 密碼不對（打錯，或有人換過）：修改留著，輸入對的密碼後補存
      err.rejected = !err.auth; // 伺服器拒絕：重送也沒用
      throw err;
    }
    const conflicts = j.conflicts || [];
    const errs = (j.results || []).filter((x) => !x.ok && !x.conflict);
    if (conflicts.length) toast(`有 ${conflicts.length} 格已被別人改過，已改成試算表上的最新內容`, 4000);
    else if (errs.length) toast(errs[0].error, 4000);
    setSaveState(conflicts.length || errs.length ? '' : '✓ 已儲存');
    delete j.ok; delete j.results; delete j.conflicts; delete j.dup;
    // 存檔的回應沒有 kit（WebApi.gs 版本）：沿用讀取時拿到的，不然存完一次就以為 WebApi.gs 是舊版（外觀卡片會叫人重新部署）
    if (j.kit == null && state.data?.kit != null) j.kit = state.data.kit;
    if (j.pw == null && state.data?.pw != null) j.pw = state.data.pw;
    state.syncedAt = Date.now();
    if (queuePending()) {
      // 送出後又改了東西（畫面上已經有）：先留著畫面上的版本，下一次存檔會拿到全部
      queue.reload = queue.reload || reload || conflicts.length > 0 || errs.length > 0;
      renderHeader();
    } else {
      const changed = !state.data || JSON.stringify(state.data.sheets) !== JSON.stringify(j.sheets);
      state.data = mergeLinks(j, state.snapshot);
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(j)); } catch {}
      renderHeader();
      if (reload || conflicts.length || errs.length || changed) safeRender();
    }
  } catch (e) {
    setSaveState(e.auth || e.rejected ? '' : '⚠ 儲存失敗');
    if (!e.auth) toast('儲存失敗：' + e.message, 5000);
    if (e.auth) {
      queue.retry = batch;
      queue.reload = queue.reload || reload;
      askNewToken(e.message);
    } else if (e.rejected) {
      // 被拒絕的修改不重送，重新載入試算表，把畫面改回真正的內容
      load(true, true).catch(() => {});
    } else {
      // 網路問題：不確定有沒有存到，同一批（同一個代號）稍後重送
      queue.retry = batch;
      queue.reload = queue.reload || reload;
    }
  } finally {
    queue.busy = false;
    queue.inflight = null;
    persistQueue();
    if (queuePending() && !queue.hold) queue.timer = setTimeout(flush, 3000);
  }
}

/** 密碼不對：請使用者重新輸入，剛才的修改留著補存（同一個代號，不會記兩次）；不輸入就問要不要放棄（照 JoTrip 477f2a8） */
async function askNewToken(msg) {
  queue.hold = true;
  for (;;) {
    const t = await askText('請重新輸入編輯密碼', { text: `${msg}。剛才的修改還留著，輸入對的密碼就會自動補存。`, type: 'password', placeholder: '編輯密碼', ok: '補存' });
    if (t && t.trim()) { localStorage.setItem(TOKEN_KEY, t.trim()); break; }
    if (t === null && await askOk('放棄剛才的修改？', { text: '剛才記的帳、改的內容不會存進去。\n手邊沒有密碼的話，可以先關掉網頁，修改會留在這支手機，下次打開再補存。', ok: '放棄', cancel: '回去輸入密碼', danger: true })) {
      queue.retry = null; queue.ops = []; queue.reload = false;
      persistQueue();
      setSaveState('');
      break;
    }
  }
  queue.hold = false;
  if (queuePending()) flush(); else load(true, true).catch(() => {});
}

/** 存檔狀態：畫面上方的小標籤，捲到哪裡、有沒有在編輯模式都看得到 */
function setSaveState(s) {
  const el = document.getElementById('savePill'), saving = /待儲存|儲存中/.test(s);
  if (saving && el.dataset.failed) return; // 沒網路時每 3 秒會再試一次：標籤維持「還沒存到」，不要一直閃
  if (s[0] === '⚠') el.dataset.failed = '1'; else delete el.dataset.failed;
  const show = (text) => el.replaceChildren(...(saving ? [h('span', { class: 'spin', 'aria-hidden': 'true' })] : []), text);
  const pre = queue.what ? queue.what + '，' : '';
  if (s && !(saving && el.dataset.saving && el.textContent.startsWith(pre))) show(saving ? pre + '儲存中…' : s[0] === '✓' ? '✓ 已存好' : '⚠ 還沒存到，會自動再試');
  el.hidden = !s;
  if (saving && el.dataset.saving) return; // 已經在轉了，不用重新計時
  clearTimeout(setSaveState._t);
  if (saving) { el.dataset.saving = '1'; setSaveState._t = setTimeout(() => show('還在儲存，請再等一下…'), 8000); return; }
  delete el.dataset.saving;
  if (s[0] === '✓') {
    if (queuePending()) return setSaveState('儲存中…'); // 送出後又改了東西，下一批接著存
    queue.what = '';
    setSaveState._t = setTimeout(() => (el.hidden = true), 1800);
  }
}

/** 修改一格 */
function saveCell(rf, v, l) {
  v = v.trim();
  const link = l === undefined ? rf.l : l;
  if (v === rf.v && link === rf.l) return;
  const pre = rf.prefix || '';
  const full = v ? pre + v : '';
  const op = { op: 'set', sheet: rf.sheet, row: rf.r + 1, col: rf.c + 1, v: full, old: pre + rf.v };
  if (link && v) op.l = link;
  else if (rf.l && v) op.clearLink = true; // 拿掉連結：要講清楚，不然試算表可能留著原本的（照 JoTrip 5352afc）
  if (v) markUnlinked(rf.sheet, full, !link && (!!rf.l || unlinked.has(rf.sheet + '|' + pre + rf.v)));
  setLocal(rf.sheet, rf.r, rf.c, full, link || undefined);
  rf.v = v; rf.l = link;
  queueOps([op]);
}

/* 行程打勾：在試算表那一格的文字前面加上「✅ 」，所有人都看得到 */
const DONE_RE = /^✅\s*/;
const isDone = (v) => DONE_RE.test(v || '');
const stripDone = (v) => (v || '').replace(DONE_RE, '');

/* 輸入法（注音等）選字中的 Enter、Esc 只給輸入法用，不傳到網頁：不然選字會提早送出、取消選字會關掉整個表單。
 * Safari 選完字的那一下 Enter，isComposing 已經是 false，要看 keyCode 229（照 JoTrip cc18a9e，這裡統一擋，所有對話框、表單都有效） */
window.addEventListener('keydown', (e) => {
  if ((e.isComposing || e.keyCode === 229) && (e.key === 'Enter' || e.key === 'Escape')) e.stopImmediatePropagation();
}, true);

/* ---------- 網頁自己的對話框（取代 prompt / confirm：手機瀏覽器連續跳幾次系統對話框，
   會出現「Suppress dialogs」，按了之後網頁就再也跳不出對話框） ---------- */

/** 表單裡的小提示：貼 Google 地圖連結，地圖位置最準 */
const linkTip = () => h('span', { class: 'link-tip' }, '📍 地圖要準：在 Google 地圖找到地點 →「分享」→ 複製連結貼上（短網址也可以），會精準到門牌；只打店名，小店常常只查到鄉鎮。');

/** 回傳 Promise：有輸入框 → 輸入的文字（取消是 null）；沒有 → true / null */
function uiDialog({ title, text, input = false, value = '', placeholder = '', type = 'text', multiline = false, readonly = false,
  ok = '確定', cancel = '取消', danger = false, body = null, fields = null, check = null } = {}) {
  return new Promise((resolve) => {
    // fields：[{ name, label, value, placeholder, hint, tip, options, mode }] → 回傳 { name: 值 }（前後空白去掉）
    // check(值)：按確定時先檢查（可以是 async）。回傳 { msg, at } 就不關，原因寫在 at 那格下面；沒回傳才關（照 JoTrip）
    const fieldEls = fields ? fields.map((f) => {
      const el = f.options ? h('select', { class: 'in' }, f.options.map((o) => h('option', { value: o.value }, o.label))) : h('input', { class: 'in', type: 'text', inputmode: f.mode || null, placeholder: f.placeholder || '', autocomplete: 'off' });
      el.value = f.value || (f.options ? f.options[0].value : '');
      return { f, el, wrap: h('label', { class: 'ui-field' }, h('span', null, f.label, f.hint ? h('small', null, f.hint) : null), el, f.tip ? linkTip() : null) };
    }) : null;
    const inp = !input ? null : multiline
      ? h('textarea', { class: 'in', rows: 4, placeholder, readonly: readonly || null })
      : h('input', { class: 'in', type, placeholder, readonly: readonly || null, autocomplete: 'off' });
    if (inp) inp.value = value || '';
    let done = false;
    const close = (v) => { if (done) return; done = true; wrap.remove(); document.removeEventListener('keydown', key); resolve(v); };
    const errEl = check ? h('p', { class: 'ui-err', role: 'alert' }) : null;
    const submit = async () => {
      const v = fieldEls ? Object.fromEntries(fieldEls.map((x) => [x.f.name, x.el.value.trim()])) : inp && !readonly ? inp.value : true;
      if (!check) return close(v);
      if (okBtn.disabled) return; // 還在檢查，不重複送
      okBtn.disabled = true; okBtn.textContent = '請稍候…'; errEl.remove();
      let bad;
      try { bad = await check(v); } catch (e) { bad = { msg: e.message }; }
      if (!bad) return close(v);
      okBtn.disabled = false; okBtn.textContent = ok;
      if (done) return; // 檢查到一半就按了取消
      const at = fieldEls?.find((x) => x.f.name === bad.at);
      errEl.textContent = '⚠️ ' + bad.msg;
      if (at) at.wrap.after(errEl); else btns.before(errEl);
      (at?.el || okBtn).focus();
      errEl.scrollIntoView({ block: 'nearest' });
    };
    const key = (e) => {
      if (e.key === 'Escape') close(null);
      // 停在按鈕上就讓它按那顆（不然停在「取消」按 Enter 也會變成確定）
      else if (e.key === 'Enter' && !multiline && e.target.tagName !== 'BUTTON') { e.preventDefault(); submit(); }
    };
    const okBtn = h('button', { type: 'button', class: 'btn primary-btn' + (danger ? ' danger' : ''), onclick: submit }, ok);
    const btns = h('div', { class: 'ui-dialog-btns' }, cancel ? h('button', { type: 'button', class: 'btn', onclick: () => close(null) }, cancel) : null, okBtn);
    const wrap = h('div', { class: 'ui-dialog', role: 'dialog', 'aria-modal': 'true' },
      h('div', { class: 'ui-dialog-box' },
        title ? h('h3', null, title) : null,
        text ? h('p', null, text) : null,
        body,
        inp,
        fieldEls ? h('div', { class: 'ui-fields' }, fieldEls.map((x) => x.wrap)) : null,
        btns));
    wrap.addEventListener('click', (e) => { if (e.target === wrap) close(null); });
    document.body.append(wrap);
    document.addEventListener('keydown', key);
    // 在點擊事件裡直接 focus，手機才會跳出鍵盤
    if (fieldEls) fieldEls[0].el.focus();
    else if (inp) { inp.focus(); if (readonly) inp.select(); } else okBtn.focus();
  });
}
const askText = (title, opts = {}) => uiDialog({ title, input: true, ...opts }).then((v) => (v === null ? null : String(v)));
const askOk = (title, opts = {}) => uiDialog({ title, ...opts }).then((v) => v === true);
const showCopy = (title, value) => uiDialog({ title, input: true, value, multiline: value.length > 60, readonly: true, ok: '關閉', cancel: '' });

/** 有編輯密碼才往下做；沒有就跳出對話框問，存好後再做一次 again（沒給 again 就請使用者再按一次） */
function ensureToken(again) {
  if (!canEdit()) { toast('還沒設定 Apps Script 網址，請依 README 部署後再編輯', 4500); return false; }
  if (localStorage.getItem(TOKEN_KEY)) return true;
  askText('請輸入編輯密碼', { text: '跟揪團的人拿，輸入一次手機就會記住', type: 'password', placeholder: '編輯密碼' }).then((t) => {
    if (!t || !t.trim()) return;
    localStorage.setItem(TOKEN_KEY, t.trim());
    if (again) again(); else toast('已記住密碼，請再按一次剛剛的按鈕');
  });
  return false;
}

function toggleDone(it) {
  if (!ensureToken()) return render();
  const v = isDone(it.v) ? stripDone(it.v) : '✅ ' + it.v;
  queueOps([{ op: 'set', sheet: it.sheet, row: it.r + 1, col: it.c + 1, v, old: it.v, ...(it.l ? { l: it.l } : {}) }], { now: true });
  setLocal(it.sheet, it.r, it.c, v);
  render();
}

// 刪除一項行程，跳出「復原」可以救回來（不用先確認）
function deleteItemUndo(it, label) {
  if (!ensureToken()) return closeSwipe();
  const old = it.v, l = it.l;
  queueOps([{ op: 'set', sheet: it.sheet, row: it.r + 1, col: it.c + 1, v: '', old }], { now: true, reload: true });
  setLocal(it.sheet, it.r, it.c, ''); openSwipe = null; render();
  undoToast(`已刪除「${label.length > 14 ? label.slice(0, 14) + '…' : label}」`, () => {
    queueOps([{ op: 'set', sheet: it.sheet, row: it.r + 1, col: it.c + 1, v: old, old: '', ...(l ? { l } : {}) }], { now: true, reload: true });
    setLocal(it.sheet, it.r, it.c, old, l || undefined); render(); toast('已復原');
  });
}

// 長按卡片跳出的編輯視窗：改文字和地點連結；文字清空就當成刪除（一樣可以復原）
function editItemDialog(rf, it) {
  if (!ensureToken(() => editItemDialog(rf, it))) return;
  const ta = h('textarea', { class: 'in', rows: 3, placeholder: '行程內容' });
  ta.value = rf.v;
  const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight + 2, window.innerHeight * 0.4) + 'px'; };
  ta.addEventListener('input', grow);
  const ln = h('input', { class: 'in', type: 'url', placeholder: 'https://…', autocomplete: 'off' });
  ln.value = rf.l || '';
  let wrap = null;
  const key = (e) => { if (e.key === 'Escape') close(); };
  const close = () => { wrap.remove(); document.removeEventListener('keydown', key); };
  const save = () => {
    const v = ta.value.trim(), l = ln.value.trim();
    close();
    if (!v) return deleteItemUndo(it, rf.v);
    if (v === rf.v && l === (rf.l || '')) return;
    saveCell(rf, v, l); render(); toast('已儲存');
  };
  wrap = h('div', { class: 'ui-dialog', role: 'dialog', 'aria-modal': 'true' },
    h('div', { class: 'ui-dialog-box' },
      h('h3', null, '編輯行程'),
      ta,
      h('label', { class: 'ui-field' }, h('span', null, '地點連結', h('small', null, '選填')), ln, linkTip()),
      h('div', { class: 'ui-dialog-btns' },
        h('button', { type: 'button', class: 'btn', onclick: close }, '取消'),
        h('button', { type: 'button', class: 'btn primary-btn', onclick: save }, '儲存'))));
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  document.body.append(wrap);
  document.addEventListener('keydown', key);
  requestAnimationFrame(grow);
}

function undoToast(msg, onUndo, ms = 6000) {
  const t = document.getElementById('toast');
  t.textContent = '';
  t.append(h('span', null, msg), h('button', { class: 'toast-undo', onclick: () => { clearTimeout(toast._t); t.hidden = true; onUndo(); } }, '復原'));
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), ms);
}

// 卡片左右滑：只處理手指（滑鼠不動作）；上下捲動、螢幕邊緣的返回手勢都讓給瀏覽器
let openSwipe = null;
function closeSwipe() {
  if (!openSwipe) return;
  const { row, fg } = openSwipe; openSwipe = null;
  row.classList.remove('open'); fg.style.transition = 'transform .2s ease'; fg.style.transform = '';
}
// 有卡片露出刪除時，點其他地方只把它收回，不會順便按到點的東西
let eatTapUntil = 0;
document.addEventListener('pointerdown', (e) => { if (openSwipe && !openSwipe.row.contains(e.target)) { closeSwipe(); eatTapUntil = Date.now() + 600; } }, true);
document.addEventListener('click', (e) => { if (Date.now() < eatTapUntil) { eatTapUntil = 0; e.preventDefault(); e.stopPropagation(); } }, true);
window.addEventListener('scroll', closeSwipe, { passive: true });

function swipeRow(row, fg, onDone, onLong, onReorder) {
  const DEL = 92, TRIG = 72, EDGE = 24, HOLD = 500;
  let s = null, holdT = 0, pressT = 0;
  const unpress = () => { clearTimeout(holdT); clearTimeout(pressT); row.classList.remove('pressing'); };
  const move = (x, anim) => { fg.style.transition = anim ? 'transform .2s ease' : 'none'; fg.style.transform = x ? `translateX(${x}px)` : ''; };
  const eat = () => { row._eat = true; clearTimeout(row._eatT); row._eatT = setTimeout(() => (row._eat = false), 450); };
  row.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' || state.edit || e.target.closest('.swipe-del')) return;
    if (e.clientX < EDGE || e.clientX > window.innerWidth - EDGE) return;
    s = { x0: e.clientX, y0: e.clientY, id: e.pointerId, lock: false, base: openSwipe?.row === row ? -DEL : 0, x: 0, long: false };
    // 長按：按住不動 0.5 秒卡片會浮起來；直接放開＝編輯，按著移動＝拖曳排序
    unpress();
    if (onLong && !s.base) {
      const mine = s;
      pressT = setTimeout(() => { if (s === mine && !s.lock) row.classList.add('pressing'); }, 150);
      holdT = setTimeout(() => {
        if (s !== mine || s.lock) return;
        s.long = true; row.classList.remove('pressing'); row.classList.add('lifted'); eat();
        if (navigator.vibrate) navigator.vibrate(12);
      }, HOLD);
    }
  });
  row.addEventListener('contextmenu', (e) => { if (s || row._eat) e.preventDefault(); });
  // 浮起來之後，手指上下移動是在拖卡片，不要讓畫面捲動
  row.addEventListener('touchmove', (e) => { if (s?.long && e.cancelable) e.preventDefault(); }, { passive: false });
  row.addEventListener('pointermove', (e) => {
    if (!s || e.pointerId !== s.id) return;
    if (s.long) { if (onReorder) dragMove(e.clientY); return; }
    const dx = e.clientX - s.x0, dy = e.clientY - s.y0;
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) unpress();
    if (!s.lock) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { s = null; return; }
      if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      s.lock = true; row.classList.add('swiping');
      try { row.setPointerCapture(e.pointerId); } catch {}
      if (openSwipe && openSwipe.row !== row) closeSwipe();
    }
    let x = s.base + dx;
    if (x > TRIG) x = TRIG + (x - TRIG) * 0.35;
    if (x < -DEL) x = -DEL + (x + DEL) * 0.35;
    s.x = x; row.dataset.dir = x > 0 ? 'r' : 'l';
    row.classList.toggle('armed', x > TRIG);
    move(x);
  });

  const sorter = onReorder ? makeSorter(row, () => [...row.parentNode.children], onReorder) : null;
  const dragMove = (y) => {
    if (!sorter.on) { if (s.noSort || Math.abs(y - s.y0) < 6) return; if (!sorter.start(s.y0)) { s.noSort = true; return; } }
    sorter.move(y);
  };

  const end = (e) => {
    if (!s || e.pointerId !== s.id) return;
    unpress();
    if (s.long) {
      // 放開時瀏覽器可能再補一個「點一下」，會點到剛打開的編輯視窗背景把它關掉，先吃掉
      eat(); eatTapUntil = Date.now() + 500;
      if (sorter?.on) sorter.end(e.type === 'pointerup');
      else { row.classList.remove('lifted'); if (e.type === 'pointerup' && !s.noSort) onLong(); }
      s = null; return;
    }
    const st = s; s = null;
    if (!st.lock) { if (st.base && e.type === 'pointerup') { eat(); closeSwipe(); } return; }
    eat(); row.classList.remove('swiping', 'armed');
    if (st.x > TRIG) { move(0, true); if (openSwipe?.row === row) openSwipe = null; onDone(); return; }
    if (st.x < -DEL / 2) { move(-DEL, true); row.classList.add('open'); openSwipe = { row, fg }; return; }
    move(0, true); row.classList.remove('open'); if (openSwipe?.row === row) openSwipe = null;
  };
  row.addEventListener('pointerup', end);
  row.addEventListener('pointercancel', end);
  row.addEventListener('click', (e) => {
    if (row._eat && !e.target.closest('.swipe-del')) { e.preventDefault(); e.stopPropagation(); }
  }, true);
}

/** 把第 from 項移到第 to 項：中間每一格依新順序重寫（文字和連結一起搬） */
function moveItem(items, from, to) {
  if (!ensureToken()) return render();
  const order = items.map((x) => ({ v: x.v, l: x.l }));
  const [m] = order.splice(from, 1); order.splice(to, 0, m);
  const ops = [];
  items.forEach((it, k) => {
    const n = order[k];
    if (n.v === it.v && (n.l || '') === (it.l || '')) return;
    ops.push({ op: 'set', sheet: it.sheet, row: it.r + 1, col: it.c + 1, v: n.v, old: it.v, ...(n.l ? { l: n.l } : { clearLink: true }) });
    setLocal(it.sheet, it.r, it.c, n.v, n.l || '');
  });
  if (ops.length) queueOps(ops, { now: true });
  render();
}

/**
 * 整列搬：把 rs（試算表的列，照畫面順序）裡第 from 列移到第 to 列，每一欄的文字和連結跟著走。
 * 整欄都是計算公式（例如距離）的那欄不動，搬完會照新的內容重算；有的有公式有的沒有就不搬，請到試算表調整。
 */
function moveRows(S, rs, from, to) {
  if (!ensureToken()) return render();
  const width = Math.max(1, ...rs.map((r) => (sheet(S).rows[r] || []).length));
  const snap = rs.map((r) => Array.from({ length: width }, (_, c) => ref(S, r, c)));
  const calc = (x) => x.f && !x.l; // 有連結的公式（=HYPERLINK）當一般資料搬
  const keep = new Set();
  for (let c = 0; c < width; c++) {
    const n = snap.filter((row) => calc(row[c])).length;
    if (n === snap.length) keep.add(c);
    else if (n) { toast('這幾列有公式，請直接在試算表調整順序'); return render(); }
  }
  const order = [...snap];
  const [m] = order.splice(from, 1); order.splice(to, 0, m);
  const ops = [];
  rs.forEach((r, k) => {
    for (let c = 0; c < width; c++) {
      const cur = snap[k][c], n = order[k][c];
      if (keep.has(c) || (cur.v === n.v && cur.l === n.l)) continue;
      ops.push({ op: 'set', sheet: S, row: r + 1, col: c + 1, v: n.v, old: cur.v, ...(n.l ? { l: n.l } : { clearLink: true }) });
      setLocal(S, r, c, n.v, n.l || '');
    }
  });
  if (ops.length) queueOps(ops, { now: true });
  render();
}

/**
 * 拖曳排序（手機）：row 跟著手指上下移，同一組的其他卡片自動讓位，放開時 onReorder(原本第幾個, 新的第幾個)。
 * 拖到畫面上下邊緣會自動捲動，清單頭尾已經在畫面裡就停。
 */
function makeSorter(row, getSibs, onReorder) {
  let d = null;
  const api = {
    get on() { return !!d; },
    start(y0) {
      const sibs = getSibs();
      const idx = sibs.indexOf(row);
      if (idx < 0 || sibs.length < 2) return false;
      const rects = sibs.map((el) => el.getBoundingClientRect());
      // 排成好幾欄（平板橫放、電腦）時上下拖會亂掉，只在排成一欄時能拖
      // （浮起來的卡片放大了一點，用中心點比，高度用放大前的）
      const mid = (r) => r.left + r.width / 2;
      if (rects.some((r) => Math.abs(mid(r) - mid(rects[idx])) > 2)) { toast('畫面太寬了，手機直向才能拖曳排序'); return false; }
      const sy = window.scrollY;
      const box = rects.map((r, j) => (sibs[j] === row && row.offsetHeight
        ? { top: r.top + r.height / 2 - row.offsetHeight / 2 + sy, h: row.offsetHeight }
        : { top: r.top + sy, h: r.height }));
      const gap = Math.max(0, idx > 0 ? box[idx].top - box[idx - 1].top - box[idx - 1].h : box[1].top - box[0].top - box[0].h);
      d = { sibs, box, idx, to: idx, gap, y0, scroll0: sy, lastY: y0, raf: 0 };
      row.classList.add('dragging');
      sibs.forEach((el) => { if (el !== row) el.style.transition = 'transform .18s ease'; });
      const tick = () => {
        if (!d) return;
        const y = d.lastY, top = 70, bottom = window.innerHeight - 110;
        // 清單的頭尾已經在畫面裡就不用再捲
        const head = d.box[0].top - window.scrollY, tail = last(d.box).top + last(d.box).h - window.scrollY;
        let v = y < top ? -Math.ceil((top - y) / 6) : y > bottom ? Math.ceil((y - bottom) / 6) : 0;
        if ((v < 0 && head > top) || (v > 0 && tail < bottom)) v = 0;
        if (v) { window.scrollBy(0, Math.max(-18, Math.min(18, v))); api.move(y, true); }
        d.raf = requestAnimationFrame(tick);
      };
      const last = (a) => a[a.length - 1];
      d.raf = requestAnimationFrame(tick);
      return true;
    },
    move(y, fromTick) {
      if (!d) return;
      if (!fromTick) d.lastY = y;
      const me = d.box[d.idx], last = d.box[d.box.length - 1];
      let off = (y - d.y0) + (window.scrollY - d.scroll0);
      off = Math.max(d.box[0].top - me.top, Math.min(last.top + last.h - (me.top + me.h), off));
      row.style.transform = `translateY(${off}px)`;
      let to = d.idx;
      // 往上拖：卡片上緣過了別張的中線就換位；往下拖：下緣過了中線就換位
      const topEdge = me.top + off, botEdge = me.top + me.h + off;
      d.box.forEach((b, j) => {
        if (j < d.idx && topEdge < b.top + b.h / 2) to = Math.min(to, j);
        if (j > d.idx && botEdge > b.top + b.h / 2) to = Math.max(to, j);
      });
      if (to !== d.to) { d.to = to; if (navigator.vibrate) navigator.vibrate(6); }
      const shift = me.h + d.gap;
      d.sibs.forEach((el, j) => {
        if (el === row) return;
        el.style.transform = j > d.idx && j <= to ? `translateY(${-shift}px)` : j < d.idx && j >= to ? `translateY(${shift}px)` : '';
      });
    },
    end(commit) {
      const x = d; if (!x) return;
      d = null;
      cancelAnimationFrame(x.raf);
      const done = () => { x.sibs.forEach((el) => { el.style.transition = ''; el.style.transform = ''; }); row.classList.remove('dragging', 'lifted'); };
      if (commit && x.to !== x.idx) { done(); onReorder(x.idx, x.to); return; }
      row.style.transition = 'transform .18s ease'; row.style.transform = '';
      x.sibs.forEach((el) => { if (el !== row) el.style.transform = ''; });
      setTimeout(() => { row.style.transition = ''; done(); }, 200);
    },
  };
  return api;
}

/**
 * 手機長按拖曳（沒有左右滑的卡片：行李、備註、美食景點、各頁的大卡片）。
 * handle：只有按在這個元素上才算（大卡片按標題）；ignore：按在這些東西上不算（按鈕、勾選框…）
 */
function holdSort(row, { onReorder, getSibs, handle, ignore }) {
  const HOLD = 500, EDGE = 24;
  let s = null, holdT = 0, pressT = 0;
  const sorter = makeSorter(row, getSibs || (() => [...row.parentNode.children]), onReorder);
  const unpress = () => { clearTimeout(holdT); clearTimeout(pressT); row.classList.remove('pressing'); };
  const eat = () => { row._eat = true; clearTimeout(row._eatT); row._eatT = setTimeout(() => (row._eat = false), 450); };
  row.classList.add('hold-row');
  if (handle) handle.classList.add('hold-handle');
  row.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' || state.edit || s) return;
    if (handle && !handle.contains(e.target)) return;
    if (ignore && e.target.closest(ignore)) return;
    // 裡面還有自己能拖的東西（例如大卡片裡的行李）時交給裡面那個
    const inner = e.target.closest('.hold-row, .swipe-row');
    if (inner && inner !== row) return;
    if (e.clientX < EDGE || e.clientX > window.innerWidth - EDGE) return;
    const mine = (s = { y0: e.clientY, x0: e.clientX, id: e.pointerId, long: false });
    unpress();
    pressT = setTimeout(() => { if (s === mine) row.classList.add('pressing'); }, 150);
    holdT = setTimeout(() => {
      if (s !== mine) return;
      s.long = true; row.classList.remove('pressing'); row.classList.add('lifted'); eat();
      if (navigator.vibrate) navigator.vibrate(12);
    }, HOLD);
  });
  row.addEventListener('contextmenu', (e) => { if (s || row._eat) e.preventDefault(); });
  // 浮起來之後，手指上下移動是在拖卡片，不要讓畫面捲動
  row.addEventListener('touchmove', (e) => { if (s?.long && e.cancelable) e.preventDefault(); }, { passive: false });
  row.addEventListener('pointermove', (e) => {
    if (!s || e.pointerId !== s.id) return;
    if (!s.long) {
      if (Math.abs(e.clientX - s.x0) > 8 || Math.abs(e.clientY - s.y0) > 8) { unpress(); s = null; }
      return;
    }
    if (!sorter.on) {
      if (s.noSort || Math.abs(e.clientY - s.y0) < 6) return;
      if (!sorter.start(s.y0)) { s.noSort = true; return; }
    }
    sorter.move(e.clientY);
  });
  const end = (e) => {
    if (!s || e.pointerId !== s.id) return;
    unpress();
    if (s.long) {
      // 放開時瀏覽器會再補一個「點一下」，不要讓它勾到行李或打開連結
      eat(); eatTapUntil = Date.now() + 500;
      if (sorter.on) sorter.end(e.type === 'pointerup');
      else row.classList.remove('lifted');
    }
    s = null;
  };
  row.addEventListener('pointerup', end);
  row.addEventListener('pointercancel', end);
  row.addEventListener('click', (e) => { if (row._eat) { e.preventDefault(); e.stopPropagation(); } }, true);
}

/* ---------- 各頁大卡片的順序（只記在這支手機上） ---------- */

const CARD_KEY = 'trip-card-order';
function cardOrder(page) {
  try { return JSON.parse(localStorage.getItem(CARD_KEY) || '{}')[page] || []; } catch { return []; }
}
/** 照這支手機記住的順序排；沒排過的卡片留在它原本前一張的後面 */
function sortCards(page, els) {
  const saved = cardOrder(page);
  let prev = -1;
  return els.filter(Boolean).map((el, i) => {
    const r = saved.indexOf(el.dataset.card);
    prev = r >= 0 ? r : prev + 0.001;
    return { el, r: prev, i };
  }).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.el);
}
function saveCardOrder(page, keys) {
  const old = cardOrder(page);
  const out = [...keys];
  // 這次畫面上沒有的卡片（例如那天沒有航班）照舊排在原本前一張的後面
  old.forEach((k, i) => {
    if (out.includes(k)) return;
    let j = i - 1;
    while (j >= 0 && !out.includes(old[j])) j--;
    out.splice(j >= 0 ? out.indexOf(old[j]) + 1 : 0, 0, k);
  });
  let all = {};
  try { all = JSON.parse(localStorage.getItem(CARD_KEY) || '{}'); } catch {}
  all[page] = out;
  try { localStorage.setItem(CARD_KEY, JSON.stringify(all)); } catch {}
}
/** 讓大卡片可以按住標題拖曳換位置（同一個容器裡有 data-card 的卡片互換） */
function sortCard(page, key, el) {
  if (!el) return null;
  el.dataset.card = key;
  const handle = el.querySelector(':scope > h2, :scope > .today-head, :scope > .summary-top');
  if (!handle || state.edit) return el;
  const sibs = () => [...el.parentNode.children].filter((x) => x.dataset.card);
  holdSort(el, {
    handle, ignore: 'button, select, input, textarea, a, label', getSibs: sibs,
    onReorder: (from, to) => {
      const keys = sibs().map((x) => x.dataset.card);
      const [m] = keys.splice(from, 1); keys.splice(to, 0, m);
      saveCardOrder(page, keys);
      render();
    },
  });
  return el;
}
/* ---------- 主題：經典 / 繪本風 / 像素風 / 素描風 / 手繪風 / 梵谷風 ---------- */
// 整趟旅行的預設寫在「設定」分頁（揪團的人選）；每支手機也可以自己另外選（只記在這支手機）
const THEMES = ['經典', '繪本風', '像素風', '素描風', '手繪風', '梵谷風'];
// 各主題的 body class、網址列顏色（經典跟著頁首場景）
const THEME_CLASS = { 繪本風: ['theme-ehon', '#FFFCF6'], 像素風: ['theme-pixel', '#000033'], 素描風: ['theme-sketch', '#f1efe8'], 手繪風: ['theme-hand', '#5fb0e0'], 梵谷風: ['theme-gogh', '#1b2f6b'] };
// 各主題的字型（選到才下載）：繪本風 Huninn 圓體、素描風霞鶩漫黑（麥克筆字）、手繪風 Chiron GoRound TC 圓體、梵谷風標題用 WDXL Lubrifont TC；像素風的俐方體寫在 pixel.css 的 @font-face
const THEME_FONT = { 繪本風: 'Huninn', 素描風: 'LXGW+Marker+Gothic', 手繪風: 'Chiron+GoRound+TC:wght@400;700', 梵谷風: 'WDXL+Lubrifont+TC' };
const THEME_KEY = 'trip-theme';
const tripTheme = () => {
  const r = sheet('設定').rows.find((x, i) => i > 0 && String(x?.[0]?.v || '').trim() === '主題');
  return THEMES.includes(r?.[1]?.v) ? r[1].v : '經典';
};
const myTheme = () => { try { const v = localStorage.getItem(THEME_KEY) || ''; return THEMES.includes(v) ? v : ''; } catch { return ''; } };
/** 後端看得懂「設定」：更新過 WebApi.gs 的 Apps Script */
const canTripTheme = () => (state.data?.kit || 0) >= 3;
let lastPage = '';
function applyTheme() {
  let t = myTheme();
  if (!t) { if (state.data) t = tripTheme(); else try { t = localStorage.getItem(THEME_KEY + '-last') || '經典'; } catch { t = '經典'; } }
  for (const [k, [cls]] of Object.entries(THEME_CLASS)) document.body.classList.toggle(cls, k === t);
  const font = THEME_FONT[t], fid = 'font-' + THEME_CLASS[t]?.[0];
  if (font && !document.getElementById(fid)) document.head.append(h('link', { id: fid, rel: 'stylesheet', href: `https://fonts.googleapis.com/css2?family=${font}&display=swap` }));
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_CLASS[t]?.[1] || document.documentElement.dataset.sceneColor || '#16324f');
  try { if (state.data) localStorage.setItem(THEME_KEY + '-last', t); } catch {}
}
/** 繪本風、像素風：換分頁、換日期時卡片彈一下（render 每次都會重畫，只有真的換頁才彈）；像素風的咪幾也開心一下 */
function themePop(app) {
  const page = state.view + '|' + state.day;
  if (page === lastPage) return;
  const first = !lastPage;
  lastPage = page;
  const b = document.body;
  if (first || !Object.values(THEME_CLASS).some(([cls]) => b.classList.contains(cls))) return;
  app.classList.remove('pop'); void app.offsetWidth; app.classList.add('pop');
  clearTimeout(app._popT); app._popT = setTimeout(() => app.classList.remove('pop'), 900);
  b.classList.add('px-happy');
  clearTimeout(b._happyT); b._happyT = setTimeout(() => b.classList.remove('px-happy'), 1300);
}
function setTripTheme(v) {
  if (v === tripTheme()) return;
  if (!ensureToken(() => setTripTheme(v))) return;
  queueOps([{ op: 'setting', sheet: '設定', key: '主題', v }], { now: true, reload: true });
  const S = (state.data.sheets['設定'] ||= { rows: [[{ v: '項目' }, { v: '設定' }]], merges: [] });
  let r = S.rows.findIndex((x, i) => i > 0 && String(x?.[0]?.v || '').trim() === '主題');
  if (r < 0) { r = S.rows.length; S.rows.push([{ v: '主題' }]); }
  S.rows[r][1] = { v };
  toast(`整趟旅行的預設改成「${v}」`);
  render();
}
function setMyTheme(v) {
  try { if (v) localStorage.setItem(THEME_KEY, v); else localStorage.removeItem(THEME_KEY); } catch {}
  render();
}
/** 「更多」頁（分頁代號 notes）的「外觀」卡片 */
function themeCard() {
  const mine = myTheme(), trip = tripTheme();
  const seg = (items) => h('div', { class: 'seg theme-seg' }, items.map(([v, label, active, fn]) => h('button', { class: active ? 'active' : '', onclick: () => fn(v) }, label)));
  return h('section', { class: 'card theme-card' }, h('h2', null, '🎨 外觀'),
    h('div', { class: 'theme-row' }, h('b', null, '這支手機'),
      seg([['', `跟著旅行（${trip}）`, !mine, setMyTheme], ...THEMES.map((v) => [v, v, mine === v, setMyTheme])])),
    h('div', { class: 'theme-row' }, h('b', null, '整趟旅行的預設'),
      canTripTheme()
        ? seg(THEMES.map((v) => [v, v, trip === v, setTripTheme]))
        : h('small', { class: 'muted' }, '要先把 apps-script/WebApi.gs 貼到 Apps Script 並部署新版本，才能設定整趟旅行的預設')),
    h('small', { class: 'muted' }, '整趟旅行的預設要輸入編輯密碼，大家打開都會是這個樣子；每個人也可以在自己的手機另外選，只記在那支手機上。'));
}

const narrow = matchMedia('(max-width: 899px)');
narrow.addEventListener?.('change', () => { if (state.data) render(); });

function setEdit(on) {
  if (on && !ensureToken()) return;
  state.edit = on;
  document.body.classList.toggle('editing', on);
  document.getElementById('editBar').hidden = !on;
  if (!on) { state.flightDraft = null; flush(); }
  render();
}

/* ---------- 欄位元件 ---------- */

/** 顯示模式：文字（有連結就變成連結）；編輯模式：輸入框 + 連結按鈕 */
function field(rf, opts = {}) {
  if (!rf) return null;
  const { placeholder = '', multiline = false, cls = '', display } = opts;
  if (!state.edit || rf.f || rowSaving(rf.sheet, rf.r)) { // 還沒存好的那一列先不能改
    if (!rf.v) return opts.empty ?? null;
    const text = display ? display(rf.v) : rf.v;
    return rf.l
      ? h('a', { class: 'f ' + cls, href: rf.l, target: '_blank', rel: 'noopener' }, text)
      : h('span', { class: 'f ' + cls }, text);
  }
  const input = multiline
    ? h('textarea', { class: 'in ' + cls, rows: Math.min(4, Math.max(1, rf.v.split('\n').length)), placeholder })
    : h('input', { class: 'in ' + cls, placeholder, inputmode: opts.numeric ? 'decimal' : null });
  input.value = rf.v;
  if (multiline) {
    // 輸入框跟著內容長高，長行程（訂位編號、網址）不會被切掉看不到
    const grow = () => { if (!input.isConnected || !input.offsetWidth) return; input.style.height = 'auto'; input.style.height = input.scrollHeight + 2 + 'px'; };
    input.addEventListener('input', grow);
    requestAnimationFrame(grow);
  }
  input.addEventListener('change', () => {
    if (opts.numeric) {
      const n = numText(input.value);
      if (n === null) { toast(`「${input.value.trim()}」沒有存，${NUM_HINT}`, 4500); input.value = rf.v; return; }
      input.value = n; // NT$ 15000 → 15000：試算表的公式才加得起來
    }
    saveCell(rf, input.value);
  });
  const linkBtn = h('button', {
    class: 'link-btn' + (rf.l ? ' on' : ''), type: 'button', title: rf.l ? '連結：' + rf.l : '加上連結',
    onclick: () => askText('連結網址', { text: '可以貼 Google 地圖連結；留空表示移除連結', value: rf.l || '', type: 'url', placeholder: 'https://…' }).then((l) => {
      if (l === null) return;
      saveCell(rf, input.value, l.trim());
      linkBtn.classList.toggle('on', !!l.trim());
    }),
  }, '🔗');
  return h('span', { class: 'edit-field' }, input, opts.noLink ? null : linkBtn);
}

function mapBtn(text, link) {
  if (!text && !link) return null;
  const href = isMapLink(link) ? link : mapUrl(text);
  return h('a', { class: 'map-btn', href, target: '_blank', rel: 'noopener', title: '在 Google 地圖開啟' }, '📍');
}

function emptyHint(text) { return h('p', { class: 'empty' }, text); }

/* ---------- 匯率（open.er-api.com，免金鑰） ---------- */

const FX_KEY = 'trip-fx';
const fx = { rate: 0, ts: 0, custom: false, cur: 'JPY' };
try { Object.assign(fx, JSON.parse(localStorage.getItem(FX_KEY) || '{}')); } catch {}
const saveFx = () => localStorage.setItem(FX_KEY, JSON.stringify(fx));

async function loadFx(force) {
  if (fx.custom && !force) return;
  if (!force && fx.rate && Date.now() - fx.ts < 6 * 3600e3) return;
  try {
    const j = await (await fetch('https://open.er-api.com/v6/latest/JPY')).json();
    const r = j?.rates?.TWD;
    if (!r) throw new Error('no rate');
    Object.assign(fx, { rate: r, ts: Date.now(), custom: false });
    saveFx();
    if (state.view === 'money') safeRender();
  } catch (e) {
    if (force) toast('抓不到即時匯率，請手動輸入');
  }
}
const fmtRate = (r) => (r ? r.toFixed(4) : '—');

/** 匯率那一行：顯示來源，點「改匯率」可以手動輸入（例如信用卡實際匯率） */
function rateLine() {
  const when = fx.ts ? new Date(fx.ts) : null;
  return h('div', { class: 'rate-line muted' },
    `1 ¥ = ${fmtRate(fx.rate)} NT$`,
    h('small', null, fx.custom ? '（自訂匯率）' : when ? `（即時匯率・${md(when)} ${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}）` : '（讀取中…）'),
    h('button', { class: 'link', onclick: () => {
      askText('1 日圓 = 多少台幣？', { text: '例如信用卡帳單上的匯率；留空改回即時匯率', value: fx.rate ? fmtRate(fx.rate) : '', placeholder: '例如 0.21' }).then((v) => {
      if (v === null) return;
      if (!v.trim()) { fx.custom = false; saveFx(); loadFx(true); return; }
      const r = num(numText(v));
      if (!(r > 0 && r < 10)) return toast('匯率格式不對');
      Object.assign(fx, { rate: r, custom: true }); saveFx(); render(); });
    } }, '改匯率'),
    fx.custom ? h('button', { class: 'link', onclick: () => { fx.custom = false; saveFx(); loadFx(true); } }, '用即時匯率') : null);
}

function converterCard() {
  const jpy = h('input', { class: 'in big', placeholder: '¥ 日圓', inputmode: 'decimal' });
  const out = h('b', { class: 'conv-out' }, 'NT$ 0');
  const upd = () => { out.textContent = numText(jpy.value) === null ? '⚠️ ' + NUM_HINT : 'NT$ ' + fmtMoney(num(jpy.value) * fx.rate); };
  jpy.addEventListener('input', upd);
  return h('section', { class: 'card converter' }, h('h2', null, ico('coin'), '日圓換算'),
    h('div', { class: 'conv-row' }, jpy, h('span', { class: 'muted' }, '≈'), out), rateLine());
}

/* ---------- 今日地圖（Leaflet + OpenStreetMap，座標由 Apps Script 查 Google 地理編碼） ---------- */

const GEO_KEY = 'trip-geo-v1';
let geoCache = {};
try { geoCache = JSON.parse(localStorage.getItem(GEO_KEY) || '{}'); } catch {}

function cityOf(region) {
  const parts = String(region || '').split(/->|→/);
  return parts[parts.length - 1].trim();
}
/** 行程文字 → 查地點用的字串：去掉 ✅ 和開頭的時間，對得到美食景點就用地址 */
function itemQuery(text, city, placesByName) {
  const t = stripDone(text).replace(/^\d{1,2}[:：]\d{2}\s*[-~～]?\s*(\d{1,2}[:：]\d{2})?\s*/, '').trim();
  const p = placesByName.get(stripDone(text)) || placesByName.get(t);
  if (p) return p.addr?.v || p.local?.v || p.name.v;
  return city && !t.includes(city.replace('北海道', '')) ? `${t} ${city}` : t;
}

const geoInflight = new Map();
function geocodeAll(queries) {
  // 同時有好幾次重畫時，同一批地點只查一次
  const key = JSON.stringify([...new Set(queries)].sort());
  if (!geoInflight.has(key)) geoInflight.set(key, geocodeFetch(queries).finally(() => geoInflight.delete(key)));
  return geoInflight.get(key);
}
async function geocodeFetch(queries) {
  // 沒查過的要查；查不到的隔一天再試
  const need = [...new Set(queries)].filter((q) => q && (geoCache[q] === undefined || (geoCache[q] === null && Date.now() - (geoCache['miss:' + q] || 0) > 864e5)));
  if (!need.length || !CFG.APPS_SCRIPT_URL) return;
  // 一次最多 25 個（後端每次只查 25 個）、網址不要太長；地點多就分好幾次
  const batch = [];
  for (let i = 0, len = 0; i < need.length && batch.length < 25; i++) {
    const l = encodeURIComponent(JSON.stringify(need[i])).length + 3;
    if (batch.length && len + l > 6000) break;
    batch.push(need[i]); len += l;
  }
  const res = await fetch(CFG.APPS_SCRIPT_URL + '?geocode=' + encodeURIComponent(JSON.stringify(batch)));
  if (!res.ok) return;
  const j = await res.json();
  if (!j.geo) { state.geoOutdated = true; return; }
  if (batch.length < need.length) setTimeout(() => geocodeFetch(need.slice(batch.length)).then(() => safeRender()).catch(() => {}), 0);
  for (const q of batch) {
    geoCache[q] = j.geo[q] || null;
    if (!j.geo[q]) geoCache['miss:' + q] = Date.now();
  }
  try { localStorage.setItem(GEO_KEY, JSON.stringify(geoCache)); } catch {}
}

let leafletP = null;
function loadLeaflet() {
  if (window.L) return Promise.resolve();
  return (leafletP ||= new Promise((ok, fail) => {
    document.head.append(h('link', { rel: 'stylesheet', href: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css' }));
    const s = h('script', { src: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js' });
    s.onload = ok; s.onerror = () => { leafletP = null; fail(new Error('地圖元件載入失敗')); };
    document.head.append(s);
  }));
}

/** 一天的路線：早上住的地方 → 行程（依試算表順序）→ 今晚住的地方 */
function dayStops(d, P, placesByName) {
  const city = cityOf(d.region?.v);
  const morning = P.stays.find((s) => d.c - 1 >= s.s && d.c - 1 <= s.e) || null;
  const night = d.stay;
  const hotelStop = (s, label) => s && { kind: 'hotel', label, name: s.hotel?.v || s.name.v, q: mapQ(s.name.l, s.hotel?.l) || s.addr?.v || s.name.v, link: s.hotel?.l || s.name.l };
  const items = d.items.map((it, i) => {
    const pl = placesByName.get(stripDone(it.v))?.name.l;
    return { kind: 'item', n: i + 1, name: stripDone(it.v), done: isDone(it.v), q: mapQ(it.l, pl) || itemQuery(it.v, city, placesByName), link: isMapLink(it.l) ? it.l : pl };
  });
  // 當天有航班：前一晚沒住宿 → 從抵達機場出發；當晚沒住宿 → 終點是出發機場（回程）
  const fl = d.flights[0];
  const airportStop = (rf, label) => rf?.v && { kind: 'airport', label, name: rf.v, q: airportQuery(rf.v), link: isMapLink(rf.l) ? rf.l : null };
  const start = morning ? hotelStop(morning, morning === night ? '住宿' : '早上出發') : airportStop(fl?.arr[2], '抵達機場');
  const end = night ? (morning === night ? null : hotelStop(night, '今晚住宿')) : airportStop(fl?.dep[2], '出發機場');
  return { start, items, end };
}

/** 「新千歲 (CTS)」→「CTS Airport」：用機場代碼查最準 */
function airportQuery(text) {
  const m = /\(([A-Z]{3})\)/.exec(text || '');
  return m ? `${m[1]} Airport` : `${text} 空港`;
}

/** 導航用的地點：連結不能放進導航網址，換成查到的座標；查不到就用連結裡的地名，再不行用地點名稱（照 JoTrip） */
function navPt(q, name) {
  if (!isMapLink(q)) return q;
  const g = geoCache[q];
  if (g) return `${g.lat},${g.lng}`;
  try {
    const u = new URL(q);
    const s = u.searchParams.get('query') || u.searchParams.get('q') || u.searchParams.get('destination');
    if (s) return s;
    const m = /\/maps\/(?:place|search)\/([^/@]+)/.exec(u.pathname);
    if (m) return decodeURIComponent(m[1]).replace(/\+/g, ' ');
  } catch {}
  return name || q;
}

function directionsUrl(stops) {
  const todo = stops.items.filter((x) => !x.done);
  const pts = [stops.start, ...todo, stops.end || stops.start].filter(Boolean).map((x) => navPt(x.q, x.name));
  if (pts.length < 2) return pts.length ? mapUrl(pts[0]) : null;
  const u = new URL('https://www.google.com/maps/dir/');
  u.searchParams.set('api', '1');
  u.searchParams.set('origin', pts[0]);
  u.searchParams.set('destination', pts[pts.length - 1]);
  const mid = pts.slice(1, -1).slice(0, 9); // Google 網址最多 9 個中途點
  if (mid.length) u.searchParams.set('waypoints', mid.join('|'));
  return u.toString();
}

/* ---------- 總覽地圖：所有天的路線，一天一個顏色 ---------- */

// 水滴形地圖標記：彩色水滴 + 白邊，裡面放數字或小圖示
const PIN_COLORS = { item: '#4a90d9', done: '#b3bfcb', hotel: '#ff7f8e', airport: '#7a86e0', food: '#ff9f43', spot: '#3cc08a' };
const dropIcon = (color, inner, cls = '') => L.divIcon({
  className: 'pin-plain',
  html: `<span class="drop ${cls}" style="--c:${color}"><b>${inner}</b></span>`,
  iconSize: [32, 38], iconAnchor: [16, 35], popupAnchor: [0, -32],
});
const DAY_COLORS = ['#2f80c9', '#e2574c', '#1f9d6b', '#e8930c', '#8e6cc9', '#d6539a', '#159aa8', '#9c6b3f', '#4f63d8', '#6c7a89'];
const dayColor = (i) => DAY_COLORS[i % DAY_COLORS.length];

function overviewMapCard(P) {
  const placesByName = new Map(parsePlaces().list.map((p) => [p.name.v, p]));
  const days = P.days.map((d, i) => ({ d, i, color: dayColor(i), stops: dayStops(d, P, placesByName) }));
  const routes = days.filter((x) => x.stops.items.length || x.stops.start || x.stops.end);
  if (!routes.length) return null;
  const box = h('div', { class: 'day-map overview-map' }, h('p', { class: 'muted map-msg' }, '地圖載入中…'));
  const missing = h('div', { class: 'map-missing muted' });
  const goDay = (d) => { state.day = d.c; render(); window.scrollTo({ top: 0 }); };
  // 圖例列出每一天；地圖上看不到東西的天（沒有行程、也沒有移動）用灰色標「沒有地點」，畫完地圖再依查到的座標更新（照 JoTrip 0a19b7c）
  const legendBtn = ({ d, i, color }) => h('button', { class: 'legend-item', 'data-i': i, onclick: () => goDay(d) },
    h('span', { class: 'dot', style: `background:${color}` }), `${md(d.date)} D${i + 1}`);
  const legend = h('div', { class: 'legend' }, days.map(legendBtn));
  const markEmpty = (shown) => legend.querySelectorAll('.legend-item').forEach((b) => {
    const empty = !shown.has(+b.dataset.i);
    b.classList.toggle('empty', empty);
    b.querySelector('.legend-none')?.remove();
    if (empty) b.append(h('small', { class: 'legend-none' }, '沒有地點'));
  });
  markEmpty(new Set(routes.map((r) => r.i)));
  state.afterRender.push(() => drawOverviewMap(box, missing, routes).then((shown) => shown && markEmpty(shown)));
  return h('section', { class: 'card' },
    h('h2', null, ico('map'), '全部行程地圖'),
    box, missing, legend);
}

async function drawOverviewMap(box, missing, routes) {
  const all = routes.flatMap((r) => [r.stops.start, ...r.stops.items, r.stops.end].filter(Boolean));
  try {
    await Promise.all([loadLeaflet(), geocodeAll(all.map((x) => x.q))]);
  } catch (e) {
    box.replaceChildren(h('p', { class: 'muted map-msg' }, '地圖載入失敗：' + e.message));
    return;
  }
  if (!box.isConnected) return;
  if (state.geoOutdated) { box.replaceChildren(h('p', { class: 'muted map-msg' }, '要先更新 Apps Script 才能顯示地圖')); return; }
  const miss = [...new Set(all.filter((x) => x.kind === 'item' && !geoCache[x.q]).map((x) => x.name))];
  missing.replaceChildren(...(miss.length ? [h('small', null, '📍 找不到位置：' + miss.join('、'))] : []));
  const pts = all.filter((x) => geoCache[x.q]);
  if (!pts.length) { box.replaceChildren(h('p', { class: 'muted map-msg' }, '行程裡的地點都找不到位置')); return; }
  box.replaceChildren();
  const map = L.map(box, { scrollWheelZoom: false });
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
  const bounds = [];
  const placed = new Set(); // 住宿、機場每個地方只放一次
  const shown = new Set(); // 地圖上看得到的天：有行程的圖釘，或從一個地方移動到另一個地方（線有長度）
  routes.forEach(({ d, i, color, stops }) => {
    const line = [];
    const spots = [stops.start, ...stops.items, stops.end].filter((x) => x && geoCache[x.q]);
    if (spots.some((x) => x.kind === 'item') || new Set(spots.map((x) => geoCache[x.q].lat + ',' + geoCache[x.q].lng)).size > 1) shown.add(i);
    [stops.start, ...stops.items, stops.end].filter(Boolean).forEach((x) => {
      const g = geoCache[x.q];
      if (!g) return;
      const ll = [g.lat, g.lng];
      line.push(ll);
      bounds.push(ll);
      if (x.kind !== 'item') {
        if (placed.has(x.q)) return;
        placed.add(x.q);
      }
      const isItem = x.kind === 'item';
      // 行程點用當天的顏色（已打勾的變灰）；住宿、機場沿用固定樣式
      const icon = isItem
        ? dropIcon(x.done ? PIN_COLORS.done : color, i + 1)
        : dropIcon(PIN_COLORS[x.kind === 'airport' ? 'airport' : 'hotel'], x.kind === 'airport' ? '✈️' : '🏠', 'emoji');
      const m = L.marker(ll, { icon, zIndexOffset: isItem ? 100 : 0 }).addTo(map);
      m.bindPopup(h('div', { class: 'pop' },
        h('b', null, isItem ? `${md(d.date)} D${i + 1}・${x.name}` : `${x.label === '抵達機場' || x.label === '出發機場' ? '' : '住宿：'}${x.name}`),
        h('div', { class: 'pop-links' },
          h('a', { href: x.link || mapUrl(x.q), target: '_blank', rel: 'noopener' }, 'Google 地圖'),
          isItem ? h('a', { href: '#plan', onclick: (e) => { e.preventDefault(); state.day = d.c; render(); window.scrollTo({ top: 0 }); } }, `看 ${md(d.date)} 行程 →`) : null)));
    });
    if (line.length > 1) L.polyline(line, { color, weight: 3, opacity: 0.75, dashArray: '6 6' }).addTo(map);
  });
  if (bounds.length === 1) map.setView(bounds[0], 13);
  else map.fitBounds(bounds, { padding: [30, 30], maxZoom: 14 });
  return shown;
}

function dayMapCard(d, P, placesByName) {
  const stops = dayStops(d, P, placesByName);
  if (!stops.items.length && !stops.start && !stops.end) return null;
  const box = h('div', { class: 'day-map' }, h('p', { class: 'muted map-msg' }, '地圖載入中…'));
  const missing = h('div', { class: 'map-missing muted' });
  const dir = directionsUrl(stops);
  state.afterRender.push(() => drawDayMap(box, missing, stops));
  return h('section', { class: 'card' },
    h('h2', null, ico('map'), '今日地圖'),
    box, missing,
    h('div', { class: 'map-actions' },
      dir ? h('a', { class: 'btn primary-btn', href: dir, target: '_blank', rel: 'noopener' }, '🧭 Google 地圖看整條路線') : null,
      state.edit ? null : h('small', { class: 'muted' }, '順序依試算表；按 ✏️ 可以用 ↑↓ 調整')));
}

async function drawDayMap(box, missing, stops) {
  const all = [stops.start, ...stops.items, stops.end].filter(Boolean);
  try {
    await Promise.all([loadLeaflet(), geocodeAll(all.map((x) => x.q))]);
  } catch (e) {
    box.replaceChildren(h('p', { class: 'muted map-msg' }, '地圖載入失敗：' + e.message));
    return;
  }
  if (!box.isConnected) return; // 畫面已經換掉了
  if (state.geoOutdated) {
    box.replaceChildren(h('p', { class: 'muted map-msg' }, '要先更新 Apps Script 才能顯示地圖（請看 README「更新 Apps Script」）'));
    return;
  }
  const pts = all.map((x) => ({ ...x, g: geoCache[x.q] })).filter((x) => x.g);
  const miss = all.filter((x) => !geoCache[x.q]);
  missing.replaceChildren(...(miss.length ? [h('small', null, '📍 找不到位置：' + miss.map((x) => x.name).join('、') + '（在試算表加上地址或地圖連結會比較準）')] : []));
  if (!pts.length) { box.replaceChildren(h('p', { class: 'muted map-msg' }, '這天的行程都找不到位置')); return; }
  box.replaceChildren();
  const map = L.map(box, { scrollWheelZoom: false, tap: true });
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
  const latlngs = [];
  pts.forEach((x) => {
    const ll = [x.g.lat, x.g.lng];
    latlngs.push(ll);
    const emoji = { hotel: '🏠', airport: '✈️' }[x.kind];
    const icon = dropIcon(PIN_COLORS[x.kind === 'item' ? (x.done ? 'done' : 'item') : x.kind], emoji || x.n, emoji ? 'emoji' : '');
    const pop = h('div', { class: 'pop' }, h('b', null, x.kind === 'item' ? `${x.n}. ${x.name}` : `${x.label}：${x.name}`),
      h('div', null, h('a', { href: x.link || mapUrl(x.q), target: '_blank', rel: 'noopener' }, '在 Google 地圖開啟')));
    L.marker(ll, { icon }).addTo(map).bindPopup(pop);
  });
  if (latlngs.length > 1) L.polyline(latlngs, { color: '#2f80c9', weight: 3, opacity: 0.7, dashArray: '6 6' }).addTo(map);
  if (latlngs.length === 1) map.setView(latlngs[0], 15);
  else map.fitBounds(latlngs, { padding: [30, 30], maxZoom: 16 });
}

/** 編輯模式：和上一個 / 下一個行程對調（兩格內容互換，連結跟著走） */
function swapItems(a, b) {
  queueOps([
    { op: 'set', sheet: a.sheet, row: a.r + 1, col: a.c + 1, v: b.v, old: a.v, ...(b.l ? { l: b.l } : { clearLink: true }) },
    { op: 'set', sheet: b.sheet, row: b.r + 1, col: b.c + 1, v: a.v, old: b.v, ...(a.l ? { l: a.l } : { clearLink: true }) },
  ], { now: true });
  setLocal(a.sheet, a.r, a.c, b.v, b.l || '');
  setLocal(b.sheet, b.r, b.c, a.v, a.l || '');
  render();
}

/* ---------- 日出日落（NOAA 簡化公式，直接用座標計算，不需要網路） ---------- */

function sunTimes(date, lat, lng) {
  const rad = Math.PI / 180;
  const jd0 = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 864e5 + 2440587.5;
  const n = Math.ceil(jd0 - 2451545.0 + 0.0008);
  const Js = n - lng / 360;
  const M = (357.5291 + 0.98560028 * Js) % 360;
  const C = 1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad);
  const lam = (M + C + 180 + 102.9372) % 360;
  const Jt = 2451545.0 + Js + 0.0053 * Math.sin(M * rad) - 0.0069 * Math.sin(2 * lam * rad);
  const sd = Math.sin(lam * rad) * Math.sin(23.4397 * rad);
  const cd = Math.cos(Math.asin(sd));
  const cw = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * sd) / (Math.cos(lat * rad) * cd);
  if (cw < -1 || cw > 1) return null;
  const w = Math.acos(cw) / rad / 360;
  // 日本時間 = UTC+9（沒有夏令時間）
  const fmt = (J) => { const t = new Date((J - 2440587.5) * 864e5 + 9 * 3600e3); return `${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`; };
  const mins = Math.round(w * 2 * 1440);
  return { rise: fmt(Jt - w), set: fmt(Jt + w), day: `${Math.floor(mins / 60)} 小時 ${mins % 60} 分` };
}
function sunFor(d) {
  const p = placeOf(d.region?.v);
  return p ? sunTimes(d.date, p[1][0], p[1][1]) : null;
}
const sunChip = (cls, icon, label, val) => h('span', { class: `sun-chip ${cls}` },
  h('span', { class: 'sun-ic' }, ico(icon)), h('span', { class: 'sun-tx' }, h('small', null, label), h('b', null, val)));
function sunChips(s, extra) {
  return s ? h('div', { class: 'sun-chips' },
    sunChip('rise', 'sunrise', '日出', s.rise), sunChip('set', 'sunset', '日落', s.set), sunChip('len', 'sun', '白天', s.day), extra || null) : null;
}

/* ---------- 我是誰（存在這支手機上） ---------- */

const ME_KEY = 'trip-me';
const getMe = () => localStorage.getItem(ME_KEY) || '';
function meSelect(names) {
  const sel = h('select', { class: 'mini me-select', 'aria-label': '我是誰' },
    h('option', { value: '' }, '我是…'), names.map((n) => h('option', { value: n }, `🙋 ${n}`)));
  sel.value = names.includes(getMe()) ? getMe() : '';
  sel.addEventListener('change', () => {
    localStorage.setItem(ME_KEY, sel.value);
    if (state.expenseDraft) delete state.expenseDraft.payer;
    render();
  });
  return sel;
}

/* ---------- 分享結算 ---------- */

async function shareSettlement(M, bal, plan) {
  const title = (state.data?.title || CFG.TITLE) + ' 記帳結算';
  const lines = [
    title,
    `總花費 NT$${fmtMoney(M.total)}（${M.names.length} 人）`,
    '',
    ...M.people.map((p, i) => `${p.name}：已付 ${fmtMoney(M.paid[i])}／應付 ${fmtMoney(M.owed[i])}／${bal[i] >= 0 ? '+' : ''}${fmtMoney(bal[i])}`),
    '',
    plan.length ? '💸 轉帳' : '✅ 不用轉帳，大家剛好打平',
    ...plan.map((x) => `${x.from} → ${x.to}  NT$${fmtMoney(x.amount)}`),
  ];
  const secs = M.sections.map((s) => [s.name, M.items.filter((it) => it.secR === s.r).reduce((a, it) => a + it.total, 0)]).filter((x) => x[1]);
  if (secs.length) lines.push('', '📊 ' + secs.map(([n, v]) => `${n} ${fmtMoney(v)}`).join('、'));
  lines.push('', location.href.split('#')[0]);
  const text = lines.join('\n');
  try {
    if (navigator.share) { await navigator.share({ title, text }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(text); toast('結算已複製，可以貼到 LINE'); }
  catch { showCopy('長按下面的文字複製', text); }
}

/* ---------- 給司機看（全螢幕大字） ---------- */

/** target: { name, local, addr, q } */
function openDriver(target) {
  state.driver = target;
  document.body.classList.add('sheet-open');
  render();
  if (target.q && geoCache[target.q] === undefined) geocodeAll([target.q]).then(() => state.driver === target && render()).catch(() => {});
}
function closeDriver() { state.driver = null; document.body.classList.remove('sheet-open'); render(); }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.driver) closeDriver(); });

function driverOverlay() {
  const t = state.driver;
  const ja = (geoCache[t.q]?.addr || '').replace(/^日本、\s*/, '');
  const big = t.local || t.name;
  return h('div', { class: 'driver', role: 'dialog', 'aria-modal': 'true', 'aria-label': '給司機看' },
    h('button', { class: 'icon-close driver-close', onclick: closeDriver, 'aria-label': '關閉' }, '✕'),
    h('div', { class: 'driver-body' },
      h('p', { class: 'driver-ask', translate: 'no' }, 'ここまでお願いします'),
      h('h2', { class: 'driver-name', translate: 'no' }, big),
      t.local && t.name !== t.local ? h('p', { class: 'driver-sub', translate: 'no' }, t.name) : null,
      ja ? h('p', { class: 'driver-addr', translate: 'no' }, ja) : null,
      t.addr && t.addr !== ja ? h('p', { class: 'driver-sub', translate: 'no' }, t.addr) : null,
      h('p', { class: 'driver-hint' }, '（請載我到這裡）'),
      h('a', { class: 'btn primary-btn', href: isMapLink(t.q) && !geoCache[t.q] ? t.q : 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(navPt(t.q) || t.addr || big), target: '_blank', rel: 'noopener' }, '🧭 Google 地圖導航')));
}
const driverBtn = (target, label = '🚕') => h('button', { class: 'btn driver-btn', title: '給司機看', onclick: () => openDriver(target) }, label);
// 住宿：民宿名稱司機通常不認得，重點是日文地址
const stayTarget = (s) => s && { name: s.hotel?.v || s.name.v, local: '', addr: s.addr?.v || '', q: mapQ(s.name.l, s.hotel?.l) || s.addr?.v || s.name.v };

/* ---------- 今天卡片（記帳首頁最上面） ---------- */

/** 倒數卡片裡的出發前清單進度，點了到行李頁 */
function prepLine() {
  const p = prepStatus();
  const go = () => { state.view = 'pack'; history.replaceState(null, '', '#pack'); render(); window.scrollTo({ top: 0 }); };
  if (!p) return h('button', { class: 'link prep-line', onclick: go }, '✅ 出發前檢查清單 →');
  const ok = p.done >= p.total;
  return h('button', { class: 'link prep-line' + (ok ? ' ok' : ''), onclick: go }, ok ? `✅ 出發前要辦的都完成了（${p.total} 項）` : `✅ 出發前要辦 ${p.done} / ${p.total} →`);
}

function todayCard() {
  const P = parsePlan();
  if (!P.days.length) return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const idx = P.days.findIndex((d) => sameDay(d.date, today));
  const goDay = (c) => { state.view = 'plan'; state.day = c; history.replaceState(null, '', '#plan'); render(); window.scrollTo({ top: 0 }); };
  if (idx < 0) {
    const first = P.days[0];
    const left = Math.round((first.date - today) / 864e5);
    if (left <= 0) return null; // 旅程結束
    return h('section', { class: 'card today pre' },
      h('div', { class: 'today-head' }, h('b', null, ico('plane'), `倒數 ${left} 天`),
        h('span', { class: 'muted' }, `${md(first.date)}（${WEEK[first.date.getDay()]}）出發`)),
      h('button', { class: 'link', onclick: () => goDay(first.c) }, '看第一天行程 →'),
      prepLine());
  }
  const d = P.days[idx];
  const placesByName = new Map(parsePlaces().list.map((p) => [p.name.v, p]));
  const city = cityOf(d.region?.v);
  const w = weatherFor(d);
  const sun = sunFor(d);
  const todo = d.items.filter((x) => !isDone(x.v));
  const next = todo[0];
  const nextP = next && (placesByName.get(stripDone(next.v)));
  const nextTarget = next && { name: stripDone(next.v), local: nextP?.local?.v || '', addr: nextP?.addr?.v || '', q: mapQ(next.l, nextP?.name.l) || itemQuery(next.v, city, placesByName) };
  const night = d.stay;
  const nightT = stayTarget(night);
  const dir = (q) => (isMapLink(q) && !geoCache[q] ? q : 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(navPt(q)));
  return h('section', { class: 'card today' },
    h('div', { class: 'today-head' },
      h('div', null, h('b', null, ico('cal'), `今天 ${md(d.date)}（${WEEK[d.date.getDay()]}）Day ${idx + 1}`),
        h('div', { class: 'muted' }, [d.theme?.v ? themeIcon(d.theme.v) + ' ' + d.theme.v : '', d.region?.v ? shortRegion(d.region.v) : ''].filter(Boolean).join('・'))),
      w ? h('div', { class: 'today-w' }, h('span', { class: 'w-ico' }, wIco(w.code)), h('b', null, `${Math.round(w.min)}°/${Math.round(w.max)}°`)) : null),
    sunChips(sun, w?.snow ? sunChip('snow', 'snow', '降雪', `${w.snow} cm`) : null),
    next ? h('div', { class: 'today-next' },
      h('small', { class: 'muted' }, ico('pin'), `下一站（還有 ${todo.length} 個）`),
      h('div', { class: 'today-row' }, h('b', null, nextTarget.name),
        h('a', { class: 'btn primary-btn', href: dir(nextTarget.q), target: '_blank', rel: 'noopener' }, '🧭 導航'), driverBtn(nextTarget))) :
      d.items.length ? h('p', { class: 'today-next' }, '🎉 今天的行程都完成了') : null,
    d.items.length ? h('ul', { class: 'today-items' }, d.items.map((it) => h('li', { class: isDone(it.v) ? 'done' : null },
      h('label', null, h('input', { type: 'checkbox', checked: isDone(it.v), onchange: () => toggleDone(it) }), stripDone(it.v))))) : null,
    night ? h('div', { class: 'today-row today-stay' },
      h('div', null, h('small', { class: 'muted' }, '今晚住宿'), h('div', null, h('b', null, ico('house'), night.hotel?.v || night.name.v))),
      h('a', { class: 'btn', href: dir(nightT.q), target: '_blank', rel: 'noopener' }, '🏠 回住宿'), driverBtn(nightT)) : null,
    h('button', { class: 'link', onclick: () => goDay(d.c) }, '看今天完整行程 →'));
}

/* ---------- 頁面：行程 ---------- */

function themeIcon(t) {
  if (!t) return '';
  if (/滑雪|雪/.test(t)) return '⛷️';
  if (/生日|慶生/.test(t)) return '🎂';
  if (/購物|shopping/i.test(t)) return '🛍️';
  if (/溫泉|湯/.test(t)) return '♨️';
  return '✨';
}

function renderPlan() {
  const P = parsePlan();
  const { days } = P;
  if (!days.length) return [emptyHint('行程表第一列沒有日期。')];
  const today = new Date();
  if (state.day === null) {
    const t = days.find((d) => sameDay(d.date, today));
    state.day = t ? t.c : 'all';
  }
  const chips = h('div', { class: 'day-chips', role: 'tablist' },
    h('button', { class: 'chip' + (state.day === 'all' ? ' active' : ''), onclick: () => { state.day = 'all'; render(); } }, h('b', null, '總覽'), h('small', null, `${days.length} 天`)),
    days.map((d, i) => h('button', {
      class: 'chip' + (state.day === d.c ? ' active' : '') + (sameDay(d.date, today) ? ' today' : ''),
      onclick: () => { state.day = d.c; render(); window.scrollTo({ top: 0, behavior: 'smooth' }); },
    }, h('b', null, md(d.date)), h('small', null, `${themeIcon(d.theme?.v)}D${i + 1} ${WEEK[d.date.getDay()]}`),
      d.region?.v ? h('small', { class: 'chip-city' }, chipCity(d.region.v)) : null)));

  keepChips(chips, '.day-chips', state.day);

  const go = (c) => () => { state.day = c; render(); jumpTo(document.querySelector('.day-chips')); };
  const dayBtns = days.map((x) => [`${md(x.date)} ${WEEK[x.date.getDay()]}`, go(x.c), state.day === x.c]);
  // 總覽：現在最需要知道的一句話（出發前倒數、旅行中今天在哪、回來後玩完了），按了跳到航班、住宿…；每一天：主題、天氣，按了可以換日期
  if (state.day === 'all') return [overviewMini(P), chips, renderOverview(P)];
  const d = days.find((x) => x.c === state.day) || days[0];
  const idx = days.indexOf(d), w = weatherFor(d), theme = stripDone(d.theme?.v || '');
  const text = [`📅 ${md(d.date)} ${WEEK[d.date.getDay()]}`, theme ? `${themeIcon(theme)} ${theme}` : d.region?.v ? chipCity(d.region.v) : ''].filter(Boolean).join('・');
  return [miniBar([text, w ? h('span', { class: 'mini-wx' }, wIco(w.code), ` ${Math.round(w.min)}°/${Math.round(w.max)}°`) : null], '換日期', [['總覽', go('all')], ...dayBtns]), chips, renderDay(d, idx, P)];
}

function overviewMini(P) {
  const { days } = P;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const first = days[0].date, lastD = days.at(-1).date;
  const left = Math.round((first - today) / 864e5);
  const td = days.find((d) => sameDay(d.date, today));
  const range = `${md(first)}–${md(lastD)}`;
  let text = `📅 ${range}・${days.length} 天`, wx = null;
  if (left > 0) text = `📅 倒數 ${left} 天・${range}・${days.length} 天`; // 手機放不下時截掉後面，倒數最重要放前面
  else if (today > lastD) text = `✓ ${days.length} 天玩完了・${range}`;
  else if (td) {
    const w = weatherFor(td), theme = stripDone(td.theme?.v || '');
    text = [`📍 今天 Day ${days.indexOf(td) + 1}`, td.region?.v ? chipCity(td.region.v) : theme ? `${themeIcon(theme)} ${theme}` : ''].filter(Boolean).join('・');
    if (w) wx = h('span', { class: 'mini-wx' }, wIco(w.code), ` ${Math.round(w.min)}°/${Math.round(w.max)}°`);
  } else text = `📍 旅途第 ${Math.round((today - first) / 864e5) + 1} 天・${range}`;
  const card = (k) => () => jumpTo(document.querySelector(`.overview [data-card="${k}"]`));
  const has = (k) => () => document.querySelector(`.overview [data-card="${k}"]`);
  // 跳到哪些卡片要等畫好才知道有沒有（沒有航班、住宿就不列）；先全部列，畫完把沒有的藏起來
  state.afterRender.push(() => document.querySelectorAll('.mini-panel [data-to]').forEach((b) => { b.hidden = !has(b.dataset.to)(); }));
  const J = [td && ['📍 今天', () => { state.day = td.c; render(); jumpTo(document.querySelector('.day-chips')); }],
    ...[['✈️ 航班', 'flights'], ['🏠 住宿', 'stays'], ['🚃 交通', 'transport'], ['📅 每日行程', 'days'], ['🗺️ 大地圖', 'map']].map(([l, k]) => [l, card(k), false, k])].filter(Boolean);
  const bar = miniBar([text, wx], '跳到', J);
  bar.querySelectorAll('.mini-panel button').forEach((b, i) => { if (J[i][3]) b.dataset.to = J[i][3]; });
  return bar;
}

/** 重畫後日期列會回到最左邊：換了一天就把選中的那天捲到中間，同一天（例如自動更新）就留在原本的位置 */
function keepChips(row, sel, day) {
  const old = document.querySelector(sel), keep = old && keepChips[sel] === day ? old.scrollLeft : null;
  keepChips[sel] = day;
  state.afterRender.push(() => {
    const a = row.querySelector('.active');
    if (keep !== null) row.scrollLeft = keep;
    else if (a) row.scrollLeft += a.getBoundingClientRect().left + a.offsetWidth / 2 - row.getBoundingClientRect().left - row.clientWidth / 2;
  });
}

/** 「做成分享圖」按鈕（share.js 畫圖）；編輯模式不顯示 */
function shareBtn(kind, d) {
  if (state.edit || !window.openShare) return null;
  return h('div', { class: 'share-row' },
    kind === 'trip' && window.openPrint ? h('button', { class: 'btn print-btn', onclick: () => window.openPrint() }, '🖨️ 列印 / 存 PDF') : null,
    h('button', { class: 'btn share-btn', onclick: () => window.openShare(kind, d) }, kind === 'day' ? '📤 這天做成分享圖' : '📤 整趟做成分享圖'));
}

function renderOverview(P) {
  const { days, flights, stays } = P;
  const cards = [];
  if (flights.length || state.edit) cards.push(sortCard('overview', 'flights', h('section', { class: 'card' },
    h('h2', null, ico('plane'), '航班'),
    flights.map((f) => flightCard(f, days)),
    homeHint(P),
    state.edit ? addFlightButton(days) : null)));
  if (stays.length) cards.push(sortCard('overview', 'stays', h('section', { class: 'card' },
    h('h2', null, ico('house'), '住宿'),
    stays.map((s) => {
      const from = days.find((d) => d.c === s.s), to = days.find((d) => d.c === s.e);
      const nights = s.e - s.s + 1;
      return h('div', { class: 'stay-row' },
        h('div', { class: 'stay-dates' }, from && to ? h('span', null, md(from.date) + '–', h('wbr'), md(addDay(to.date, 1))) : '', h('small', null, `${nights} 晚`)),
        h('div', { class: 'stay-main' }, field(s.name, { cls: 'strong' }), h('div', { class: 'muted', translate: 'no' }, field(s.addr)), s.price?.v ? h('div', { class: 'muted' }, `NT$ ${fmtMoney(num(s.price.v))}`, stayExpenseBtn(s)) : null),
        mapBtn(s.addr?.v || s.name.v, s.hotel?.l));
    }))));
  const tr = transportCard(P);
  if (tr) cards.push(sortCard('overview', 'transport', tr));
  cards.push(sortCard('overview', 'days', h('section', { class: 'card' },
    h('h2', null, ico('cal'), '每日行程'),
    h('ol', { class: 'timeline' }, days.map((d, i) => {
      const w = weatherFor(d);
      return h('li', { onclick: () => { state.day = d.c; render(); window.scrollTo({ top: 0 }); } },
        h('div', { class: 'tl-date' }, h('b', null, md(d.date)), h('small', null, `D${i + 1}・${WEEK[d.date.getDay()]}`)),
        h('div', { class: 'tl-body' },
          h('div', { class: 'tl-title' }, d.theme?.v ? h('span', { class: 'theme' }, themeIcon(d.theme.v) + ' ' + d.theme.v) : null, d.region?.v || h('span', { class: 'muted' }, '未定')),
          d.items.length ? h('div', { class: 'muted tl-items' },
            d.items.every((x) => isDone(x.v)) ? '✅ ' : `${d.items.filter((x) => isDone(x.v)).length}/${d.items.length}・`,
            d.items.map((x) => stripDone(x.v)).join('・')) : null,
          d.stay ? h('div', { class: 'tl-stay' }, '🏠 ' + (d.stay.hotel?.v || d.stay.name.v)) : null),
        w ? h('div', { class: 'tl-weather' }, wIco(w.code), h('small', null, `${Math.round(w.min)}°/${Math.round(w.max)}°`)) : null);
    })))));
  cards.push(sortCard('overview', 'map', overviewMapCard(P))); // 地圖排最後；一個地點都沒有時是 null
  // 列印、整趟做成分享圖放最前面（不跟著卡片拖曳）
  return h('div', { class: 'overview' }, shareBtn('trip'), sortCards('overview', cards));
}

function flightCard(f, days) {
  const day = days.find((d) => d.c === f.dayCol);
  const side = (arr, title) => h('div', { class: 'fl-side' },
    h('small', { class: 'muted' }, title),
    h('div', { class: 'fl-time' }, field(arr[1], { placeholder: '時間 12:15', noLink: true })),
    h('div', { class: 'fl-place' }, field(arr[2], { placeholder: '機場' })),
    h('div', { class: 'muted' }, field(arr[3], { placeholder: '航廈', noLink: true })));
  return h('div', { class: 'flight' },
    h('div', { class: 'fl-head' },
      day ? h('span', { class: 'pill' }, `${md(day.date)} (${WEEK[day.date.getDay()]})`) : null,
      state.edit
        ? h('span', { class: 'fl-no' }, field(f.dep[0], { placeholder: '航空公司', noLink: true }), field(f.arr[0], { placeholder: '航班號碼', noLink: true }))
        : h('b', { class: 'fl-no' }, [f.dep[0]?.v, f.arr[0]?.v].filter(Boolean).join(' ')),
      f.who.v || state.edit ? h('span', { class: 'fl-who' }, '👤 ', field(f.who, { placeholder: '誰搭這班，例如 Yong、George', noLink: true })) : null),
    h('div', { class: 'fl-body' }, side(f.dep, '出發'), h('div', { class: 'fl-arrow' }, '✈'), side(f.arr, '抵達')),
    state.edit ? h('button', { class: 'link danger del-leg', onclick: () => delFlight(f) }, '刪除這班') : null);
}

/** 這班航班寫在哪些格子：出發、抵達各 4 格，加上面「誰搭這班」（A 欄那格是「天上交通」標籤，不動） */
function flightCells(f) {
  return [...f.dep, ...f.arr, ...[f.a, f.b].filter((c) => c > 0).map((c) => ref('行程表', f.who.r, c))].filter((x) => x.v);
}
async function delFlight(f) {
  const same = (x) => JSON.stringify(flightCells(x).map((y) => [y.c, y.v])); // 比內容、不比列號：別人加了列會往下移，但還是同一班
  if (!flightCells(f).length) { state.flightDraft = null; return render(); } // 剛按新增、還沒填
  const no = [f.dep[0]?.v, f.arr[0]?.v].map((v) => (v || '').trim()).filter(Boolean).join(' ');
  if (!(await askOk(`刪除${no ? `「${no}」這班` : '這班'}航班？`, { ok: '刪除', danger: true }))) return;
  if (!ensureToken()) return;
  const before = same(f);
  toast('刪除航班中…');
  if (!(await freshData())) return offlineToast();
  const now = parsePlan().flights.find((x) => x.a === f.a);
  if (!now || same(now) !== before) { render(); return toast('這班航班剛被別人改過，請再試一次'); }
  state.flightDraft = null;
  queueOps(flightCells(now).map((x) => ({ op: 'set', sheet: x.sheet, row: x.r + 1, col: x.c + 1, v: '', old: x.v })), { now: true, reload: true });
}

/* ---------- 誰先回家：大家搭不同天的飛機回台灣 ---------- */
/** 文字裡寫了哪些成員（例如「Yong、George」）；英文名字前後不能還有英文字母，免得短名字對到別的字 */
function namesIn(text, names) {
  return names.map((n, i) => i).filter((i) => names[i] &&
    new RegExp('(^|[^\\p{Script=Latin}])' + names[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^\\p{Script=Latin}])', 'iu').test(text));
}
/** 每個人哪一天飛回台灣。回程＝抵達台灣的航班；名字寫在航空公司上面那列（f.who），沒寫才看航班格子裡有沒有名字。
 * 只剩一班沒寫名字，其他人就算搭那一班。leave[i] 是行程表的欄，不知道是 null；全部知道（ok）才判斷誰還在。
 * 只有一班回程就回 null：大家一起回家，不用分 */
function homeFlights(P) {
  const homes = P.flights.filter((f) => f.dayCol != null && /TPE|TSA|KHH|RMQ|台北|臺北|桃園|高雄|台中|臺中/i.test(f.arr[2]?.v || ''));
  const { names } = parseMoney();
  if (homes.length < 2 || names.length < 2) return null;
  const leave = names.map(() => null);
  const unnamed = homes.filter((f) => {
    const who = namesIn(f.who.v || [...f.dep, ...f.arr].map((x) => x?.v || '').join(' / '), names);
    who.forEach((i) => (leave[i] = f.dayCol));
    return !who.length;
  });
  if (unnamed.length === 1 && homes.length > 1) leave.forEach((v, i) => { if (v == null) leave[i] = unnamed[0].dayCol; });
  return { names, leave, ok: leave.every((v) => v != null) };
}
/** 這天誰回家、誰還在（每天最上面的卡片） */
function homeNote(d, P) {
  const H = homeFlights(P);
  if (!H) return null;
  const list = (f) => H.names.filter((_, i) => f(H.leave[i])).join('、');
  const going = list((c) => c === d.c), still = H.ok ? list((c) => c > d.c) : '';
  const started = H.leave.some((c) => c != null && c <= d.c);
  if (!going && !(started && H.ok)) return null;
  return h('div', { class: 'home-note' },
    going ? h('div', null, '🛫 今天回家：', h('b', null, going)) : null,
    still ? h('div', null, '⛄ 還在北海道：', h('b', null, still)) : !going ? h('div', null, '🏠 大家都回家了') : null);
}
/** 一鍵記帳預設分給誰：from 那天還在的人；大家都在（或不知道誰搭哪班）就不設，照平常大家平分。
 * night：住宿算晚上，當天回家的人不住那一晚 */
function partsFor(from, night) {
  const H = homeFlights(parsePlan());
  if (!H?.ok) return undefined;
  const parts = H.names.map((_, i) => i).filter((i) => (night ? H.leave[i] > from : H.leave[i] >= from));
  return parts.length && parts.length < H.names.length ? parts : undefined;
}
/** 總覽航班卡片的提醒：有兩班以上回程，還看不出誰搭哪一班 */
function homeHint(P) {
  const H = homeFlights(P);
  if (!H || H.ok) return null;
  const miss = H.names.filter((_, i) => H.leave[i] == null).join('、');
  return h('p', { class: 'muted home-hint' }, `✏️ 還不知道${miss}搭哪一班回家：在試算表航空公司上面那一格寫名字就好，例如「${H.names.slice(0, 2).join('、')}」`);
}

function addFlightButton(days) {
  const sel = h('select', null, h('option', { value: '' }, '新增航班：選擇日期…'),
    days.map((d) => h('option', { value: d.c }, `${md(d.date)} (${WEEK[d.date.getDay()]})`)));
  sel.addEventListener('change', () => {
    if (sel.value) startFlight(+sel.value);
  });
  return h('div', { class: 'add-row' }, sel, h('small', { class: 'muted' }, '會寫在行程表「天上交通」那天和下一欄'));
}
/** 一班佔「那天」和下一欄兩格：已經有航班的話放不下，不然會改到別班 */
function startFlight(c) {
  state.flightDraft = null;
  const hit = parsePlan().flights.find((f) => f.a <= c + 1 && f.b >= c);
  if (!hit) state.flightDraft = c;
  render();
  if (hit) uiDialog({ title: '這天放不下新的航班', cancel: '', ok: '知道了', text: `「${[hit.dep[0]?.v, hit.arr[0]?.v].filter(Boolean).join(' ').trim() || '另一班航班'}」已經用到這天或隔天的格子了。\n\n可以先寫在那天的備註或今日計畫。` });
}

/* ---------- 交通：圖示、查路線、租車、交通費記帳 ---------- */
const TRANSPORT_ICONS = [
  [/租車|レンタカー|自駕|開車|rent.?a.?car|car rental/i, '🚗'], [/計程車|タクシー|taxi|uber/i, '🚕'],
  [/巴士|公車|客運|接駁|バス|bus/i, '🚌'], [/新幹線/, '🚄'], [/船|フェリー|ferry/i, '⛴️'],
  [/走路|步行|徒步|walk/i, '🚶'], [/飛機|航班|flight/i, '✈️'],
  [/JR|電車|列車|火車|地鐵|地下鉄|捷運|快速|特急|train|metro|subway/i, '🚆'],
];
/** 依文字猜交通方式的圖示；猜不到時：有「A → B」是 🚆，其他（例如「取車 10:00・預約編號」這種補充）不加圖示 */
const transportIcon = (t) => (TRANSPORT_ICONS.find(([re]) => re.test(t || '')) || [null, routeEnds(t) ? '🚆' : ''])[1];
const isCar = (t) => /租車|レンタカー|自駕|開車|rent.?a.?car|car rental/i.test(t || '');
/** 這段要查開車還是大眾運輸：有寫交通方式就照寫的（租車、計程車＝開車；JR、巴士…＝大眾運輸），沒寫才看這天有沒有租車 */
const driveFor = (t, carDay) => {
  const m = TRANSPORT_ICONS.find(([re]) => re.test(t || ''));
  return m ? m[1] === '🚗' || m[1] === '🚕' : carDay;
};
/** 「JR 快速 新千歲→小樽」「北海道 札幌市 -> 小樽市」→ ['新千歲', '小樽']：箭頭前面最後一個詞、後面第一個詞 */
function routeEnds(t) {
  const p = String(t || '').split(/\s*(?:→|->|➡️?|⇒|➝)\s*/).map((s) => s.trim()).filter(Boolean);
  if (p.length < 2) return null;
  // 終點後面的括號是補充（例如「新宿（換飯店、放行李）」），不算地名
  const from = p[0].split(/\s+/).at(-1), to = p.at(-1).split(/\s+/)[0].replace(/[（(].*$/, '');
  return from && to && from !== to ? [from, to] : null;
}
/** 合併好幾天的交通（例如「租車 札幌 → 洞爺湖」12/29～1/3）：第二天以後不再寫那段路線，只寫「租車」；
 * 拿掉路線後什麼都不剩的話照原文 */
function spanText(g, d) {
  if (!g?.v || !g.span || g.span[0] === d.c || !routeEnds(g.v)) return g?.v || '';
  const t = g.v.replace(/\S+(?:\s*(?:→|->|➡️?|⇒|➝)\s*\S+)+/, '').replace(/\s+/g, ' ').trim();
  return t || g.v;
}
const routeUrl = ([from, to], mode) => 'https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent(from) +
  '&destination=' + encodeURIComponent(to) + '&travelmode=' + mode;
function routeBtn(ends, car) {
  if (!ends || state.edit) return null;
  return h('a', { class: 'btn route-btn', href: routeUrl(ends, car ? 'driving' : 'transit'), target: '_blank', rel: 'noopener' },
    `🧭 ${ends[0]} → ${ends[1]} ${car ? '開車' : '大眾運輸'}路線`);
}
/** 這天在不在租車的期間（試算表把「租車」橫向合併好幾天，或只寫在這一天） */
function carSpan(d) {
  // 同一天可能有「開車 A → 機場」和合併好幾天的「租車」：先看合併的，再看寫了租車的，才看其他開車的
  const cars = d.ground.filter((x) => isCar(x.v));
  const g = cars.find((x) => x.span) || cars.find((x) => /租車|レンタカー|rent/i.test(x.v)) || cars[0];
  return g ? (g.span || [g.c, g.c]) : null;
}
/* 住宿那一列的公式（GOOGLEMAPS_DURATION）算出的「2 hours 5 mins」換成「2 小時 5 分」；租車期間顯示 🚗 */
// 剛加上的公式還在算時是「Loading…」，沒有數字就先不顯示
const travelText = (v) => String(v).replace(/\s*days?\b/g, ' 天').replace(/\s*hours?\b/g, ' 小時').replace(/\s*mins?\b/g, ' 分').replace(/\s+/g, ' ').trim();
/** 交通費一鍵記帳：打開記一筆，帶入日期、項目、台幣金額和「交通」分類 */
const isoDate = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
/** 記帳裡是不是已經記過：同一個分類有一樣的金額（台幣），或項目／備註寫了這個名字 */
function alreadyLogged(sec, amount, words) {
  const amt = Math.round(num(amount));
  const ws = words.map((w) => String(w || '').trim()).filter((w) => w.length >= 2);
  return parseMoney().items.some((it) => (it.sec === sec && amt && Math.round(it.total) === amt) ||
    ws.some((w) => `${it.item.v || ''} ${it.note.v || ''}`.includes(w)));
}
// 只寫了「起點」「終點」、後面還沒填的格子
const isBlankEnd = (v) => /^\s*(起點|終點)\s*[:：]?\s*$/.test(v || '');
// leg：一段交通（parsePlan 的 d.legs）
const groundCell = (leg) => leg.ground.find((g) => g.v && transportIcon(g.v)) || leg.ground.find((g) => g.v && !isBlankEnd(g.v));
const groundItem = (leg) => (groundCell(leg)?.v || '交通').trim();
// 記帳項目可以帶的連結：只收 http(s)（Google 地圖、訂房、車票網站…）（照 JoTrip 92f75b7）
const webLink = (...ls) => ls.find((l) => /^https?:\/\//i.test(l || '')) || '';
const groundLogged = (leg) => alreadyLogged('交通', leg.price.v, [groundCell(leg)?.v]);
function groundExpense(d, leg) {
  const { price } = leg;
  const day = price.span ? parsePlan().days.find((x) => x.c === price.span[0]) || d : d;
  // 交通那一行有超連結（訂票、時刻表）就一起帶到記帳；沒有就用交通費那格的
  openExpenseDraft({ date: isoDate(day.date), item: groundItem(leg), link: webLink(groundCell(leg)?.l, price.l), parts: partsFor(day.c), amt: String(num(price.v)), cur: 'TWD', sec: '交通' });
}
/* 住宿：項目寫「住宿小樽」（入住那天的區域，去掉北海道、市町村），備註放住宿全名和幾晚，之後靠名字或金額認出已經記過 */
function stayPlace(s) {
  const d = parsePlan().days.find((x) => x.c === s.s);
  const r = String(d?.region?.v || '').split(/\s*(?:→|->|➡️?|⇒|➝)\s*/).at(-1).trim();
  return r.replace(/^(北海道|日本)/, '').replace(/[市町村区]$/, '') || '';
}
// 比對住宿全名和一鍵記帳會寫的「住宿＋地名」；不用簡稱，簡稱寫成地名（例如「小樽」）會被別的帳撞到（照 JoTrip db03aca）
const stayLogged = (s) => { const pl = stayPlace(s); return alreadyLogged('住宿', s.price?.v, [s.name.v, pl ? '住宿' + pl : '']); };
function stayExpense(s) {
  const d = parsePlan().days.find((x) => x.c === s.s);
  const place = stayPlace(s);
  // 住宿名稱的連結（訂房、Airbnb）優先，沒有再用簡稱、地址、價格那格的（常是 Google 地圖）
  // 跟手動記的住宿一樣：項目「住宿洞爺湖・3 晚」，備註放住宿全名、連結掛在備註上
  openExpenseDraft({ date: d ? isoDate(d.date) : undefined, item: `住宿${place || ''}・${s.e - s.s + 1} 晚`, note: s.name.v || '',
    link: webLink(s.name.l, s.hotel?.l, s.addr?.l, s.price?.l), linkTo: 'note', parts: partsFor(s.s, true), amt: String(num(s.price.v)), cur: 'TWD', sec: '住宿' });
}
const stayExpenseBtn = (s) => (s.price?.v && num(s.price.v) && !state.edit && !stayLogged(s)
  ? h('button', { class: 'link ground-expense', onclick: () => stayExpense(s) }, '💰 記到帳上') : null);
function openExpenseDraft(draft) {
  state.expenseDraft = draft;
  state.view = 'money'; history.replaceState(null, '', '#money');
  openExpense(true);
  window.scrollTo({ top: 0 });
}
const CAR_TIPS = [
  '台灣駕照正本＋日文譯本（監理站申請），還有護照',
  '冬天北海道：確認是雪胎（スタッドレス），可以的話選四輪傳動；路面結冰慢慢開、車距拉長',
  'ETC 卡可以跟租車公司借，走高速公路不用停下來繳費',
  '還車前加滿油（満タン返し），留著加油收據',
  '導航輸入 MAPCODE 或電話號碼最準',
  '先確認住宿有沒有停車場、要不要另外付費',
];
/** 租車那幾天的提示：今天取車／還車、自駕提醒（期間標在交通那行旁邊） */
function carCard(d, span) {
  const today = d.c === span[0] ? '🔑 今天取車' : d.c === span[1] ? '🔙 今天還車（記得加滿油）' : '🚗 租車中';
  return h('div', { class: 'car-box' },
    h('div', { class: 'car-head' }, h('b', null, today)),
    h('details', { class: 'car-tips' }, h('summary', null, '日本自駕提醒'), h('ul', null, CAR_TIPS.map((t) => h('li', null, t)))));
}
/** 總覽「交通」：整趟的航班和路上交通照日期排，合併好幾天的只列一次 */
function transportCard(P) {
  const { days, flights } = P;
  const rows = [], seen = new Set();
  const dayOf = (c) => days.find((x) => x.c === c);
  for (const d of days) {
    // 航班：最後一天（回程）先去機場再搭飛機，排在路上交通後面；其他天先搭飛機
    const fl = flights.filter((x) => x.dayCol === d.c).map((f) => {
      const no = [f.dep[0]?.v, f.arr[0]?.v].filter(Boolean).join(' ');
      const where = [f.dep[2]?.v, f.arr[2]?.v].filter(Boolean).join(' → ');
      return { d, when: md(d.date), icon: '✈️', text: [no, where, f.dep[1]?.v, f.who.v].filter(Boolean).join('・') };
    });
    const flLast = days.length > 1 && d === days.at(-1);
    if (!flLast) rows.push(...fl);
    let moved = false;
    for (const g of d.ground) {
      // 「??」是還沒決定；看不出交通方式、也沒有「A → B」的是補充說明（例如取車時間、預約編號）：都不列
      if (!g.v || /^[?？\s]+$/.test(g.v) || !transportIcon(g.v)) continue;
      const key = g.r + ':' + g.c;
      if (seen.has(key)) { moved = true; continue; }
      seen.add(key);
      const a = g.span && dayOf(g.span[0]), b = g.span && dayOf(g.span[1]);
      rows.push({ d, when: a && b ? `${md(a.date)}–${md(b.date)}` : md(d.date), icon: transportIcon(g.v), text: g.v });
      moved = true;
    }
    const ends = routeEnds(d.region?.v);
    if (ends && !moved) rows.push({ d, when: md(d.date), icon: '🗺️', text: `${ends[0]} → ${ends[1]}`, muted: true });
    if (flLast) rows.push(...fl);
  }
  if (!rows.length) return null;
  return h('section', { class: 'card' },
    h('h2', null, ico('train'), '交通'),
    h('ul', { class: 'plain transport-list' }, rows.map((x) => h('li', { onclick: () => { state.day = x.d.c; render(); window.scrollTo({ top: 0 }); } },
      h('span', { class: 'tr-when' }, x.when), h('span', { class: 'tr-icon' }, x.icon), h('span', { class: x.muted ? 'muted' : null }, x.text)))));
}

/* ---------- 住宿：新增、設定住幾晚、刪除（照 JoTrip；WebApi.gs 還是舊版的話在試算表合併儲存格） ---------- */

const canEditStays = (P) => canShape() && state.edit && P.stayRows;
const stayOp = (P, col, nights) => ({ op: 'setStay', sheet: '行程表', col: col + 1, nights, r1: P.stayRows[0] + 1, r2: P.stayRows[1] + 1, label: '住宿' });
/** 改之前先拿最新的：別人可能剛加了一段交通或航班，列會往下移；這段住宿變了就請使用者再試一次 */
async function freshStay(s) {
  if (!(await freshData())) { offlineToast(); return null; }
  const P = parsePlan(), now = P.stays.find((x) => x.s === s.s);
  if (now && now.e === s.e && now.name.v === s.name.v && P.stayRows) return [P, now];
  render(); toast('這段住宿剛被別人改過，請再試一次');
  return null;
}

const nextStay = (s0, P) => P.stays.filter((x) => x.s > s0).sort((a, b) => a.s - b.s)[0];
/** 從這天起空著幾晚：到下一段住宿前，或到回程日前一晚（最後一天是回程日） */
const freeNights = (s0, P) => Math.max(1, (nextStay(s0, P)?.s ?? P.days.at(-1)?.c ?? s0) - s0);
/** 選幾晚的選項；下一段住宿已經佔到的，標出它會順延 */
function nightOptions(s0, max, P) {
  const free = freeNights(s0, P);
  return Array.from({ length: max }, (_, i) => {
    const out = P.days.find((d) => d.c === s0 + i + 1)?.date;
    return { value: String(i + 1), label: `${i + 1} 晚${out ? `（${md(out)} 退房）` : ''}${i + 1 > free ? '・下一間延後' : ''}` };
  });
}
/** 延長時跟下一段住宿重疊：下一段改成晚幾天入住（退房日不變），整段搬到後面的欄 */
function shiftStayOps(P, nx, to) {
  const cells = [];
  for (let r = P.stayRows[0]; r <= P.stayRows[1]; r++) { const x = cell('行程表', r, nx.s); if (x?.v && !x.f) cells.push({ r, ...x }); }
  const set = (r, c, v, old, l) => ({ op: 'set', sheet: '行程表', row: r + 1, col: c + 1, v, old, ...(l ? { l } : {}) });
  return [{ ...stayOp(P, nx.s, 1), del: true }, // 拆開，交通時間的公式也清掉（後端會在新的位置重加）
    ...cells.map((x) => set(x.r, nx.s, '', x.v)), ...cells.map((x) => set(x.r, to, x.v, '', x.l)), stayOp(P, to, nx.e - to + 1)];
}

function stayNightsEditor(s, P) {
  if (!canEditStays(P)) return null;
  const n = s.e - s.s + 1, nx = nextStay(s.s, P);
  const max = Math.max(n, nx ? nx.e - s.s : freeNights(s.s, P)); // 下一段至少留一晚
  const sel = h('select', { class: 'mini', 'aria-label': '住幾晚' }, nightOptions(s.s, max, P).map((o) => h('option', { value: o.value }, o.label)));
  sel.value = String(n);
  const back = () => { sel.value = String(n); };
  sel.addEventListener('change', async () => {
    const nights = +sel.value, to = s.s + nights;
    if (!ensureToken()) return back();
    const dateOf = (c) => md(P.days.find((d) => d.c === c).date);
    const shift = nx && to > nx.s;
    if (shift && !(await askOk('下一間住宿要延後嗎？', { ok: '延後', text:
      `「${nx.name.v || nx.hotel?.v}」會從 ${dateOf(nx.s)} 入住、${nx.e - nx.s + 1} 晚，改成 ${dateOf(to)} 入住、${nx.e - to + 1} 晚。\n\n這裡只改行程，訂房和價格要自己確認。` }))) return back();
    toast(`改成住 ${nights} 晚…`);
    const f = await freshStay(s);
    if (!f) return;
    const P2 = f[0], nx2 = nextStay(s.s, P2);
    let ops = [];
    if (nx2 && to > nx2.s) {
      if (!shift || nx2.s !== nx.s || nx2.e !== nx.e || nx2.name.v !== nx.name.v) { render(); return toast('下一間住宿剛被別人改過，請再試一次'); }
      for (let r = P2.stayRows[0] + 1; r <= P2.stayRows[1]; r++) if (cell('行程表', r, nx2.s)?.f) { render(); return toast('下一間住宿有公式，請在試算表改', 4000); }
      ops = shiftStayOps(P2, nx2, to);
    }
    queueOps([...ops, stayOp(P2, s.s, nights)], { now: true, reload: true });
  });
  const del = h('button', { class: 'link danger', onclick: async () => {
    if (!(await askOk(`刪除「${s.name.v || s.hotel?.v || '這段住宿'}」？`, { ok: '刪除', danger: true }))) return;
    if (!ensureToken()) return;
    const f = await freshStay(s);
    if (!f) return;
    const [P2] = f, clears = [];
    for (let r = P2.stayRows[0]; r <= P2.stayRows[1]; r++) {
      const x = cell('行程表', r, s.s);
      if (x?.v && !x.f) clears.push({ op: 'set', sheet: '行程表', row: r + 1, col: s.s + 1, v: '', old: x.v }); // 公式由後端清（del）
    }
    queueOps([{ ...stayOp(P2, s.s, 1), del: true }, ...clears], { now: true, reload: true });
  } }, '刪除這段住宿');
  return h('div', { class: 'stay-nights' }, h('span', null, '住'), sel, del);
}

/** 這晚還沒有住宿：新增一段，從今晚開始住幾晚。沒開編輯模式也看得到（回程日除外） */
function addStayButton(d, P) {
  if (!canShape() || !P.stayRows || (!state.edit && d === P.days.at(-1))) return null;
  const add = async () => {
    if (!ensureToken(add)) return;
    // 人數先填那晚還在的人（有人先回家就不算），可以改
    const people = String(partsFor(d.c, true)?.length || parseMoney().names.length || '');
    const isUrl = (x) => /^https?:\/\//i.test(x);
    const r = await uiDialog({ title: '新增住宿（從今晚開始）', ok: '新增', fields: [
      { name: 'name', label: '住宿名稱', placeholder: '例如：札幌站前飯店' },
      { name: 'book', label: '訂房網址', hint: '選填', placeholder: '貼上 Airbnb、Booking、Agoda…的連結' },
      { name: 'nights', label: '住幾晚', options: nightOptions(d.c, freeNights(d.c, P), P) },
      { name: 'addr', label: '地址或 Google 地圖連結', hint: '選填，地圖和給司機看會比較準', placeholder: '貼上地址或 maps.app.goo.gl/…', tip: true },
      { name: 'hotel', label: '簡稱', hint: '選填，行程和地圖上顯示的短名', placeholder: '例如：札幌飯店' },
      { name: 'people', label: '人數', value: people, hint: '選填', mode: 'numeric' },
      { name: 'price', label: '總價（台幣）', hint: '選填，填了就能一鍵記帳', placeholder: '例如：15000', mode: 'decimal' }],
    check: async (v) => {
      if (!v.name) return { msg: '請填住宿名稱', at: 'name' };
      if (v.book && !isUrl(v.book)) return { msg: '訂房網址要是 https:// 開頭的連結', at: 'book' };
      if (v.book && isUrl(v.addr) && !isMapLink(v.addr)) return { msg: '這格請填地址，或貼 Google 地圖的連結', at: 'addr' };
      if (v.people && plainNum(v.people) == null) return { msg: '人數請填一個數字', at: 'people' };
      if (v.price && plainNum(v.price) == null) return { msg: '總價請填一個數字', at: 'price' };
      // 只貼了地圖連結：順便查出地址填進去，才算得出從上一站過來要多久（查太久就先不填）
      if (isMapLink(v.addr) && linkGeo()) await Promise.race([geocodeAll([v.addr]).catch(() => {}), new Promise((ok) => setTimeout(ok, 12000))]);
      if (!(await freshData())) return { msg: OFFLINE_ADD }; // 先拿最新的：列可能往下移，這晚也可能剛被別人填了
      const P2 = parsePlan(), free = freeNights(d.c, P2);
      if (!P2.days.find((x) => x.c === d.c)?.stay && +v.nights > free) return { msg: `後面剛被別人填了住宿，最多只能住 ${free} 晚`, at: 'nights' };
    } });
    if (!r) return;
    const { name, addr } = r, P2 = parsePlan();
    if (!P2.stayRows || P2.days.find((x) => x.c === d.c)?.stay) { render(); return toast('這晚剛被別人填了住宿'); }
    toast('新增住宿中…');
    // 跟其他住宿一樣：訂房網址掛在名稱上、Google 地圖連結掛在「酒店」（簡稱）那格。地址欄貼了別的網址，就當成訂房網址
    const map = isMapLink(addr) ? addr : '', book = r.book || (!map && isUrl(addr) ? addr : '');
    const found = map ? String(geoCache[map]?.addr || '').replace(/^日本、\s*/, '') : '';
    const put = (row, t, l) => (row >= 0 && t ? [{ op: 'set', sheet: '行程表', row: row + 1, col: d.c + 1, v: t, old: cell('行程表', row, d.c)?.v || '', ...(l ? { l } : {}) }] : []);
    queueOps([stayOp(P2, d.c, +r.nights), ...put(P2.stayRows[0] + 1, name, book),
      ...put(P2.rHotel, r.hotel || (map ? name : ''), map), ...put(P2.rAddr, isUrl(addr) ? found : addr),
      ...put(P2.rPeople, plainNum(r.people)), ...put(P2.rStayPrice, plainNum(r.price))], { now: true, reload: true });
  };
  return h('button', { class: 'btn add-day', onclick: add }, '＋ 新增住宿（從今晚開始）');
}

/* ---------- 路上交通：一天加第二段、第三段（照 JoTrip） ---------- */

const canEditLegs = (P) => canShape() && state.edit && P.groundLegs.length > 0;
const legEmpty = (l) => !l.price?.v && l.ground.every((g) => !g.v || isBlankEnd(g.v)); // 只剩「起點」「終點」也算空的

/** 在這天加一段交通：有現成的空段落（別天加過的）就填進去，沒有才在最後一段下面插入 4 列（3 列內容＋Price） */
function addLegOps(P, d, { name, note, price }) {
  const S = '行程表', col = d.c + 1;
  const lastFilled = d.legs.findLastIndex((l) => !legEmpty(l));
  const free = d.legs.find((l, i) => i > lastFilled && legEmpty(l) && l.price && l.ground.length >= 2 && !l.price.span && l.ground.every((g) => !g.span));
  if (free) {
    return [[free.ground[0], name], [free.ground[1], note], [free.price, price]].filter(([, v]) => v)
      .map(([g, v]) => ({ op: 'set', sheet: S, row: g.r + 1, col: g.c + 1, v, old: g.v }));
  }
  const last = P.groundLegs.at(-1);
  const at = (last.price >= 0 ? last.price : last.to - 1) + 2; // 最後一段的下一列（從 1 開始）
  // 每次都插在同一列前面，所以從最下面那列開始
  const ins = (cols) => ({ op: 'insert', sheet: S, startRow: at, endRow: at, cols });
  const PRICE = { 1: { v: 'Price (NT$)' } };
  return [ins({ ...PRICE, ...(price ? { [col]: { v: price } } : {}) }), ins({ [col]: { v: '' } }), ins({ [col]: { v: note } }), ins({ [col]: { v: name } }),
    ...(last.price < 0 ? [ins(PRICE)] : [])]; // 上一段沒有 Price 那列：補上，不然兩段會連在一起
}

function addLegButton(d, P) {
  if (!canEditLegs(P)) return null;
  const add = async () => {
    if (!ensureToken(add)) return;
    const r = await uiDialog({ title: `新增一段交通（${md(d.date)}）`, ok: '新增', fields: [
      { name: 'name', label: '怎麼去', placeholder: '例如：租車 札幌 → 小樽', hint: '寫「起點 → 終點」就能一鍵查路線' },
      { name: 'note', label: '補充', hint: '選填', placeholder: '例如：取車 10:00' },
      { name: 'price', label: '交通費（台幣）', hint: '選填', placeholder: '例如：3200', mode: 'decimal' }],
    check: async (v) => {
      if (!v.name) return { msg: '請填怎麼去', at: 'name' };
      if (v.price && plainNum(v.price) == null) return { msg: '交通費請填一個數字', at: 'price' };
      if (!(await freshData())) return { msg: OFFLINE_ADD }; // 先拿最新的：別人可能剛好也加了一段
    } });
    if (!r) return;
    toast('新增交通中…');
    const P2 = parsePlan(), d2 = P2.days.find((x) => x.c === d.c);
    if (d2) queueOps(addLegOps(P2, d2, { ...r, price: plainNum(r.price) || '' }), { now: true, reload: true });
  };
  return h('button', { class: 'btn add-day', onclick: add }, '＋ 新增一段交通');
}

/* 租車用幾天：把那格橫向合併（跟試算表版合併「租車」一樣），每天都看得到，最後一天是還車 */
const isRental = (t) => /租車|レンタカー|自駕|rent.?a.?car|car rental/i.test(t || '');
// 合併一列的 n 欄；n = 1 是取消合併（後端跟「住幾晚」是同一個操作）
// old：那格現在的文字，後端對不上就不動（送出時才斷線、之後補送，列可能已經移動）
const mergeOp = (r, c, n, old) => ({ op: 'setStay', sheet: '行程表', col: c + 1, nights: n, r1: r + 1, r2: r + 1, old });

/** 交通費要不要跟著合併：這一段只有租車（別的格子都空著，或只是取車資訊），或原本就跟租車合併同樣幾天 */
function carPriceOps(g, n, P) {
  const d0 = P.days.find((d) => d.c === g.c);
  const li = d0 ? d0.legs.findIndex((l) => l.ground.some((x) => x.r === g.r && x.c === g.c)) : -1;
  const p = li >= 0 && d0.legs[li].price;
  if (!p || (n === 1 && !p.span)) return [];
  const range = P.days.filter((d) => d.c >= g.c && d.c < g.c + n);
  const linked = p.span && g.span && p.span[0] === g.span[0] && p.span[1] === g.span[1];
  const onlyCar = !p.span && range.every((d) => d.legs[li].ground.every((x) => !x.v || (x.r === g.r && x.c === g.c) || (d === d0 && !transportIcon(x.v))));
  const free = range.every((d) => { const x = d.legs[li].price; return x.c === p.c || (!x.v && !x.span); });
  return (linked || onlyCar) && free ? [mergeOp(p.r, p.c, n, p.v)] : [];
}

function carDaysOps(g, n, P) {
  const price = carPriceOps(g, n, P); // 放最前面：後面插入列會讓列號往下移
  const own = g.span ? g.span[1] - g.span[0] + 1 : 1;
  let taken = false;
  for (let c = g.c + own; c < g.c + n; c++) if (cell('行程表', g.r, c)?.v) taken = true;
  if (!taken) return [...price, mergeOp(g.r, g.c, n, g.v)];
  // 後面幾天同一列已經寫了別的交通：在下面插入一列，租車移過去再合併
  return [...price,
    { op: 'insert', sheet: '行程表', startRow: g.r + 2, endRow: g.r + 2, cols: { [g.c + 1]: { v: g.v, ...(g.l ? { l: g.l } : {}) } } },
    ...(g.span ? [mergeOp(g.r, g.c, 1, g.v)] : []),
    { op: 'set', sheet: '行程表', row: g.r + 1, col: g.c + 1, v: '', old: g.v },
    mergeOp(g.r + 1, g.c, n, g.v),
  ];
}

/** 編輯模式，寫了租車（或已經合併好幾天）的那格下面：用幾天 */
function carDaysEditor(g, P) {
  if (!canEditLegs(P) || !(isRental(g.v) || g.span)) return null;
  const dateOf = (c) => P.days.find((d) => d.c === c)?.date;
  const max = P.days.at(-1).c - g.c + 1, n = g.span ? g.span[1] - g.span[0] + 1 : 1;
  if (max < 2 && n < 2) return null; // 最後一天才租：只有一天
  const sel = h('select', { class: 'mini', 'aria-label': '用幾天' }, Array.from({ length: Math.max(max, n) }, (_, i) => {
    const end = dateOf(g.c + i);
    return h('option', { value: i + 1 }, `${i + 1} 天${end ? `（${md(end)} ${isRental(g.v) ? '還車' : '止'}）` : ''}`);
  }));
  sel.value = String(n);
  sel.addEventListener('change', async () => {
    if (!ensureToken()) { sel.value = String(n); return; }
    const days = +sel.value;
    toast(`改成用 ${days} 天…`);
    if (!(await freshData())) return offlineToast();
    const P2 = parsePlan(); // 別人可能剛好加了列：同一天找內容一樣的那格
    const cand = (P2.days.find((x) => x.c === g.c)?.ground || []).filter((x) => x.c === g.c && x.v === g.v);
    const now = cand.find((x) => x.r === g.r) || (cand.length === 1 ? cand[0] : null);
    if (!now) { render(); return toast('這格剛被別人改過，請再選一次'); }
    queueOps(carDaysOps(now, days, P2), { now: true, reload: true });
  });
  return h('span', { class: 'car-days' }, `從 ${dateOf(g.c) ? md(dateOf(g.c)) : '這天'} 用`, sel);
}

/** 清掉這天的這一段（列留著，別天可能有用；空的段落不會顯示，第一段留著給人填） */
function delLegButton(leg, i, d, P) {
  if (!canEditLegs(P) || legEmpty(leg)) return null;
  const own = (l) => [...l.ground, l.price].filter((g) => g?.v || g?.span);
  // 租車橫跨好幾天：別天同一段裡的說明（還車時間、預約編號）也一起刪；別天自己的交通（看得出是巴士、JR…）留著
  const notes = (days, k) => {
    const s = days.find((x) => x.c === d.c)?.legs[k]?.ground.find((g) => g.span && isRental(g.v))?.span;
    if (!s) return [];
    return days.filter((x) => x.c !== d.c && x.c >= s[0] && x.c <= s[1]).flatMap((x) => x.legs[k].ground)
      .filter((g) => g.v && !g.span && (/取車|還車|預約/.test(g.v) || !transportIcon(g.v)));
  };
  // 比內容、不比列號：別人加了列會往下移，但還是同一段
  const sig = (days, k) => JSON.stringify([own(days.find((x) => x.c === d.c).legs[k]), notes(days, k)].map((a) => a.map((g) => [g.c, g.v, g.span])));
  return h('button', { class: 'link danger del-leg', onclick: async () => {
    const before = sig(P.days, i), spans = own(leg).some((g) => g.span && g.v), more = notes(P.days, i).filter((g) => !isBlankEnd(g.v));
    const text = [spans ? '這段橫跨好幾天，會整段刪掉。' : '',
      more.length ? '這些說明也會一起刪：\n' + more.map((g) => `・${md(P.days.find((x) => x.c === g.c).date)} ${g.v}`).join('\n') : ''].filter(Boolean).join('\n');
    if (!(await askOk(`刪除「${groundItem(leg)}」這段交通？`, { ok: '刪除', danger: true, text }))) return;
    if (!ensureToken()) return;
    toast('刪除交通中…');
    if (!(await freshData())) return offlineToast();
    const { days, groundLegs } = parsePlan(), same = groundLegs.map((_, k) => k).filter((k) => days.some((x) => x.c === d.c) && sig(days, k) === before);
    const k = same.includes(i) ? i : same[0]; // 別人在前面加了一段的話，順序會往後
    if (k === undefined) { render(); return toast('這段交通剛被別人改過，請再試一次'); }
    const cells = own(days.find((x) => x.c === d.c).legs[k]);
    // 先取消合併（不然別天填這一列會跑到這天），再清掉文字
    queueOps([...cells.filter((g) => g.span).map((g) => mergeOp(g.r, g.c, 1, g.v)),
      ...[...cells, ...notes(days, k)].filter((g) => g.v).map((g) => ({ op: 'set', sheet: g.sheet, row: g.r + 1, col: g.c + 1, v: '', old: g.v }))], { now: true, reload: true });
  } }, '刪除這段交通');
}

/** 天氣的小字：地點・降水・雪，每一段不從中間斷行（窄螢幕在「・」之間換行）；雪量 1 cm 以上取整數，以下留一位小數（照 JoTrip 7ddce44） */
function wMeta(w) {
  const cm = w.snow >= 1 ? Math.round(w.snow) : Math.round(w.snow * 10) / 10;
  const parts = [w.place, `降水 ${w.pop ?? '-'}%`, w.snow && cm ? `雪 ${cm} cm` : ''].filter(Boolean);
  return parts.flatMap((t, i) => [i ? '・' : null, h('span', { class: 'nw' }, t)]).filter(Boolean);
}
function renderDay(d, idx, P) {
  const w = weatherFor(d);
  const head = h('section', { class: 'card day-head' },
    h('div', { class: 'day-title' },
      h('div', { class: 'big-date' }, h('b', null, md(d.date)), h('span', null, `星期${WEEK[d.date.getDay()]}・Day ${idx + 1}`)),
      w ? h('div', { class: 'weather', title: `${w.place} 天氣預報` }, h('span', { class: 'w-icon' }, wIco(w.code)),
        h('div', null, h('b', null, `${Math.round(w.min)}° / ${Math.round(w.max)}°`), h('small', null, wMeta(w)))) : null),
    homeNote(d, P),
    sunChips(sunFor(d)),
    h('div', { class: 'day-meta' },
      h('div', null, h('small', { class: 'muted' }, '主題'), field(d.theme, { placeholder: '例如：滑雪day', cls: 'theme', empty: h('span', { class: 'muted' }, '—') })),
      h('div', null, h('small', { class: 'muted' }, '區域'), field(d.region, { placeholder: '例如：北海道札幌市', empty: h('span', { class: 'muted' }, '—') }))),
    shareBtn('day', d));

  const flights = d.flights.length || state.edit ? h('section', { class: 'card' }, h('h2', null, ico('plane'), '航班'), d.flights.map((f) => flightCard(f, P.days)),
    state.edit ? h('button', { class: 'btn add-day', onclick: () => startFlight(d.c) }, '＋ 新增航班') : null) : null;

  const s = d.stay;
  const stay = h('section', { class: 'card' },
    h('h2', null, ico('house'), '今晚住宿'),
    d.checkout && d.checkout !== s ? h('p', { class: 'checkout' }, '🧳 今天退房：', field(d.checkout.hotel?.v ? d.checkout.hotel : d.checkout.name)) : null,
    s ? h('div', { class: 'stay' },
      s.s !== d.c && !state.edit ? h('small', { class: 'muted' }, `續住第 ${d.c - s.s + 1} 晚`) : null,
      h('div', { class: 'stay-name' }, field(s.name, { cls: 'strong', placeholder: '住宿名稱（可加 Airbnb 連結）' })),
      h('dl', { class: 'kv' },
        s.hotel ? [h('dt', null, '簡稱'), h('dd', null, field(s.hotel, { placeholder: '例如：2 Chome-9-9 Ironai', empty: '—' }))] : null,
        s.addr ? [h('dt', null, '地址'), h('dd', null, field(s.addr, { placeholder: '地址', empty: '—' }), h('span', { class: 'kv-btns' }, state.edit ? null : driverBtn(stayTarget(s)), mapBtn(s.addr.v, s.hotel?.l)))] : null,
        s.people ? [h('dt', null, '人數'), h('dd', null, field(s.people, { numeric: true, noLink: true, empty: '—' }))] : null,
        s.price ? [h('dt', null, '價格'), h('dd', null, field(s.price, { numeric: true, noLink: true, display: (v) => 'NT$ ' + fmtMoney(num(v)), empty: '—' }), stayExpenseBtn(s))] : null,
        /\d/.test(s.travel?.v) && !isError(s.travel.v) && s.s === d.c ? [h('dt', null, '交通'), h('dd', null, `${carSpan(d) ? '🚗' : '🚆'} 從上一站約 ${travelText(s.travel.v)}`)] : null),
      stayNightsEditor(s, P),
    ) : h('p', { class: 'muted' }, state.edit ? (canShape() ? '這天還沒有住宿資料' : '這天還沒有住宿資料（請在試算表合併儲存格設定住宿天數）') : '這天沒有住宿資料'),
    !s ? addStayButton(d, P) : null);

  const legFilled = (l) => l.ground.some((g) => g.v && !isBlankEnd(g.v)) || l.price?.v;
  const groundFilled = d.legs.some(legFilled);
  // 試算表合併好幾天的交通（例如租車 12/29～12/31）：標出涵蓋哪幾天
  const spanNote = (g) => {
    if (!g?.span || !g.v) return null;
    const all = parsePlan().days, a = all.find((x) => x.c === g.span[0]), b = all.find((x) => x.c === g.span[1]);
    const n = g.span[1] - g.span[0] + 1, k = d.c - g.span[0] + 1;
    return a && b ? h('small', { class: 'muted span-note' }, ` ${md(a.date)}–${md(b.date)}・${k > 1 ? `第 ${k} / ${n} 天` : `${n} 天`}`) : null;
  };
  const car = carSpan(d);
  // 交通格子沒寫箭頭、但這天區域是「A -> B」（換地方住）：用區域查路線；租車那幾天查開車路線
  // 合併好幾天的交通（例如租車 札幌 → 洞爺湖）只有第一天查那段路線，之後幾天看當天的區域怎麼移動
  const legEnds = (g) => (!g.span || g.span[0] === d.c ? routeEnds(g.v) : null);
  const regionEnds = !d.ground.some(legEnds) ? routeEnds(d.region?.v) : null;
  const ground = groundFilled || state.edit || regionEnds ? h('section', { class: 'card' },
    h('h2', null, ico('train'), '交通'),
    // 編輯時：空的第二段、第三段（別天加的）不顯示，用下面的「新增一段交通」
    d.legs.map((l, li) => (legFilled(l) || (state.edit && (li === 0 || !canEditLegs(P)))) ? h('div', { class: 'ground-leg' },
      h('ul', { class: 'plain ground-list' }, l.ground.map((g, i) => {
        if (!state.edit && (!g.v || isBlankEnd(g.v))) return null;
        const daysBox = h('span', { class: 'car-days-box' }, carDaysEditor(g, P));
        // 改了文字（例如剛寫上「租車」）：選單馬上出現或消失
        return h('li', { onchange: (e) => { if (e.target.tagName !== 'SELECT') daysBox.replaceChildren(...[carDaysEditor(g, P)].filter(Boolean)); } },
        g.v && !state.edit ? h('span', { class: 'tr-icon' }, /^[?？\s]+$/.test(g.v) ? '' : transportIcon(g.v)) : null,
        field(g, { display: () => spanText(g, d), placeholder: i === 0 ? '例如：JR 快速 エアポート 新千歲→小樽' : car ? '例如：取車 新千歲機場 10:00・預約編號 ABC123' : '' }), spanNote(g),
        routeBtn(legEnds(g), driveFor(g.v, !!car)), state.edit ? daysBox : null);
      })),
      l.price && (l.price.v || state.edit) ? h('p', { class: 'muted' }, '交通費 NT$ ', field(l.price, { numeric: true, noLink: true }), l.price.span && l.price.v ? '（整段）' : null,
        num(l.price.v) && !state.edit && !groundLogged(l) ? h('button', { class: 'link ground-expense', onclick: () => groundExpense(d, l) }, '💰 記到帳上') : null) : null,
      delLegButton(l, li, d, P)) : null),
    addLegButton(d, P),
    regionEnds ? routeBtn(regionEnds, !!car) : null,
    car ? carCard(d, car) : null) : null;

  const placesByName = new Map(parsePlaces().list.map((p) => [p.name.v, p]));
  const doneCount = d.items.filter((x) => isDone(x.v)).length;
  const items = h('section', { class: 'card' },
    h('h2', null, ico('pin'), '今日計畫', d.items.length ? h('small', { class: 'muted' }, `  ${doneCount} / ${d.items.length} 完成`) : null),
    d.items.length ? h('ul', { class: 'items' }, d.items.map((it, i) => {
      const done = isDone(it.v);
      const text = { ...it, v: stripDone(it.v), prefix: done ? '✅ ' : '' };
      const p = placesByName.get(text.v);
      const cells = [
        h('input', { type: 'checkbox', class: 'item-check', checked: done, title: done ? '標記為未完成' : '標記為完成', 'aria-label': '完成', onchange: () => toggleDone(it) }),
        h('div', { class: 'item-main' }, field(text, { multiline: true, placeholder: '行程內容' }),
          p && !state.edit ? h('small', { class: 'muted' }, [p.local?.v, p.addr?.v].filter(Boolean).join('・')) : null),
        state.edit ? h('span', { class: 'order' },
          h('button', { title: '往上移', disabled: i === 0, onclick: () => swapItems(it, d.items[i - 1]) }, '↑'),
          h('button', { title: '往下移', disabled: i === d.items.length - 1, onclick: () => swapItems(it, d.items[i + 1]) }, '↓')) : null,
        state.edit ? h('button', { class: 'del', title: '刪除', onclick: async () => {
          if (!(await askOk(`刪除「${text.v}」？`, { ok: '刪除', danger: true }))) return;
          queueOps([{ op: 'set', sheet: it.sheet, row: it.r + 1, col: it.c + 1, v: '', old: it.v }], { now: true, reload: true });
          setLocal(it.sheet, it.r, it.c, ''); render();
        } }, '✕') : mapBtn(p?.addr?.v || text.v, p?.name.l || it.l)];
      if (state.edit) return h('li', { class: done ? 'done' : null }, cells);
      // 手機手勢：右滑完成（再右滑取消）、左滑露出刪除；原本的勾選框和編輯模式的按鈕照樣可以用
      const fg = h('div', { class: 'item-row' + (done ? ' done' : '') }, cells);
      const row = h('li', { class: 'swipe-row' },
        h('div', { class: 'swipe-under', 'aria-hidden': 'true' },
          h('span', { class: 'swipe-done' }, done ? '↩ 未完成' : '✅ 完成'),
          h('button', { class: 'swipe-del', tabindex: '-1', onclick: () => deleteItemUndo(it, text.v) }, '🗑️ 刪除')),
        fg);
      swipeRow(row, fg, () => toggleDone(it), () => editItemDialog(text, it), (from, to) => moveItem(d.items, from, to));
      return row;
    })) : h('p', { class: 'muted' }, '還沒有安排，自由行動 🙌'),
    state.edit && P.rPlan >= 0 ? addItemForm('plan:' + d.c, (v, l) => {
      queueOps([{ op: 'append', sheet: '行程表', col: d.c + 1, startRow: P.rPlan + 2, v, l }], { now: true, reload: true });
      appendLocal('行程表', P.rPlan + 1, d.c, v, l);
    }) : null);

  const nav = h('div', { class: 'day-nav' },
    idx > 0 ? h('button', { onclick: () => { state.day = P.days[idx - 1].c; render(); } }, `‹ ${md(P.days[idx - 1].date)}`) : h('span'),
    idx < P.days.length - 1 ? h('button', { onclick: () => { state.day = P.days[idx + 1].c; render(); } }, `${md(P.days[idx + 1].date)} ›`) : h('span'));

  // 中間的大卡片可以按住標題拖曳換順序（記在這支手機上）；手機排成一欄，電腦左右兩欄各自排
  const C = (key, el) => sortCard('day', key, el);
  const map = C('map', dayMapCard(d, P, placesByName));
  const left = [C('items', items), map];
  const right = [C('flights', flights), C('stay', stay), C('nearby', nearbyCard(d, P)), C('ground', ground)];
  if (narrow.matches) return h('div', { class: 'day' }, h('div', { class: 'col' }, head, sortCards('day', [left[0], ...right, map]), nav));
  return h('div', { class: 'day' }, h('div', { class: 'col' }, head, sortCards('day', left), nav), h('div', { class: 'col' }, sortCards('day', right)));
}

/** 日期列的城市：「北海道小樽市」→「小樽市」，換城市那天「→札幌市」 */
function chipCity(region) {
  const parts = region.split(/->|→/).map((x) => x.replace(/北海道\s*/g, '').trim()).filter(Boolean);
  return parts.length > 1 ? '→' + parts[parts.length - 1] : parts[0] || '';
}

/** 單日頁：那天所在區域、還沒排入行程的美食景點 */
function nearbyCard(d, P) {
  if (!d.region?.v) return null;
  const list = parsePlaces().list.filter((p) => !plannedOn(p, d) && inDayRegion(p, d));
  if (!list.length) return null;
  const canAdd = P.rPlan >= 0 && !state.edit;
  return h('section', { class: 'card nearby' },
    h('h2', null, ico('onigiri'), '附近的美食景點', h('small', { class: 'muted' }, `  ${shortRegion(d.region.v)}`)),
    h('ul', { class: 'nearby-list' }, list.map((p) => h('li', null,
      h('span', { class: 'pill ' + (p.sheet === '吃' ? 'food' : 'spot') }, p.cat || (p.sheet === '吃' ? '美食' : p.sheet)),
      h('div', { class: 'nearby-main' }, field(p.name), p.local?.v ? h('small', { class: 'muted' }, p.local.v) : null),
      mapBtn(p.addr?.v || p.local?.v || p.name.v, p.name.l),
      canAdd ? h('button', { class: 'btn add-day', onclick: () => {
        if (!ensureToken()) return;
        queueOps([{ op: 'append', sheet: '行程表', col: d.c + 1, startRow: P.rPlan + 2, v: p.name.v, l: p.name.l || undefined }], { now: true, reload: true });
        appendLocal('行程表', P.rPlan + 1, d.c, p.name.v, p.name.l);
        render(); toast(`已把「${p.name.v}」排進 ${md(d.date)}`);
      } }, '＋ 排入') : null))),
    h('button', { class: 'link', onclick: () => {
      Object.assign(state.placeFilter, { day: d.c, onlyPlanned: false });
      state.view = 'places';
      history.replaceState(null, '', '#places');
      render();
      window.scrollTo({ top: 0 });
    } }, `在美食景點頁看 ${md(d.date)} 的地圖 →`));
}

/* 新增表單打到一半的內容：資料、匯率、地點載入完會重畫整頁，表單是新的，要把還沒送出的字放回去。
   key 說明是哪個表單（例如哪一天、哪個行李分類），送出或關掉時 drafts.delete(key) */
const drafts = new Map();
function keepDraft(key, els) {
  const d = drafts.get(key);
  if (d) els.forEach((el, i) => { el.value = d[i]; });
  els.forEach((el) => el.addEventListener('input', () => drafts.set(key, els.map((x) => x.value))));
}

function addItemForm(key, onAdd, placeholder = '新增行程，例如：14:00 小樽運河') {
  const input = h('input', { class: 'in', placeholder });
  keepDraft(key, [input]);
  input.dataset.add = key;
  const submit = (again) => {
    const v = input.value.trim();
    if (!v) return;
    const m = v.match(/https?:\/\/\S+/);
    const l = m ? m[0] : '';
    const kept = drafts.get(key);
    drafts.delete(key); // onAdd 裡可能就重畫了，要先清
    if (onAdd(l && v !== l ? v.replace(l, '').trim() : v, l) === false) { if (kept) drafts.set(key, kept); return; } // 例如沒輸入密碼：保留文字
    input.value = '';
    render(); // 馬上看得到。不能用 safeRender：手機按「新增」時游標還在輸入框裡，會等到離開那一格才更新
    if (again) document.querySelector(`[data-add="${CSS.escape(key)}"]`)?.focus({ preventScroll: true }); // 按 Enter：接著打下一個
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) submit(true); });
  return h('div', { class: 'add-row' }, input, h('button', { class: 'primary', onclick: () => submit() }, '＋ 新增'));
}

/* ---------- 頁面：美食景點 ---------- */

/* 美食景點地圖：同一個 Leaflet 地圖跨重畫沿用，搜尋時只更新標記，不會一直閃 */
const PM = { el: null, map: null, layer: null, markers: new Map(), sig: '' };
const placeQuery = (p) => mapQ(p.name.l) || p.addr?.v || p.local?.v || `${p.name.v} ${p.region?.v || ''}`.trim();
const placeKey = (p) => `${p.sheet}:${p.r}`;

function placesMapCard(shown, P, sel) {
  if (!PM.el) PM.el = h('div', { class: 'day-map places-map' }, h('p', { class: 'muted map-msg' }, '地圖載入中…'));
  const missing = h('div', { class: 'map-missing muted' });
  state.afterRender.push(() => updatePlacesMap(shown, P, missing, sel));
  return h('section', { class: 'card', id: 'placesMapCard' },
    h('h2', null, ico('map'), '地圖', h('small', { class: 'muted' }, `  ${shown.length} 個地點・🍜 美食 📍 景點 🏠 住宿`)),
    PM.el, missing);
}

async function updatePlacesMap(shown, P, missing, sel) {
  // 選了日期：只放那天早上出發和晚上要住的地方
  const dayStays = sel ? P.stays.filter((s) => (sel.c - 1 >= s.s && sel.c - 1 <= s.e) || (sel.c >= s.s && sel.c <= s.e)) : P.stays;
  const stays = dayStays.map((s) => ({ kind: 'hotel', name: s.hotel?.v || s.name.v, sub: s.name.v, q: mapQ(s.name.l, s.hotel?.l) || s.addr?.v || s.name.v, link: s.hotel?.l || s.name.l }));
  const pts = shown.map((p) => ({
    kind: p.sheet === '吃' ? 'food' : 'spot', key: placeKey(p), name: p.name.v,
    sub: [p.cat, p.local?.v, p.addr?.v].filter(Boolean).join('・'), q: placeQuery(p), link: isMapLink(p.name.l) ? p.name.l : null,
  }));
  const all = [...stays, ...pts];
  try {
    await Promise.all([loadLeaflet(), geocodeAll(all.map((x) => x.q))]);
  } catch (e) {
    if (!PM.map) PM.el.replaceChildren(h('p', { class: 'muted map-msg' }, '地圖載入失敗：' + e.message));
    return;
  }
  if (!PM.el.isConnected) return;
  if (state.geoOutdated) { PM.el.replaceChildren(h('p', { class: 'muted map-msg' }, '要先更新 Apps Script 才能顯示地圖')); return; }
  const miss = pts.filter((x) => !geoCache[x.q]);
  missing.replaceChildren(...(miss.length ? [h('small', null, '📍 找不到位置：' + miss.map((x) => x.name).join('、') + '（在試算表補上地址會比較準）')] : []));
  if (!PM.map) {
    PM.el.replaceChildren();
    PM.map = L.map(PM.el, { scrollWheelZoom: false });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(PM.map);
    PM.layer = L.layerGroup().addTo(PM.map);
  } else {
    PM.map.invalidateSize(); // 重畫後地圖容器被搬回畫面，要重新量大小
  }
  const sig = all.map((x) => x.q).join('|');
  if (sig === PM.sig) return; // 地點沒變就不用重放標記
  PM.sig = sig;
  PM.layer.clearLayers();
  PM.markers.clear();
  const focus = [], every = [];
  all.forEach((x) => {
    const g = geoCache[x.q];
    if (!g) return;
    const ll = [g.lat, g.lng];
    const icon = dropIcon(PIN_COLORS[x.kind] || PIN_COLORS.item, { hotel: '🏠', food: '🍜', spot: '📸' }[x.kind] || '📍', 'emoji');
    const pop = h('div', { class: 'pop' }, h('b', null, x.name), x.sub ? h('div', { class: 'muted' }, x.sub) : null,
      h('div', { class: 'pop-links' },
        h('a', { href: x.link || mapUrl(x.q), target: '_blank', rel: 'noopener' }, 'Google 地圖'),
        h('a', { href: 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(navPt(x.q, x.name)), target: '_blank', rel: 'noopener' }, '導航')));
    const m = L.marker(ll, { icon, zIndexOffset: x.kind === 'hotel' ? -100 : 0 }).addTo(PM.layer).bindPopup(pop);
    if (x.key) { PM.markers.set(x.key, m); focus.push(ll); }
    every.push(ll);
  });
  const fit = focus.length ? focus : every;
  if (fit.length === 1) PM.map.setView(fit[0], 15);
  else if (fit.length) PM.map.fitBounds(fit, { padding: [30, 30], maxZoom: 15 });
  else PM.map.setView([43.06, 141.35], 10);
}

function showOnMap(p) {
  const m = PM.markers.get(placeKey(p));
  if (!m || !PM.map) return toast('地圖上找不到這個地點');
  document.getElementById('placesMapCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  PM.map.setView(m.getLatLng(), 16);
  m.openPopup();
}

/* 手機的篩選卡片：不再整張黏在畫面上方（會佔掉三分之一），滑過去後縮成一小條。
 * 展開用 position: sticky，卡片在頁面上佔的位置不變，下面的清單不會跳 */
const FILTERS = {
  y: 0,
  sync() {
    const el = document.querySelector('.filters'), first = document.querySelector('.filter-mini-wrap')?.nextElementSibling, c = document.body.classList;
    let past = false;
    if (first) {
      // 篩選卡片看下一個東西的位置（展開時自己是黏著的，量不準）；其他分頁：第一張卡片滑過去了，或它很長、已經滑了一段
      const r = (el ? el.nextElementSibling : first).getBoundingClientRect();
      past = el ? r.top < 110 : r.bottom < 90 || r.top < -300;
    }
    c.toggle('filters-past', past);
    if (!past || (Math.abs(scrollY - this.y) > 60 && !el?.contains(document.activeElement))) c.remove('filters-open');
  },
  open() { this.y = scrollY; document.body.classList.toggle('filters-open'); },
};
/** 其他分頁的小條：寫出現在看的是什麼，按下去可以跳到別的日期、分類。jumps：[名稱, 要跳去的卡片或要做的事, 是不是現在這個] */
function miniBar(text, side, jumps) {
  return h('div', { class: 'filter-mini-wrap' },
    h('button', { class: 'card filter-mini jump', onclick: () => FILTERS.open() }, h('span', { class: 'fm-text' }, [text].flat()[0]), [text].flat()[1], h('small', { class: 'muted' }, side + ' ▾')),
    h('div', { class: 'card mini-panel' }, jumps.filter(Boolean).map(([label, to, on]) =>
      h('button', { class: 'tag' + (on ? ' active' : ''), onclick: () => { document.body.classList.remove('filters-open'); if (typeof to === 'function') to(); else jumpTo(to); } }, label))));
}
function jumpTo(el) { el?.classList.add('jump-to'); el?.scrollIntoView(); }
window.addEventListener('scroll', () => FILTERS.sync(), { passive: true });
document.addEventListener('click', (e) => { if (e.target.isConnected && !e.target.closest('.filter-mini-wrap, .filters')) document.body.classList.remove('filters-open'); });
/** 換了篩選條件：重畫；清單已經滑到中間的話回到最前面，從第一個結果看起 */
function refilter() {
  const back = document.body.classList.contains('filters-past');
  render();
  if (!back) return;
  document.body.classList.remove('filters-open');
  const gap = parseFloat(getComputedStyle(document.querySelector('.filter-mini-wrap')).top) || 0;
  window.scrollTo(0, document.querySelector('.filters').getBoundingClientRect().top + scrollY - gap);
  FILTERS.sync();
}

function renderPlaces() {
  const { list, groups } = parsePlaces();
  const F = state.placeFilter;
  const regions = [...new Set(list.map((p) => p.region?.v).filter(Boolean))];
  const cats = [...new Set(list.map((p) => p.cat).filter(Boolean))];
  const q = F.q.toLowerCase();
  const P = parsePlan();
  const { days, rPlan } = P;
  const sel = F.day === 'all' ? null : days.find((d) => d.c === F.day) || null;
  const shown = list.filter((p) =>
    (F.kind === 'all' || p.sheet === F.kind || p.cat === F.kind) &&
    (F.region === 'all' || p.region?.v === F.region) &&
    (!sel || plannedOn(p, sel) || (!F.onlyPlanned && inDayRegion(p, sel))) &&
    (!q || [p.name.v, p.local?.v, p.addr?.v, p.cat, p.region?.v].some((x) => (x || '').toLowerCase().includes(q))));
  // 已排入行程的排前面
  if (sel) shown.sort((a, b) => plannedOn(b, sel) - plannedOn(a, sel));

  const search = h('input', { class: 'search', type: 'search', placeholder: '搜尋名稱、地址…', value: F.q });
  search.addEventListener('input', () => { F.q = search.value; const pos = search.selectionStart; refilter(); const s = document.querySelector('.search'); s.focus({ preventScroll: true }); s.setSelectionRange(pos, pos); });
  const chip = (key, v, label) => h('button', { class: 'tag' + (F[key] === v ? ' active' : ''), onclick: () => { F[key] = v; refilter(); } }, label);

  // 長按拖曳：同一個分類裡上下換順序（整列搬，寫回試算表）；有搜尋或篩日期、地區時畫面順序不是試算表的順序，不能拖
  const canSort = !state.edit && !q && F.region === 'all' && !sel;
  const grpOf = (p) => p.sheet + '|' + p.cat;
  const placeSort = (p, el) => {
    const same = shown.filter((x) => grpOf(x) === grpOf(p));
    if (!canSort || same.length < 2) return el;
    el.dataset.grp = grpOf(p);
    holdSort(el, {
      ignore: 'button, input, select, .place-actions',
      getSibs: () => [...el.parentNode.children].filter((x) => x.dataset.grp === el.dataset.grp),
      onReorder: (from, to) => moveRows(p.sheet, same.map((x) => x.r), from, to),
    });
    return el;
  };
  const dayChip = (v, label, extra) => h('button', { class: 'tag' + (F.day === v ? ' active' : ''), onclick: () => { F.day = v; refilter(); } }, label, extra);
  const dayRow = h('div', { class: 'tags day-tags' }, dayChip('all', '📅 所有日期'),
    days.map((d) => dayChip(d.c, `${md(d.date)} ${WEEK[d.date.getDay()]}`, d.region?.v ? h('small', null, ' ' + shortRegion(d.region.v)) : null)));
  keepChips(dayRow, '.day-tags', F.day);
  const kindName = { all: '', 吃: '美食' }[F.kind] ?? F.kind;
  const picked = [F.q && `「${F.q}」`, sel && `${md(sel.date)} ${WEEK[sel.date.getDay()]}`, kindName, F.region === 'all' ? '' : F.region].filter(Boolean).join('・');
  return [
    // 手機往下滑過篩選卡片後，只留這一小條；按了才把整張篩選叫回來（FILTERS）
    h('div', { class: 'filter-mini-wrap' }, h('button', { class: 'card filter-mini', onclick: () => FILTERS.open() },
      h('span', { class: 'fm-text' }, '🔍 ' + (picked || '搜尋、篩選')), h('small', { class: 'muted' }, `${shown.length} 個 ▾`))),
    h('div', { class: 'filters card' },
      search,
      dayRow,
      sel ? h('label', { class: 'only-planned' }, h('input', { type: 'checkbox', checked: F.onlyPlanned, onchange: (e) => { F.onlyPlanned = e.target.checked; refilter(); } }),
        ` 只看已排入 ${md(sel.date)} 行程的`) : null,
      h('div', { class: 'tags' }, chip('kind', 'all', '全部'), chip('kind', '吃', [ico('onigiri'), '美食']), chip('kind', '景點', [ico('mountain'), '景點']), cats.map((c) => chip('kind', c, c))),
      regions.length > 1 ? h('div', { class: 'tags' }, chip('region', 'all', '所有地區'), regions.map((r) => chip('region', r, r))) : null),
    shown.length ? h('div', { class: 'place-grid' }, shown.map((p) => placeSort(p, savingCard(p.name, h('article', { class: 'card place' },
      h('div', { class: 'place-head' },
        cell(p.sheet, p.r, p.name.c)?.tmp ? savingTag() : null,
        h('span', { class: 'pill ' + (p.sheet === '吃' ? 'food' : 'spot') }, p.sheet === '吃' ? (p.cat || '美食') : (p.cat || '景點')),
        p.region?.v && !state.edit ? h('span', { class: 'pill' }, p.region.v) : null,
        days.filter((d) => plannedOn(p, d)).map((d) => h('span', { class: 'pill planned' }, `📌 ${md(d.date)}`)),
        state.edit ? h('button', { class: 'del', title: '刪除這筆', onclick: async () => {
        if (!(await askOk(`從「${p.sheet}」刪除「${p.name.v}」？`, { ok: '刪除', danger: true }))) return;
        deleteRowNow(p.sheet, p.r, p.C.name, p.name.v);
      } }, '✕') : null),
      h('h3', null, field(p.name, { placeholder: '名稱' })),
      p.local ? h('div', { class: 'jp', translate: 'no' }, field(p.local, { placeholder: '當地語言名稱', noLink: true })) : null,
      state.edit && p.region ? h('div', null, field(p.region, { placeholder: '地區，例如：小樽市', noLink: true })) : null,
      p.addr ? h('div', { class: 'muted addr', translate: 'no' }, field(p.addr, { placeholder: '地址', noLink: true })) : null,
      (p.dist?.v || p.time?.v) && !state.edit ? h('div', { class: 'muted' }, [p.dist?.v, p.time?.v].filter(Boolean).join('・')) : null,
      h('div', { class: 'place-actions' },
        h('a', { class: 'btn', href: isMapLink(p.name.l) ? p.name.l : mapUrl(p.addr?.v || p.local?.v || p.name.v), target: '_blank', rel: 'noopener' }, '📍 地圖'),
        h('a', { class: 'btn', href: 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(p.addr?.v || p.local?.v || p.name.v), target: '_blank', rel: 'noopener' }, '🧭 導航'),
        h('button', { class: 'btn', onclick: () => showOnMap(p) }, '🗺️ 地圖上看'),
        driverBtn({ name: p.name.v, local: p.local?.v || '', addr: p.addr?.v || '', q: placeQuery(p) }, '🚕 給司機看'),
        rPlan >= 0 ? h('button', { class: 'btn add-day', onclick: () => { state.addPlace = placeKey(p); render(); } }, '＋ 加入行程') : null)))))) : emptyHint('找不到符合的美食或景點 😭'),
    state.edit ? addPlaceForm(groups) : null,
    placesMapCard(shown, P, sel), // 地圖排最後
    state.addPlace ? addToPlanSheet(list.find((p) => placeKey(p) === state.addPlace), P, sel) : null,
  ];
}

/** 這個地點是否已排入某天的行程（行程文字去掉 ✅ 和開頭時間後，跟名稱或當地名稱相同） */
function plannedOn(p, d) {
  const names = [p.name.v, p.local?.v].filter(Boolean);
  return d.items.some((it) => {
    const t = stripDone(it.v).trim();
    const t2 = t.replace(/^\d{1,2}[:：]\d{2}\s*[-~～]?\s*(\d{1,2}[:：]\d{2})?\s*/, '').trim();
    return names.includes(t) || names.includes(t2);
  });
}
/** 地點的地區（例如「小樽市」）是否出現在那天的區域文字裡（例如「北海道 札幌市 -> 小樽市」） */
function inDayRegion(p, d) {
  const r = (p.region?.v || '').trim();
  return !!r && (d.region?.v || '').includes(r);
}
const shortRegion = (v) => v.replace(/北海道\s*/g, '').replace(/\s*->\s*/g, '→');

/** 「＋ 加入行程」：從下方彈出日期清單，點一天就把這個地點加進那天的行程 */
function addToPlanSheet(p, P, sel) {
  const close = () => { state.addPlace = null; document.body.classList.remove('sheet-open'); render(); };
  if (!p) { state.addPlace = null; return null; }
  document.body.classList.add('sheet-open');
  const days = sel ? [sel, ...P.days.filter((d) => d !== sel)] : P.days;
  return h('div', { class: 'sheet-backdrop', onclick: (e) => { if (e.target === e.currentTarget) close(); } },
    h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': '加入行程' },
      h('div', { class: 'sheet-head' }, h('h2', null, `把「${p.name.v}」加入行程`), h('button', { class: 'icon-close', onclick: close, 'aria-label': '關閉' }, '✕')),
      h('ul', { class: 'day-pick' }, days.map((d) => {
        const done = plannedOn(p, d);
        const near = inDayRegion(p, d);
        return h('li', null, h('button', { class: 'day-pick-btn' + (done ? ' done' : '') + (near ? ' near' : ''), disabled: done, onclick: () => {
          if (!ensureToken()) return;
          queueOps([{ op: 'append', sheet: '行程表', col: d.c + 1, startRow: P.rPlan + 2, v: p.name.v, l: p.name.l || undefined }], { now: true, reload: true });
          appendLocal('行程表', P.rPlan + 1, d.c, p.name.v, p.name.l);
          toast(`已把「${p.name.v}」排進 ${md(d.date)}`);
          close();
        } },
          h('b', null, `${md(d.date)}（${WEEK[d.date.getDay()]}）`),
          h('span', { class: 'muted' }, [d.region?.v ? shortRegion(d.region.v) : '', d.theme?.v ? themeIcon(stripDone(d.theme.v)) + ' ' + d.theme.v : ''].filter(Boolean).join('・')),
          done ? h('span', { class: 'pill planned' }, '✓ 已排入') : near ? h('span', { class: 'pill' }, '📍 同區域') : null));
      }))));
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.addPlace) { state.addPlace = null; document.body.classList.remove('sheet-open'); render(); } });

function addPlaceForm(groups) {
  // 分頁名稱還是「吃」，畫面上顯示「美食」
  const kind = h('select', { 'aria-label': '美食或景點' }, [['吃', '美食'], ['景點', '景點']].map(([v, t]) => h('option', { value: v }, t)));
  const cat = h('select', { 'aria-label': '分類' });
  let newCat = ''; // 使用者剛新增、還沒存進試算表的分類
  const fillCats = () => {
    const g = groups[kind.value] || [];
    cat.replaceChildren(...g.map((x, i) => h('option', { value: i }, x.name)),
      ...(newCat ? [h('option', { value: 'new' }, newCat)] : []),
      h('option', { value: '' }, g.length ? '（不分類，放最後）' : '（不分類）'),
      h('option', { value: 'add' }, '＋ 新增分類…'));
    if (newCat) cat.value = 'new';
  };
  const keepCat = () => drafts.set('place:cat', { kind: kind.value, newCat, cat: cat.value === '' ? null : cat.selectedOptions[0]?.textContent });
  const kept = drafts.get('place:cat');
  if (kept) { kind.value = kept.kind; newCat = kept.newCat; }
  fillCats();
  if (kept && !(newCat && kept.cat === newCat)) { // 用名稱找：別人可能剛加了分類，編號會變
    const i = (groups[kind.value] || []).findIndex((x) => x.name === kept.cat);
    cat.value = i >= 0 ? String(i) : '';
  }
  kind.addEventListener('change', () => { newCat = ''; fillCats(); lastCat = cat.value; keepCat(); });
  let lastCat = cat.value;
  cat.addEventListener('change', async () => {
    if (cat.value !== 'add') { lastCat = cat.value; keepCat(); return; }
    cat.value = lastCat;
    const g = groups[kind.value] || [];
    const name = ((await askText(`新增${kind.value === '吃' ? '美食' : '景點'}分類`, { placeholder: kind.value === '吃' ? '例如：拉麵、甜點、居酒屋' : '例如：必去、雨天備案' })) || '').trim();
    if (!name) return;
    const i = g.findIndex((x) => x.name === name);
    if (i >= 0) cat.value = String(i); else { newCat = name; fillCats(); }
    lastCat = cat.value; keepCat();
    if (!cat.isConnected) render(); // 輸入名稱時剛好重畫過：換成新的表單
  });
  const name = h('input', { class: 'in', placeholder: '名稱' });
  const link = h('input', { class: 'in', placeholder: 'Google 地圖連結（選填）', inputmode: 'url' });
  const local = h('input', { class: 'in', placeholder: '當地語言名稱（選填）' });
  const region = h('input', { class: 'in', placeholder: '地區，例如：札幌市（選填）' });
  const addr = h('input', { class: 'in', placeholder: '地址（選填）' });
  keepDraft('place', [name, link, local, region, addr]);
  const submit = () => {
    if (!name.value.trim()) return toast('請填名稱');
    if (!ensureToken(submit)) return;
    const S = kind.value, g = groups[S] || [], C = g.C || { name: 1, region: 0, local: 2, addr: 3 };
    const grp = cat.value === '' || cat.value === 'new' ? null : g[+cat.value];
    const cols = {};
    const put = (c, v, l) => { if (c >= 0 && v.trim()) cols[c + 1] = { v: v.trim(), ...(l ? { l } : {}) }; };
    put(C.name, name.value, link.value.trim());
    put(C.region, region.value); put(C.local, local.value); put(C.addr, addr.value);
    if (cat.value === 'new' && newCat) {
      // 新分類：在最後面加一列分類標題（只有 A 欄有字），下一列放這個地點
      const last = sheet(S).rows.length;
      insertNow([
        { op: 'insert', sheet: S, startRow: last + 2, cols: { 1: { v: newCat } } },
        { op: 'insert', sheet: S, startRow: last + 3, cols },
      ]);
      newCat = '';
    } else {
      // A 欄有字、名稱空白的是分類標題，不能當成空位
      insertNow([{ op: 'insert', sheet: S, startRow: grp ? grp.r + 2 : 2, endRow: grp?.end != null ? grp.end + 1 : undefined, cols, checkCols: [C.name + 1, 1] }]);
    }
    const added = name.value.trim();
    [name, link, local, region, addr].forEach((x) => (x.value = ''));
    drafts.delete('place'); drafts.delete('place:cat');
    document.activeElement?.blur?.(); // 游標還在輸入框的話，存好後畫面不會更新
    toast(`已新增「${added}」`);
    if (state.addOpen) openAdd(null); else render();
  };
  return h('section', { class: 'card add-form' }, h('h2', null, '＋ 新增美食 / 景點'),
    h('div', { class: 'form-grid' }, kind, cat, name, link, local, region, addr), linkTip(), h('button', { class: 'primary', onclick: submit }, '新增到試算表'));
}

/* ---------- 頁面：記帳 ---------- */

/* 試算表沒有記每一筆是什麼時候輸入的：每次拿到資料就比對，新出現的那筆記下這支手機第一次看到的時間。
 * 誰記的都算（直接在試算表加的也算）；第一次打開網頁時全部當成舊的 */
const SEEN_KEY = 'trip-expense-seen';
/** 每一筆的代號：項目|日期|同名同日期第幾筆（同一天第二碗拉麵也算新的一筆）；不含金額，改金額不算新的 */
function expSigs(items) {
  const n = {};
  return items.map((it) => { const k = `${it.item.v}|${it.date.v}`; n[k] = (n[k] || 0) + 1; return k + '|' + n[k]; });
}
/** 回傳每一筆第一次看到的時間（跟 items 同順序） */
function expSeen(items) {
  let m = null;
  try { m = JSON.parse(localStorage.getItem(SEEN_KEY) || 'null'); } catch {}
  if (!m || typeof m !== 'object' || Array.isArray(m)) m = null; // 壞掉的當成第一次
  const first = !m, now = Date.now(), out = {}, sigs = expSigs(items);
  for (const k of sigs) out[k] = first ? 0 : m[k] ?? now;
  if (first || Object.keys(out).some((k) => !(k in m)) || Object.keys(m).length !== Object.keys(out).length) {
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(out)); } catch {}
  }
  return sigs.map((k) => out[k] || 0);
}
function renderMoney() {
  const M = parseMoney();
  if (!M.people.length) return [emptyHint('記帳分頁第一列找不到成員名字。')];
  const { names } = M;
  const bal = M.paid.map((p, i) => p - M.owed[i]);
  const plan = settle(names, bal);
  const me = names.indexOf(getMe());
  const myLine = me >= 0 ? h('div', { class: 'my-balance ' + (bal[me] >= 0 ? 'pos' : 'neg') },
    `${names[me]}：已付 NT$${fmtMoney(M.paid[me])}・應付 NT$${fmtMoney(M.owed[me])}・`,
    h('b', null, Math.abs(bal[me]) < 1 ? '剛好打平' : bal[me] > 0 ? `要收 NT$${fmtMoney(bal[me])}` : `要付 NT$${fmtMoney(-bal[me])}`)) : null;
  const summary = h('section', { class: 'card money-summary' },
    h('div', { class: 'summary-top' }, meSelect(names),
      h('button', { class: 'btn', onclick: () => shareSettlement(M, bal, plan) }, '📤 分享結算')),
    myLine,
    h('div', { class: 'stat-row' },
      h('div', { class: 'stat' }, h('small', null, '總花費'), h('b', null, 'NT$ ' + fmtMoney(M.total))),
      h('div', { class: 'stat' }, h('small', null, `平均每人（${names.length} 人）`), h('b', null, 'NT$ ' + fmtMoney(M.total / names.length)))),
    h('div', { class: 'table-scroll' }, h('table', { class: 'people' },
      h('thead', null, h('tr', null, h('th', null, ''), h('th', null, '已付'), h('th', null, '應付'), h('th', null, '差額'))),
      h('tbody', null, M.people.map((p, i) => h('tr', { class: i === me ? 'me' : null }, h('td', null, p.name), h('td', null, fmtMoney(M.paid[i])), h('td', null, fmtMoney(M.owed[i])),
        h('td', { class: bal[i] >= 0 ? 'pos' : 'neg' }, (bal[i] >= 0 ? '+' : '') + fmtMoney(bal[i]))))))),
    plan.length ? h('div', { class: 'settle' }, h('div', { class: 'settle-head' }, h('b', null, '結算建議'), h('small', { class: 'muted' }, `轉 ${plan.length} 筆就結清`)),
      plan.map((x) => {
        const mine = me < 0 ? '' : x.from === names[me] ? ' me pay' : x.to === names[me] ? ' me get' : ''; // 選了「我是…」：我要付的、會收到的標出來
        return h('div', { class: 'settle-row' + mine },
          h('span', { class: 'pair' }, h('span', { class: 'who' }, x.from), h('span', { class: 'to', role: 'img', 'aria-label': '付給' }, '→'), h('span', { class: 'who' }, x.to)),
          h('span', { class: 'amt' }, `NT$ ${fmtMoney(x.amount)}`));
      })) : null);

  // 細項：預設依消費日期排列（沒填日期的放最前面，通常是行前就付的機票住宿）
  const mode = state.moneyView || 'date';
  const toggle = h('div', { class: 'seg' },
    h('button', { class: mode === 'date' ? 'active' : '', onclick: () => { state.moneyView = 'date'; render(); } }, '📅 依日期'),
    h('button', { class: mode === 'cat' ? 'active' : '', onclick: () => { state.moneyView = 'cat'; render(); } }, '🏷️ 依分類'));
  let groups;
  if (mode === 'date') {
    const keyOf = (it) => (it.d ? it.d.getTime() : -Infinity);
    const keys = [...new Set(M.items.map(keyOf))].sort((a, b) => a - b);
    groups = keys.map((k) => ({
      title: k === -Infinity ? '行前 / 未填日期' : `${md(new Date(k))}（${WEEK[new Date(k).getDay()]}）`,
      items: M.items.filter((it) => keyOf(it) === k),
    }));
  } else {
    const secs = M.sections.length ? M.sections : [{ name: '' }];
    groups = secs.map((s) => ({ title: s.name || '支出', sec: s.r !== undefined ? s : null, items: M.items.filter((it) => it.secR === (s.r ?? -1)).sort((a, b) => (a.d || 0) - (b.d || 0)) }));
  }
  const addSecBtn = mode === 'cat' ? h('button', { class: 'add-sec', onclick: () => addSectionPrompt(M.sections) }, '＋ 新增分類') : null;
  const lists = groups.map((g) => h('section', { class: 'card' },
    h('h2', { class: 'group-title' }, state.edit && g.sec ? sectionNameInput(g.sec, M) : g.title,
      h('small', { class: 'muted' }, `  NT$ ${fmtMoney(g.items.reduce((s, it) => s + it.total, 0))}`)),
    g.items.length ? h('ul', { class: 'expenses' }, g.items.map((it) => expenseRow(it, M, mode))) : h('p', { class: 'muted' }, '還沒有支出')));
  if (addSecBtn) lists.push(addSecBtn);

  const bySec = M.sections.length ? M.sections : [{ name: '', r: M.start - 1, end: null }];
  const fab = h('button', { class: 'fab', onclick: () => openExpense(true), 'aria-label': '新增記帳' }, '＋ 記一筆');
  const hint = state.edit && mode === 'date' ? h('p', { class: 'muted edit-hint' }, '💡 切到「🏷️ 依分類」可以改分類名稱') : null;
  const top = sortCards('money', [sortCard('money', 'today', todayCard()), sortCard('money', 'summary', summary), sortCard('money', 'fx', converterCard())]);
  // 小條：大家最新輸入的那一筆（這支手機第一次看到它的時間最晚）；分不出來時用日期最晚的，同一天取試算表裡最下面的
  const seen = expSeen(M.items);
  let newest = null, best = 0;
  M.items.forEach((it, i) => { if (seen[i] > best) { best = seen[i]; newest = it; } });
  const last = newest || M.items.reduce((a, it) => (!a || (it.d || 0) - (a.d || 0) > 0 || ((it.d || 0) - (a.d || 0) === 0 && it.r > a.r) ? it : a), null);
  const mini = miniBar(last ? `💰 最新：${last.item.v}・NT$ ${fmtMoney(last.total)}${last.d ? '・' + md(last.d) : ''}` : `💰 總花費 NT$ ${fmtMoney(M.total)}`, '跳到',
    [['結算', summary], ...groups.map((g, i) => [g.title, lists[i]])]);
  return [mini, ...top, h('div', { class: 'list-head' }, h('b', null, ico('coin'), '支出明細'), toggle), hint, ...lists, fab,
    state.expenseOpen ? expenseSheet(addExpenseForm(M, bySec)) : null];
}

/** 欄位標題（日期 / 分攤）還沒有時，第一次寫入前先補上 */
function headerOpsOnce(M) {
  if (!M.needHeaders.length || state.moneyHeadersSent) return [];
  state.moneyHeadersSent = true;
  return M.needHeaders;
}

function expenseRow(it, M, mode) {
  const { names } = M, saving = rowSaving('記帳', it.r);
  const payers = it.paid.map((p, i) => ({ p, name: names[i] })).filter((x) => x.p.v);
  const shared = it.parts.length < names.length ? '👥 ' + it.parts.map((i) => names[i]).join('、') + ' 分攤' : '';
  if (!state.edit || saving) {
    const li = h('li', null,
      h('div', { class: 'exp-main' },
        h('div', null, field(it.item)),
        h('div', { class: 'exp-meta' },
          saving ? savingTag() : null,
          mode === 'date' && it.sec ? h('span', { class: 'pill' }, it.sec) : null,
          mode === 'cat' && it.d ? h('span', { class: 'pill' }, md(it.d)) : null,
          shared ? h('span', { class: 'pill split' }, shared) : null),
        it.note.v ? h('small', { class: 'muted' }, field(it.note, { display: (v) => (v.length > 40 ? v.slice(0, 40) + '…' : v) })) : null),
      h('div', { class: 'exp-amt' }, payers.map((x) => h('div', null, h('small', { class: 'muted' }, x.name + ' '), fmtMoney(num(x.p.v))))));
    return saving ? markSaving(li) : li;
  }
  // 編輯模式：日期、分攤對象、每人付的金額都可以改
  const dateIn = h('input', { type: 'date', class: 'in date-in', 'aria-label': '消費日期' });
  dateIn.value = it.d ? it.date.v.slice(0, 10) : '';
  dateIn.addEventListener('change', () => {
    const hdr = headerOpsOnce(M);
    if (hdr.length) queueOps(hdr);
    saveCell(it.date, dateIn.value);
  });
  return h('li', { class: 'exp-edit' },
    h('div', { class: 'exp-main' },
      h('div', { class: 'exp-top' }, field(it.item, { placeholder: '項目' }),
        h('button', { class: 'del', title: '刪除這筆', 'aria-label': '刪除這筆', onclick: async () => {
          if (!(await askOk(`刪除「${it.item.v}」？`, { ok: '刪除', danger: true }))) return;
          deleteRowNow('記帳', it.r, 1, it.item.v);
        } }, '✕')),
      h('div', { class: 'exp-meta' }, dateIn, sectionSelect(it, M)),
      splitPicker(names, it.parts, (parts) => {
        const hdr = headerOpsOnce(M);
        if (hdr.length) queueOps(hdr);
        saveCell(it.split, splitText(parts, names), '');
        render();
      }),
      h('small', { class: 'muted' }, field(it.note, { placeholder: '備註 / 連結' }))),
    h('div', { class: 'exp-paid' }, it.paid.map((p, i) => h('label', null, h('small', null, names[i] + ' 付'), field(p, { numeric: true, noLink: true, placeholder: '0' })))));
}

/** 分攤對象：點名字切換，至少要留一個人 */
function splitPicker(names, parts, onChange) {
  const sel = new Set(parts);
  const wrap = h('div', { class: 'split-picker' }, h('small', { class: 'muted' }, '分攤：'));
  const draw = () => wrap.replaceChildren(...[h('small', { class: 'muted' }, '分攤：'),
    ...names.map((n, i) => h('button', { type: 'button', class: 'tag' + (sel.has(i) ? ' active' : ''), onclick: () => {
      if (sel.has(i)) { if (sel.size === 1) return toast('至少要有一個人分攤'); sel.delete(i); } else sel.add(i);
      draw(); onChange([...sel].sort((a, b) => a - b));
    } }, n)),
    sel.size < names.length ? h('button', { type: 'button', class: 'link', onclick: () => { names.forEach((_, i) => sel.add(i)); draw(); onChange([...sel]); } }, '全部') : null].filter(Boolean));
  draw();
  return wrap;
}

const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

function addExpenseForm(M, secs) {
  const { names } = M;
  // 草稿：表單開著時畫面重畫（例如新增分類後重新載入），已經填的內容不會不見
  const D = (state.expenseDraft ||= {});
  const sec = h('select', null, secs.map((s, i) => h('option', { value: i }, s.name || '支出')), h('option', { value: 'new' }, '＋ 新增分類…'));
  const si = secs.findIndex((s) => s.name === D.sec);
  sec.value = String(si >= 0 ? si : 0);
  sec.addEventListener('change', () => {
    if (sec.value !== 'new') { D.sec = secs[+sec.value]?.name; return; }
    // 先跳回原本的分類，輸入完新分類再換過去
    const back0 = secs.findIndex((s) => s.name === D.sec);
    sec.value = String(back0 >= 0 ? back0 : 0);
    addSectionPrompt(secs).then((name) => {
      if (!name) return;
      D.sec = name;
      const back = secs.findIndex((s) => s.name === D.sec);
      if (back >= 0) sec.value = String(back);
    });
  });
  const date = h('input', { type: 'date', class: 'in', 'aria-label': '消費日期' });
  date.value = D.date ?? todayIso();
  const item = h('input', { class: 'in', placeholder: '項目，例如：拉麵' });
  item.value = D.item || '';
  const payer = h('select', null, M.people.map((p, i) => h('option', { value: i }, `${p.name} 付`)));
  const meIdx = names.indexOf(getMe());
  payer.value = D.payer || String(meIdx >= 0 ? meIdx : 0);
  const cur = h('select', { class: 'cur' }, h('option', { value: 'JPY' }, '¥ 日圓'), h('option', { value: 'TWD' }, 'NT$ 台幣'));
  cur.value = D.cur || fx.cur || 'JPY';
  const amt = h('input', { class: 'in', inputmode: 'decimal' });
  amt.value = D.amt || '';
  const preview = h('div', { class: 'fx-preview' });
  const note = h('input', { class: 'in', placeholder: '備註（選填）' });
  note.value = D.note || '';
  [[date, 'date'], [item, 'item'], [payer, 'payer'], [amt, 'amt'], [note, 'note']].forEach(([el, k]) =>
    el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', () => (D[k] = el.value)));
  let parts = D.parts || names.map((_, i) => i);
  const twd = () => (cur.value === 'JPY' ? Math.round(num(amt.value) * fx.rate) : num(amt.value));
  const upd = () => {
    amt.placeholder = cur.value === 'JPY' ? '金額 ¥' : '金額 NT$';
    const each = parts.length ? twd() / parts.length : 0;
    preview.replaceChildren(
      numText(amt.value) === null ? h('span', null, '⚠️ 金額' + NUM_HINT) : num(amt.value) ? h('b', null, (cur.value === 'JPY' ? `≈ NT$ ${fmtMoney(twd())}・` : '') + `${parts.length} 人分，每人 NT$ ${fmtMoney(each)}`) : '',
      cur.value === 'JPY' ? rateLine() : '');
  };
  amt.addEventListener('input', upd);
  cur.addEventListener('change', () => { fx.cur = cur.value; saveFx(); upd(); });
  const picker = splitPicker(names, parts, (p) => { parts = p; D.parts = p; upd(); });
  upd();
  // 一鍵記帳帶過來的連結（交通、住宿的超連結）：存在項目那格，表單上可以拿掉
  const linkNote = () => (D.link ? h('div', { class: 'draft-link muted' }, D.linkTo === 'note' ? '🔗 備註會附上連結：' : '🔗 項目會附上連結：',
    h('a', { href: D.link, target: '_blank', rel: 'noopener' }, (() => { try { return new URL(D.link).hostname.replace(/^www\./, ''); } catch { return D.link; } })()),
    h('button', { type: 'button', class: 'link', 'aria-label': '不要附上連結', onclick: () => { D.link = ''; linkBox.replaceChildren(); } }, '✕')) : null);
  const linkBox = h('div', null, linkNote());
  const submit = () => {
    if (numText(amt.value) === null) { amt.focus(); return toast('金額' + NUM_HINT, 4000); }
    if (!item.value.trim() || !num(amt.value)) return toast('請填項目和金額');
    if (cur.value === 'JPY' && !fx.rate) return toast('還沒有匯率，請按「改匯率」手動輸入');
    if (!ensureToken()) return;
    const s = secs[+sec.value];
    const link = /^https?:\/\//i.test(D.link || '') ? D.link : '';
    const cols = { 2: { v: item.value.trim() } };
    if (date.value) cols[1] = { v: date.value };
    cols[M.people[+payer.value].c + 1] = { v: String(twd()) };
    const memo = [cur.value === 'JPY' ? `¥${fmtMoney(num(amt.value))}（匯率 ${fmtRate(fx.rate)}）` : '', note.value.trim()].filter(Boolean).join('・');
    if (memo) cols[M.noteCol + 1] = { v: memo };
    // 連結掛在備註（住宿）或項目（交通）；備註被清空就改掛項目
    if (link) Object.assign(D.linkTo === 'note' && memo ? cols[M.noteCol + 1] : cols[2], { l: link });
    const st = splitText(parts, names);
    if (st) cols[M.splitCol + 1] = { v: st };
    const total = fmtMoney(twd());
    // section：試算表用分類名稱找位置（別人剛加了一列、這支手機還沒更新時，列號會差一列）
    insertNow([...headerOpsOnce(M), { op: 'insert', sheet: '記帳', startRow: s.r + 2, endRow: s.end != null ? s.end + 1 : undefined, cols, checkCols: [2], section: s.name }]);
    toast(`已記一筆 NT$ ${total}`);
    state.expenseOpen = false; document.body.classList.remove('sheet-open');
    state.expenseDraft = { sec: D.sec, payer: D.payer, date: D.date }; // 下一筆沿用分類、付款人、日期
    render();
  };
  if (!item.value) state.afterRender.push(() => item.focus());
  return h('section', { class: 'add-form' },
    h('div', { class: 'sheet-head' }, h('h2', null, '＋ 記一筆'), h('button', { class: 'icon-close', onclick: () => openExpense(false), 'aria-label': '關閉' }, '✕')),
    h('div', { class: 'form-grid' }, date, sec, item, payer, h('div', { class: 'amt-row' }, cur, amt), note),
    linkBox,
    picker, preview,
    h('button', { class: 'primary wide', onclick: submit }, '新增到試算表'));
}

/** 編輯模式：改某一筆支出的分類（Apps Script 會把整列搬到那個分類底下） */
function sectionSelect(it, M) {
  if (!M.sections.length) return null;
  const sel = h('select', { class: 'mini', 'aria-label': '分類' }, M.sections.map((s, i) => h('option', { value: i }, '🏷️ ' + s.name)));
  const cur = M.sections.findIndex((s) => s.r === it.secR);
  sel.value = String(cur);
  sel.addEventListener('change', () => {
    const s = M.sections[+sel.value];
    if (!s || s.r === it.secR) return;
    queueOps([{ op: 'moveRow', sheet: '記帳', row: it.r + 1, col: 2, old: it.item.v,
      startRow: s.r + 2, endRow: s.end != null ? s.end + 1 : undefined, checkCols: [2], section: s.name }], { now: true, reload: true });
    toast(`「${it.item.v}」移到「${s.name}」中…`);
  });
  return sel;
}

/** 編輯模式：改分類名稱（就是試算表 A 欄那格標題，小計公式照位置算，不受影響） */
function sectionNameInput(sec, M) {
  const rf = ref('記帳', sec.r, 0);
  const input = h('input', { class: 'in sec-name', 'aria-label': '分類名稱' });
  input.value = rf.v;
  input.addEventListener('change', () => {
    const v = input.value.trim();
    if (!v) { toast('分類名稱不能是空的'); input.value = rf.v; return; }
    if (parseDate(v)) { toast('分類名稱不能是日期'); input.value = rf.v; return; }
    if (v !== rf.v && M.sections.some((s) => s !== sec && s.name === v)) { toast(`已經有「${v}」這個分類`); input.value = rf.v; return; }
    if (!ensureToken()) { input.value = rf.v; return; }
    saveCell(rf, v);
    if (state.expenseDraft?.sec === sec.name) state.expenseDraft.sec = v;
    safeRender();
  });
  return input;
}

/** 新增記帳分類：寫進試算表最後面，Apps Script 會一併更新各分類的小計公式 */
async function addSectionPrompt(sections) {
  if (!ensureToken()) return null;
  const name = ((await askText('新增記帳分類', { placeholder: '例如：門票、交通、伴手禮' })) || '').trim();
  if (!name) return null;
  if (sections.some((s) => s.name === name)) { toast(`已經有「${name}」這個分類`); return name; }
  queueOps([{ op: 'addSection', sheet: '記帳', name }], { now: true, reload: true });
  toast(`新增分類「${name}」中…`);
  return name;
}

/* ---------- 不在編輯模式也能新增：行程、美食景點、備註、日常用語（像記帳的「＋ 記一筆」） ---------- */

function openAdd(kind) {
  ['place', 'place:cat', 'add-plan', 'add-note'].forEach((k) => drafts.delete(k)); // 每次打開都是空的
  if (kind === 'phrase' || state.addOpen === 'phrase') phraseForm = null;
  state.addOpen = kind;
  document.body.classList.toggle('sheet-open', !!kind);
  render();
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.addOpen) openAdd(null); });

function addFab() {
  if (state.edit || state.driver) return null;
  if (state.view === 'plan' && parsePlan().rPlan >= 0 && parsePlan().days.length)
    return h('button', { class: 'fab', onclick: () => openAdd('plan'), 'aria-label': '新增行程' }, '＋ 新增行程');
  if (state.view === 'places') return h('button', { class: 'fab', onclick: () => openAdd('place'), 'aria-label': '新增美食景點' }, '＋ 新增美食景點');
  return null;
}

const ADD_TITLE = { plan: '＋ 新增行程', place: '＋ 新增美食 / 景點', note: '＋ 新增備註', phrase: '＋ 新增日常用語' };
function addSheet() {
  if (!state.addOpen) return null;
  const close = () => openAdd(null);
  let body;
  if (state.addOpen === 'plan') body = addPlanItemForm(close);
  else if (state.addOpen === 'place') {
    body = addPlaceForm(parsePlaces().groups);
    body.classList.remove('card');
    body.querySelector('h2')?.remove(); // 標題已經在上面
  } else if (state.addOpen === 'note') body = addNoteForm(close);
  else if (state.addOpen === 'phrase') body = addPhraseForm();
  if (!body) return null;
  return h('div', { class: 'sheet-backdrop', onclick: (e) => { if (e.target === e.currentTarget) close(); } },
    h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' },
      h('div', { class: 'sheet-head' }, h('h2', null, ADD_TITLE[state.addOpen]),
        h('button', { class: 'icon-close', onclick: close, 'aria-label': '關閉' }, '✕')),
      body));
}

/** 存一則備註，畫面上馬上看得到（A 欄第一個空格，跟 WebApi.gs 的 append 找的位置一樣） */
function saveNote(v, l) {
  const S = '備註';
  queueOps([{ op: 'append', sheet: S, col: 1, startRow: 1, v: v || l, ...(l ? { l } : {}) }], { now: true, reload: true });
  appendLocal(S, 0, 0, v || l, l);
}

/** 新增備註：內容、連結（選填）；只貼網址也可以 */
function addNoteForm(close) {
  const text = h('textarea', { class: 'in', rows: 3, placeholder: '例如：雪票在櫃台換，要帶護照', 'aria-label': '備註內容' });
  const link = h('input', { class: 'in', placeholder: '連結（選填）', inputmode: 'url', 'aria-label': '連結' });
  keepDraft('add-note', [text, link]);
  const submit = () => {
    let v = text.value.trim(), l = link.value.trim();
    const m = v.match(/https?:\/\/\S+/);
    if (m && !l) { l = m[0]; v = v.replace(l, '').trim(); }
    if (!v && !l) { toast('請填備註內容'); return text.focus(); }
    if (l && !/^https?:\/\//i.test(l)) { toast('連結要是 https:// 開頭的網址'); return link.focus(); }
    if (!ensureToken(submit)) return;
    saveNote(v, l);
    toast('已加到備註');
    close();
  };
  return h('div', { class: 'add-form plan-add' }, text, link, h('button', { class: 'primary', onclick: submit }, '新增到試算表'));
}

/** 新增行程：選哪一天、做什麼、Google 地圖連結（選填） */
function addPlanItemForm(close) {
  const P = parsePlan();
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const cur = typeof state.day === 'number' ? state.day : (P.days.find((d) => sameDay(d.date, today)) || P.days[0]).c;
  const day = h('select', { class: 'in', 'aria-label': '哪一天' }, P.days.map((d, i) =>
    h('option', { value: d.c }, `${md(d.date)}（${WEEK[d.date.getDay()]}）D${i + 1}${d.theme?.v ? '・' + d.theme.v : ''}`)));
  day.value = String(cur);
  const text = h('input', { class: 'in', placeholder: '例如：14:00 金閣寺' });
  const link = h('input', { class: 'in', placeholder: 'Google 地圖連結（選填，地圖會比較準）', inputmode: 'url' });
  keepDraft('add-plan', [day, text, link]);
  if (!day.value) day.value = String(cur); // 打到一半那天被拿掉了
  const submit = () => {
    let v = text.value.trim(), l = link.value.trim();
    const m = v.match(/https?:\/\/\S+/);
    if (m && !l) { l = m[0]; v = v.replace(l, '').trim(); }
    if (!v) return toast('請填行程內容');
    if (!ensureToken(submit)) return;
    const c = +day.value;
    queueOps([{ op: 'append', sheet: '行程表', col: c + 1, startRow: P.rPlan + 2, v, ...(l ? { l } : {}) }], { now: true, reload: true });
    const rows = sheet('行程表').rows; let r = P.rPlan + 1;
    while (rows[r]?.[c]) r++;
    setLocal('行程表', r, c, v, l || undefined);
    toast(`已加到 ${md(P.days.find((d) => d.c === c).date)}`);
    close();
  };
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  return h('div', { class: 'add-form plan-add' },
    h('label', { class: 'cf-field' }, h('span', null, '哪一天'), day),
    h('label', { class: 'cf-field' }, h('span', null, '要做什麼'), text),
    h('label', { class: 'cf-field' }, h('span', null, '地點連結', h('small', null, '選填')), link, linkTip()),
    h('button', { class: 'primary wide', onclick: submit }, '＋ 新增'));
}

/* 記一筆：從畫面下方彈出的表單 */
function openExpense(on) {
  state.expenseOpen = on;
  if (!on) state.expenseDraft = null;
  document.body.classList.toggle('sheet-open', on);
  render();
}
function expenseSheet(form) {
  return h('div', { class: 'sheet-backdrop', onclick: (e) => { if (e.target === e.currentTarget) openExpense(false); } },
    h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': '記一筆' }, form));
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.expenseOpen) openExpense(false); });
/* 手機鍵盤：visualViewport 是鍵盤以外看得到的範圍；算出鍵盤高度給 CSS，底部表單就會貼在鍵盤上面（styles.css 的 .sheet-backdrop） */
if (window.visualViewport) {
  const vv = window.visualViewport, root = document.documentElement.style;
  const syncKb = () => {
    root.setProperty('--kb', Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop)) + 'px');
    root.setProperty('--vvh', Math.round(vv.height) + 'px');
    root.setProperty('--vvt', Math.max(0, Math.round(vv.offsetTop)) + 'px'); // iOS 會把畫面往上推：看得到的範圍從這裡開始
  };
  vv.addEventListener('resize', syncKb);
  vv.addEventListener('scroll', syncKb);
  syncKb();
  // 鍵盤升起後，把正在輸入的欄位捲到表單裡看得到的地方
  document.addEventListener('focusin', (e) => {
    const el = e.target;
    if (el?.closest?.('.sheet')) setTimeout(() => { if (document.activeElement === el) el.scrollIntoView({ block: 'nearest' }); }, 350);
  });
}

/* 手機在頁面上打字時收起分頁列（styles.css 的 body.typing）。Android 收鍵盤後游標還留在欄位裡，所以也看鍵盤是不是真的開著 */
{
  const vv = window.visualViewport, seen = () => (vv ? vv.height * vv.scale : innerHeight), full = {};
  const isText = (el) => !!el?.matches?.('textarea, input:not([type=checkbox], [type=radio], [type=date], [type=file], [type=button])') && !el.readOnly;
  let timer;
  const check = () => {
    full[innerWidth] = Math.max(full[innerWidth] || 0, seen());
    document.body.classList.toggle('typing', isText(document.activeElement) && full[innerWidth] - seen() > 150);
  };
  const later = (ms) => { clearTimeout(timer); timer = setTimeout(check, ms); };
  check();
  document.addEventListener('focusin', (e) => {
    if (!isText(e.target) || !matchMedia('(pointer: coarse)').matches) return;
    document.body.classList.add('typing'); // 鍵盤升起前就先收，不會閃一下
    later(900);
  });
  document.addEventListener('focusout', () => later(150));
  vv?.addEventListener('resize', () => later(150));
}

/* ---------- 頁面：行李 ---------- */

/* 出發前檢查清單：行李的一個分類（名字有「出發前」），依目的地國家給建議項目
 * 清單和 TripKit 的 app.js 一樣 */
const PREP_NAME = '✅ 出發前要辦';
const PREP = {
  JP: ['日本', ['Visit Japan Web 填好', '護照效期 6 個月以上', '網卡／eSIM', 'Suica／ICOCA 加進手機', '換日圓', '旅遊保險', '線上報到（起飛前 24 小時）']],
  KR: ['韓國', ['確認 K-ETA／入境卡規定', '護照效期 6 個月以上', '網卡／eSIM', 'T-money 交通卡', '下載 Naver Map', '換韓圓', '旅遊保險', '線上報到（起飛前 24 小時）']],
  TH: ['泰國', ['TDAC 泰國數位入境卡（入境前 3 天內）', '護照效期 6 個月以上', '網卡／eSIM', '下載 Grab', '換泰銖', '旅遊保險', '線上報到（起飛前 24 小時）']],
  US: ['美國', ['ESTA（出發前 72 小時以上申請）', '護照效期 6 個月以上', '網卡／eSIM', '換美金', '旅遊保險（含醫療）', '線上報到（起飛前 24 小時）']],
  _: ['', ['確認簽證／入境規定', '護照效期 6 個月以上', '網卡／eSIM', '換外幣', '信用卡開通海外刷卡', '旅遊保險', '線上報到（起飛前 24 小時）']],
};
const tripCountry = () => 'JP'; // 北海道網站只去日本（TripKit 是看地理編碼查到的國家）
const isPrep = (name) => /出發前/.test(String(name || ''));
const packChecked = () => { try { return JSON.parse(localStorage.getItem(PACK_KEY) || '{}'); } catch { return {}; } };
/** 出發前清單那一列和完成數（沒有就 null） */
function prepStatus() {
  const rows = sheet('物品').rows;
  const buyCol = (rows[0] || []).findIndex((x) => x?.v === '須採購');
  const r = rows.findIndex((row) => isPrep(row?.[0]?.v));
  if (r < 0) return null;
  const items = rows[r].slice(1).filter((x, i) => x?.v && i + 1 !== buyCol).map((x) => x.v);
  const car = carPrepItem(items);
  if (car) items.push(car);
  const checked = packChecked();
  return { total: items.length, done: items.filter((v) => checked[v]).length };
}
/* 有租車（行程表交通寫了「租車」）：「出發前要辦」自動多一項駕照，不寫進試算表，勾選跟其他項一樣只記在這支手機。
 * 日本要台灣駕照正本＋日文譯本：台灣沒有加入日內瓦公約，台灣發的國際駕照日本不承認；其他國家用國際駕照（照 JoTrip 1df2b25） */
const tripHasCar = () => parsePlan().days.some((d) => carSpan(d));
function carPrepItem(prepItems) {
  const cc = tripCountry();
  if (!cc || cc === 'TW' || !tripHasCar()) return null;
  const jp = cc === 'JP';
  if (prepItems.some((v) => (jp ? /日文譯本/ : /國際駕照/).test(v))) return null; // 清單自己寫了就不重複
  return jp ? '監理站辦日文譯本' : '監理站辦國際駕照';
}
/** 依目的地加一個「出發前要辦」分類（寫在 A 欄第一個空的列，跳過「須採購」那欄） */
function addPrep() {
  if (!ensureToken(addPrep)) return;
  const rows = sheet('物品').rows;
  const buyCol = (rows[0] || []).findIndex((x) => x?.v === '須採購');
  const [, items] = PREP[tripCountry()] || PREP._;
  const cols = { 1: { v: PREP_NAME } };
  let c = 1;
  for (const v of items) { c++; if (c - 1 === buyCol) c++; cols[c] = { v }; }
  const keys = Object.keys(cols).map(Number);
  insertNow([{ op: 'insert', sheet: '物品', startRow: 1, cols, checkCols: keys }]);
  render(); toast('已加入出發前檢查清單');
}

/* 建議行李跟自己寫的清單比對：寫法不一樣但算有了的（「日文譯本」＝駕照日文譯本、出發前要辦的「換日圓」＝當地貨幣） */
const PACK_ALIAS = { 當地貨幣: /日圓|日幣|現金/, 駕照日文譯本: /日文譯本/, 手機充電線: /充電線/, 腸胃藥: /胃藥/, '面紙／濕紙巾': /面紙|紙巾|衛生紙/ };
// 兩樣都要帶的：只有其中一樣時，建議另外那樣（「機票／電子機票」這種則是有一樣就好）
const PACK_BOTH = { 牙刷牙膏: ['牙刷', '牙膏'], '帽子／墨鏡': ['帽子', '墨鏡'], '毛帽／圍巾': ['毛帽', '圍巾'] };
/** 依目的地和季節補上建議行李（清單在 packlist.js，跟 JoTrip 同一份）：只列清單裡還沒有的，勾選要補哪些 */
async function suggestPack() {
  // 防止連按：送出後到畫面更新前再按，不會重複補
  if (suggestPack.busy || !ensureToken(suggestPack)) return;
  suggestPack.busy = true;
  let sent = false;
  try { sent = await suggestPackRun(); } finally { setTimeout(() => { suggestPack.busy = false; }, sent ? 15000 : 0); }
}
async function suggestPackRun() {
  let mod;
  try { mod = await import('./packlist.js'); } catch { return toast('建議清單載入失敗，請檢查網路'), false; }
  const { packList, packKey, seasonOf } = mod;
  const cc = tripCountry(), days = parsePlan().days, start = days[0]?.date ? isoDate(days[0].date) : '';
  const parts = (v) => [packKey(v), ...packKey(v).split(/[／/]/)].filter(Boolean);
  // 還沒有的建議物品（用目前的清單算；分類名稱也算，有「保養品」這一類就不用再補保養品）。k 是建議清單裡原本的名字
  const missing = () => {
    const texts = sheet('物品').rows.flatMap((row) => (row || []).map((x) => packKey(x?.v))).filter(Boolean);
    const have = new Set(texts.flatMap(parts));
    const out = [];
    for (const [cat, ...items] of packList({ cc, start, days: days.length })) for (const v of items) {
      const k = packKey(v), both = PACK_BOTH[k];
      if (both) {
        const need = have.has(k) ? [] : both.filter((x) => !have.has(x));
        if (need.length) out.push({ cat, k, v: need.length === both.length ? v : need[0] });
      } else if (!parts(v).some((p) => have.has(p)) && !texts.some((t) => PACK_ALIAS[k]?.test(t))) out.push({ cat, k, v });
    }
    return out;
  };
  const picks = missing().map((p) => ({ ...p, on: true }));
  if (!picks.length) return toast('建議的東西都已經在清單裡了 👍'), false;
  const season = { cold: '冬天', hot: '夏天', mild: '春秋' }[seasonOf(cc, start)];
  const [country] = PREP[cc] || PREP._;
  const boxes = picks.map((p) => h('input', { type: 'checkbox', checked: true, onchange: (e) => { p.on = e.target.checked; sync(); } }));
  const all = h('button', { type: 'button', class: 'link', onclick: () => { const on = !picks.every((p) => p.on); picks.forEach((p, i) => { p.on = boxes[i].checked = on; }); sync(); } });
  const sync = () => { all.textContent = picks.every((p) => p.on) ? '全部取消' : '全選'; };
  sync();
  const body = h('div', null, all, h('div', { class: 'pack-picks' }, picks.map((p, i) => h('label', { class: 'check' }, boxes[i], p.v))));
  if (!(await askOk('補上建議的行李？', { text: `依${country || '目的地'}、${season}，清單裡還沒有這些。不用帶的取消勾選：`, body, ok: '補上' }))) return false;
  const on = new Set(picks.filter((p) => p.on).map((p) => p.k));
  if (!on.size) return toast('沒有勾選，清單沒有改'), false;
  // 對話框開著的時候清單可能更新過：重新比對，別人剛加的不重複，位置也用最新的算
  const chosen = missing().filter((p) => on.has(p.k));
  if (!chosen.length) return toast('這些剛剛已經有人加上了'), false;

  const rows = sheet('物品').rows;
  const buyCol = (rows[0] || []).findIndex((x) => x?.v === '須採購');
  const ops = [];
  for (const cat of new Set(chosen.map((p) => p.cat))) {
    const need = chosen.filter((p) => p.cat === cat).map((p) => p.v);
    // 分類名稱一樣的優先，再來是多一個字的（「藥品」→「藥品類」）
    const name = (row) => String(row?.[0]?.v || '').trim();
    let r = rows.findIndex((row) => name(row) === cat);
    if (r < 0) r = rows.findIndex((row) => name(row) === cat + '類');
    if (r >= 0) {
      // 接在這一類後面的空格（跳過「須採購」那欄）
      let c = 1;
      for (const v of need) { while (rows[r][c] || c === buyCol) c++; ops.push({ op: 'set', sheet: '物品', row: r + 1, col: c + 1, v, old: '' }); c++; }
    } else {
      const cols = { 1: { v: cat } };
      let c = 1;
      for (const v of need) { c++; if (c - 1 === buyCol) c++; cols[c] = { v }; }
      ops.push({ op: 'insert', sheet: '物品', startRow: 1, cols, checkCols: Object.keys(cols).map(Number) });
    }
  }
  queueOps(ops, { now: true, reload: true });
  toast(`補上 ${chosen.length} 樣行李中…`);
  return true;
}

function renderPack() {
  const S = '物品';
  const rows = sheet(S).rows;
  const checked = packChecked();
  // 第一列中「須採購」那一欄是另外一張清單
  const buyCol = (rows[0] || []).findIndex((x) => x?.v === '須採購');
  const cats = [];
  const buy = { name: '🛒 須採購', items: [], col: buyCol };
  rows.forEach((row, r) => {
    if (!row?.[0]) return;
    const items = [];
    for (let c = 1; c < row.length; c++) {
      if (c === buyCol) continue;
      if (row[c]) items.push(ref(S, r, c));
    }
    cats.push({ name: row[0].v, r, items, row });
  });
  if (buyCol >= 0) rows.forEach((row, r) => { if (r > 0 && row?.[buyCol]) buy.items.push(ref(S, r, buyCol)); });

  // 出發前要辦的事另外算，不算在「已打包」裡，卡片排最前面
  const prep = cats.find((c) => isPrep(c.name));
  if (prep) { cats.splice(cats.indexOf(prep), 1); cats.unshift(prep); }
  const all = cats.filter((c) => c !== prep).flatMap((c) => c.items).concat(buy.items);
  const done = all.filter((x) => checked[x.v]).length;
  const started = (() => { const d = parsePlan().days[0]?.date; if (!d) return false; const t = new Date(); t.setHours(0, 0, 0, 0); return d <= t; })();
  const [country] = PREP[tripCountry()] || PREP._;
  const item = (x, i, list) => {
    const li = h('li', null,
    state.edit
      ? [field(x, { noLink: true }), h('button', { class: 'del', title: '刪除', 'aria-label': `刪除「${x.v}」`, onclick: () => deleteItemUndo(x, x.v) }, '✕')]
      : h('label', { class: 'check' + (checked[x.v] ? ' done' : '') },
        h('input', { type: 'checkbox', checked: !!checked[x.v], onchange: (e) => { checked[x.v] = e.target.checked; localStorage.setItem(PACK_KEY, JSON.stringify(checked)); render(); } }),
        x.v));
    // 長按拖曳調整順序（寫回試算表）
    if (!state.edit) holdSort(li, { ignore: 'input', onReorder: (from, to) => moveItem(list, from, to) });
    return li;
  };
  const nextEmpty = (row, skip) => { let c = 1; while (row[c] || c === skip) c++; return c; };
  // 有租車：出發前要辦自動多一項駕照（carPrepItem），打勾一樣記在這支手機
  const carItem = prep && !state.edit ? carPrepItem(prep.items.map((x) => x.v)) : null;
  const autoLi = (v) => h('li', { class: 'auto-item' }, h('label', { class: 'check' + (checked[v] ? ' done' : '') },
    h('input', { type: 'checkbox', checked: !!checked[v], onchange: (e) => { checked[v] = e.target.checked; localStorage.setItem(PACK_KEY, JSON.stringify(checked)); render(); } }),
    v, h('small', { class: 'muted' }, ' 🚗 有租車')));
  // 去日本又有租車，清單卻寫了「國際駕照」：提醒它在日本不能用
  const intl = tripCountry() === 'JP' && tripHasCar() ? cats.flatMap((c) => c.items).find((x) => /國際駕照/.test(x.v)) : null;
  const carTip = intl && !state.edit ? h('section', { class: 'card car-prep' },
    h('p', { class: 'warn' }, `⚠️ 清單裡的「${intl.v}」在日本不能用：台灣沒有加入日內瓦公約，台灣發的國際駕照日本不承認，要到監理站辦日文譯本，開車時跟駕照正本、護照一起帶著。`)) : null;
  const to = (key) => () => jumpTo(document.querySelector(`[data-card="${CSS.escape(key)}"]`));
  const count = (items) => (state.edit ? '' : ` ${items.filter((x) => checked[x.v]).length}/${items.length}`);
  return [
    miniBar(`🧳 已打包 ${done} / ${all.length}`, '跳到', [...cats.map((c) => [c.name + count(c.items), to('cat:' + c.name)]), buyCol >= 0 && [buy.name + count(buy.items), to('buy')]]),
    h('section', { class: 'card' },
      h('div', { class: 'progress-head' }, h('b', null, `已打包 ${done} / ${all.length}`),
        done ? h('button', { class: 'link', onclick: () => { localStorage.removeItem(PACK_KEY); render(); } }, '全部重置') : null),
      h('div', { class: 'progress' }, h('div', { style: `width:${all.length ? (done / all.length) * 100 : 0}%` })),
      h('small', { class: 'muted' }, '勾選只存在這支手機上，不會改到試算表。')),
    h('div', { class: 'pack-grid' },
      carTip,
      !prep && !started ? h('button', { class: 'add-sec prep-add', onclick: addPrep }, `＋ 加入出發前檢查清單${country ? `（${country}）` : ''}`, h('small', null, 'eSIM、入境登記、換錢、保險…')) : null,
      sortCards('pack', [...cats.map((c) => sortCard('pack', 'cat:' + c.name, savingCard(ref(S, c.r, 0), h('section', { class: 'card' + (c === prep ? ' prep-card' : '') }, h('h2', null, state.edit ? packCatInput(c, cats) : c.name, c.row[0].tmp ? savingTag() : null,
          c === prep && !state.edit ? h('small', { class: 'muted' }, ` ${c.items.filter((x) => checked[x.v]).length + (carItem && checked[carItem] ? 1 : 0)} / ${c.items.length + (carItem ? 1 : 0)}`) : null),
        h('ul', { class: 'checklist' }, c.items.map(item), c === prep && carItem ? autoLi(carItem) : null),
        addItemForm('pack:' + c.name, (v) => {
          if (!ensureToken()) return false;
          const col = nextEmpty(c.row, buyCol);
          queueOps([{ op: 'set', sheet: S, row: c.r + 1, col: col + 1, v, old: '' }], { now: true, reload: true });
          queue.what = '已新增'; setSaveState('儲存中…');
          setLocal(S, c.r, col, v);
        }, c === prep ? '新增要辦的事' : '新增物品'))))),
      buyCol >= 0 ? sortCard('pack', 'buy', h('section', { class: 'card' }, h('h2', null, buy.name), h('ul', { class: 'checklist' }, buy.items.map(item)),
        addItemForm('buy', (v) => {
          if (!ensureToken()) return false;
          queueOps([{ op: 'append', sheet: S, col: buyCol + 1, startRow: 2, v }], { now: true, reload: true });
          appendLocal(S, 1, buyCol, v);
        }, '新增要買的東西'))) : null]),
      !started ? h('button', { class: 'add-sec pack-suggest', onclick: suggestPack }, '✨ 依目的地和季節補上建議行李', h('small', null, '只列還沒有的，例如冬天的發熱衣、手套')) : null,
      h('button', { class: 'add-sec', onclick: async () => {
        if (!ensureToken()) return;
        const name = ((await askText('新增行李分類', { placeholder: '例如：滑雪裝備、3C' })) || '').trim();
        if (!name) return;
        if (cats.some((c) => c.name === name)) return toast(`已經有「${name}」這個分類`);
        // 寫在 A 欄第一個空的列（接在現有分類後面）
        insertNow([{ op: 'insert', sheet: S, startRow: 1, cols: { 1: { v: name } }, checkCols: [1] }]);
        render(); toast(`已新增分類「${name}」`);
        document.querySelector('.card.saving')?.scrollIntoView({ block: 'center' });
      } }, '＋ 新增分類')),
  ];
}

/** 編輯模式：改行李分類名稱（試算表 A 欄） */
function packCatInput(c, cats) {
  const rf = ref('物品', c.r, 0);
  const input = h('input', { class: 'in sec-name', 'aria-label': '分類名稱' });
  input.value = rf.v;
  input.addEventListener('change', () => {
    const v = input.value.trim();
    if (!v) { toast('分類名稱不能是空的'); input.value = rf.v; return; }
    if (v !== rf.v && cats.some((x) => x !== c && x.name === v)) { toast(`已經有「${v}」這個分類`); input.value = rf.v; return; }
    saveCell(rf, v);
  });
  return input;
}

/* ---------- 頁面：備註 ---------- */

function renderNotes() {
  const S = '備註';
  const rows = sheet(S).rows;
  const notes = rows.map((row, r) => ({ r, cells: (row || []).map((x, c) => x ? ref(S, r, c) : null).filter(Boolean) })).filter((x) => x.cells.length);
  const phrases = sheet('日常用語').rows;
  // r 是試算表的列（中間有空列也對得上）；第 4 欄是拼音
  const ph = phrases.map((row, r) => ({ row, r })).filter((x) => x.r > 0 && x.row?.some(Boolean));
  // 編輯模式每一則的 ✕：刪掉試算表那一列（第一個有字的格子拿來確認是同一列，列移動過就不會刪錯）
  const delRow = (name, r, what) => {
    return h('button', { class: 'del', title: `刪除這${what}`, 'aria-label': `刪除這${what}`, onclick: async () => {
      // 按的時候才看內容：剛改完字馬上刪也對得上
      const cells = sheet(name).rows[r] || [], c = cells.findIndex((x) => x?.v);
      if (c < 0) return toast('這一列已經是空的了');
      const old = cells[c].v, text = (name === S ? '' : val(name, r, 2)) || old, more = name === S && cells.filter((x) => x?.v).length > 1;
      if (!(await askOk(`刪除「${text.length > 40 ? text.slice(0, 40) + '…' : text}」？`, { ok: '刪除', danger: true, text: more ? '這一則的內容會整列一起刪掉。' : '' }))) return;
      if (!ensureToken()) return;
      deleteRowNow(name, r, c, old);
    } }, '✕');
  };
  const noteRow = (n) => {
    const li = h('li', state.edit ? { class: 'note-edit' } : null, n.cells.map((x) => {
      if (!state.edit && /^https?:\/\//.test(x.v)) return h('a', { href: x.l || x.v, target: '_blank', rel: 'noopener', class: 'f' }, '🔗 ' + shortUrl(x.v));
      return field(x, { multiline: true });
    }), state.edit ? delRow(S, n.r, '則') : null);
    // 長按拖曳調整順序（整列搬，寫回試算表）
    if (!state.edit) holdSort(li, { onReorder: (from, to) => moveRows(S, notes.map((x) => x.r), from, to) });
    return li;
  };
  // 閱讀時卡片右上角的「＋ 新增」；編輯模式的新增在卡片最下面
  const addBtn = (kind, what) => (state.edit ? null : h('button', { class: 'btn h2-add', 'aria-label': `新增${what}`, onclick: () => openAdd(kind) }, '＋ 新增'));
  const to = (key) => () => jumpTo(document.querySelector(`[data-card="${key}"]`));
  return [
    miniBar('📝 備註、日常用語、外觀', '跳到', [['備註', to('notes')], ['日常用語', to('phrases')], ['外觀', to('theme')], ['使用說明、列印', () => jumpTo(document.querySelector('.help-link'))]]),
    ...sortCards('notes', [sortCard('notes', 'notes', h('section', { class: 'card' }, h('h2', null, ico('memo'), '備註', addBtn('note', '備註')),
      notes.length ? h('ul', { class: 'notes' }, notes.map(noteRow)) : emptyHint('沒有備註'),
      state.edit ? addItemForm('note', (v, l) => { saveNote(v, l); }, '新增備註') : null)),
    sortCard('notes', 'phrases', h('section', { class: 'card' }, h('h2', null, ico('chat'), '日常用語', addBtn('phrase', '日常用語')),
      ph.length ? h('table', { class: 'phrases' }, h('tbody', null, ph.map(({ r }, i) => rowSaving('日常用語', r) ? markSaving(h('tr', null, h('td', { translate: 'no' }, val('日常用語', r, 0), h('div', null, savingTag())), h('td', null, val('日常用語', r, 1)), h('td', null, val('日常用語', r, 2)), state.edit ? h('td') : null)) : h('tr', state.edit ? { class: 'phrase-edit' } : { class: 'tap', onclick: (e) => { if (!e.target.closest('a') && !String(getSelection())) openPhraseCard(ph.map((x) => x.r), i); } },
        h('td', { translate: 'no' }, field(ref('日常用語', r, 0), { noLink: true, placeholder: '日文' }),
          state.edit ? h('div', { class: 'phrase-roman-edit' }, field(ref('日常用語', r, 3), { noLink: true, placeholder: '拼音' }))
            : cell('日常用語', r, 3)?.v ? h('small', { class: 'phrase-roman' }, cell('日常用語', r, 3).v) : null),
        [1, 2].map((c) => h('td', null, field(ref('日常用語', r, c), { noLink: true, placeholder: ['', '英文', '中文'][c] }))),
        state.edit ? h('td', { class: 'phrase-del' }, delRow('日常用語', r, '句')) : null)))) : emptyHint('試算表的「日常用語」分頁還是空的。'),
      ph.length && !state.edit ? h('button', { class: 'link phrase-more', onclick: () => openPhraseCard(ph.map((x) => x.r), 0) }, '🃏 用單字卡看', h('small', null, '（點句子也可以打開）')) : null,
      !ph.length ? h('button', { class: 'add-sec phrase-add', onclick: suggestPhrases }, '＋ 帶入日文常用語', h('small', null, '打招呼、點餐、結帳、廁所、給司機看的地址…'))
        : state.edit ? h('button', { class: 'link phrase-more', onclick: suggestPhrases }, '✨ 補上常用語／拼音') : null,
      state.edit ? addPhraseForm() : null)), sortCard('notes', 'theme', themeCard())]),
    h('a', { class: 'help-link', href: 'help.html' }, ico('chat'), '使用說明：記帳、導航、給司機看 →'),
    footTools(),
  ];
}
/* 唸日常用語：用手機、電腦內建的語音（speechSynthesis），不用另外的服務。這段和下面的單字卡照 JoTrip 350c78b、86b2b69 */
const SPEAK_LANG = { 日文: 'ja-JP', 韓文: 'ko-KR', 泰文: 'th-TH', 越南文: 'vi-VN', 法文: 'fr-FR', 德文: 'de-DE', 西班牙文: 'es-ES', 義大利文: 'it-IT', 廣東話: 'zh-HK', 英文: 'en-US' };
/** 這句是什麼語言（回傳「日文」這種名稱）：有特別文字的看文字，其他看第 1 列的標題；認不出來是空白 */
function phraseLang(text) {
  if (/[\u3040-\u30ff]/.test(text)) return '日文';
  if (/[\uac00-\ud7af]/.test(text)) return '韓文';
  if (/[\u0e00-\u0e7f]/.test(text)) return '泰文';
  const head = val('日常用語', 0, 0).trim();
  return SPEAK_LANG[head] ? head : '';
}
/** done(原因)：唸完、中斷或唸不出來時呼叫，唸不出來才有原因 */
function speak(text, name, done) {
  const S = window.speechSynthesis, want = SPEAK_LANG[name], norm = (l) => String(l).replace('_', '-').toLowerCase(); // Android 是 ja_JP
  const all = S.getVoices().map((v) => v.lang);
  const fit = all.filter((l) => (want === 'zh-HK' ? /^(zh-hk|yue)/ : new RegExp('^' + want.slice(0, 2) + '\\b')).test(norm(l)));
  const none = `這支裝置沒有${name}語音，可以到系統設定的文字轉語音下載`;
  if (all.length && !fit.length) return done(none); // 清單是空的可能只是還沒載入，照樣試
  const u = speak.now = new SpeechSynthesisUtterance(text.replace(/ครับ\/(ค่ะ|คะ)/g, 'ครับ')); // 泰文的男／女語尾只唸一種；留著 u，不然 Chrome 可能不會通知唸完
  u.lang = fit.find((l) => norm(l) === want.toLowerCase()) || fit[0] || want;
  u.rate = 0.85;
  u.onend = () => done();
  u.onerror = (e) => done(['interrupted', 'canceled'].includes(e.error) ? '' : /unavailable/.test(e.error) ? none : '唸不出來，請再試一次');
  S.cancel(); S.speak(u);
}

/* 喇叭：.w1 .w2 是聲波，唸的時候會動（styles.css 的 .pcard-say.on） */
const SPEAKER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 9.5v5h3.2l4.8 4V5.5l-4.8 4z" fill="currentColor"/><path class="w1" d="M15 9.3a4 4 0 0 1 0 5.4"/><path class="w2" d="M17.8 6.5a8 8 0 0 1 0 11"/></svg>';

/** 日常用語的單字卡：一次一句大字，給店員看或照著唸；左右滑、← → 鍵換句子。list：日常用語分頁的列 */
function openPhraseCard(list, at) {
  const cards = list.map((r) => [0, 3, 1, 2].map((c) => val('日常用語', r, c))); // 當地語言、拼音、英文、中文
  const before = document.activeElement;
  let i = at;
  const body = h('div', { class: 'pcard-body', 'aria-live': 'polite' }), count = h('span', { class: 'pcard-count' });
  let talking = 0; // 正在唸的是第幾次（0 是沒在唸）；換句子後，上一句晚到的「唸完」不算
  const sayBtn = window.speechSynthesis && window.SpeechSynthesisUtterance ? h('button', { type: 'button', class: 'btn primary-btn pcard-say', html: SPEAKER, onclick: () => {
    if (talking) return hush();
    const [local, , en] = cards[i], text = local || en, me = talking = ++openPhraseCard.n;
    sayMsg.hidden = true;
    speak(text, local ? phraseLang(local) : '英文', (bad) => {
      if (talking !== me) return;
      talking = 0; sayLabel();
      if (bad) { sayMsg.textContent = '⚠️ ' + bad; sayMsg.hidden = false; }
    });
    sayLabel();
  } }) : null;
  const sayMsg = h('p', { class: 'pcard-msg', role: 'alert', hidden: true }); // 寫在卡片裡：toast 會被卡片蓋住
  const sayLabel = () => { if (!sayBtn) return; sayBtn.classList.toggle('on', !!talking); sayBtn.title = talking ? '停止' : '唸出來'; sayBtn.setAttribute('aria-label', sayBtn.title); };
  const hush = () => { if (talking) { talking = 0; window.speechSynthesis.cancel(); } sayLabel(); };
  if (sayBtn) window.speechSynthesis.getVoices(); // 先叫瀏覽器載入語音清單
  const show = () => {
    hush(); sayMsg.hidden = true;
    const [local, roman, en, zh] = cards[i];
    if (sayBtn) sayBtn.hidden = !(local ? phraseLang(local) : en); // 只有中文、或認不出是什麼語言，就不唸
    const big = local || en || zh; // 不認得的國家沒有當地語言，先用英文
    body.replaceChildren(...[
      h('p', { class: 'pcard-big' + (big.length > 24 ? ' long' : ''), translate: 'no' }, big),
      roman ? h('p', { class: 'pcard-roman', translate: 'no' }, roman) : null,
      zh && zh !== big ? h('p', { class: 'pcard-zh' }, zh) : null,
      en && en !== big ? h('p', { class: 'pcard-en', translate: 'no' }, en) : null].filter(Boolean));
    count.textContent = `${i + 1} / ${cards.length}`;
  };
  const go = (d) => { i = (i + d + cards.length) % cards.length; show(); };
  const close = () => { hush(); wrap.remove(); document.removeEventListener('keydown', key); if (before?.isConnected) before.focus(); };
  const key = (e) => { if (e.key === 'Escape') close(); else if (e.key === 'ArrowLeft') go(-1); else if (e.key === 'ArrowRight') go(1); };
  const next = h('button', { type: 'button', class: 'btn primary-btn', onclick: () => go(1) }, '下一句 →');
  const box = h('div', { class: 'ui-dialog-box pcard' },
    h('div', { class: 'sheet-head' }, count, h('button', { type: 'button', class: 'icon-close', onclick: () => close(), 'aria-label': '關閉' }, '✕')),
    body, sayBtn, sayMsg,
    cards.length > 1 ? h('div', { class: 'pcard-btns' }, h('button', { type: 'button', class: 'btn', onclick: () => go(-1) }, '← 上一句'), next) : null);
  const wrap = h('div', { class: 'ui-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': '日常用語單字卡' }, box);
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  let from = null; // 左右滑換句子；兩指縮放不算
  box.addEventListener('touchstart', (e) => { from = e.touches.length === 1 ? e.touches[0] : null; }, { passive: true });
  box.addEventListener('touchend', (e) => {
    if (!from || cards.length < 2) return;
    const dx = e.changedTouches[0].clientX - from.clientX, dy = e.changedTouches[0].clientY - from.clientY;
    from = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
  });
  show();
  document.body.append(wrap);
  document.addEventListener('keydown', key);
  (cards.length > 1 ? next : box.querySelector('.icon-close')).focus();
}
openPhraseCard.n = 0;

/* 「更多」頁最下面一排：列印、更改編輯密碼、Google 試算表。
 * 試算表的按鈕（照 JoTrip b70b19a）：北海道的試算表 ID 本來就寫在 config.js（公開、只能檢視），
 * 不用像 JoTrip 跟 WebApi.gs 要網址；只給這支手機輸入過編輯密碼的人看，一般看行程的人用不到 */
function footTools() {
  let token = '';
  try { token = localStorage.getItem(TOKEN_KEY) || ''; } catch {}
  const tool = (tag, icon, label, attrs) => h(tag, { class: 'help-link foot-tool', ...attrs }, h('span', { class: 'foot-ico', 'aria-hidden': 'true' }, icon), label);
  const list = [
    window.openPrint ? tool('button', '🖨️', '列印 / 存 PDF', { onclick: () => window.openPrint() }) : null,
    token && state.data?.pw ? tool('button', '🔑', '更改編輯密碼', { onclick: changePassword }) : null,
    token && CFG.SHEET_ID ? tool('a', '📊', 'Google 試算表', { href: `https://docs.google.com/spreadsheets/d/${encodeURIComponent(CFG.SHEET_ID)}/edit`, target: '_blank', rel: 'noopener' }) : null,
  ].filter(Boolean);
  return list.length ? h('div', { class: 'foot-tools' + (list.length === 1 ? ' one' : '') }, list) : null;
}

/** 換編輯密碼（照 JoTrip；要現在的密碼，WebApi.gs 的 password_）。WebApi.gs 還沒更新的話，讀取的資料沒有 pw，按鈕不會出現 */
async function changePassword() {
  const inp = (label, hint) => {
    const el = h('input', { class: 'in', type: 'password', autocomplete: 'off' });
    return { el, row: h('label', { class: 'ui-field' }, h('span', null, label, hint ? h('small', null, hint) : null), el) };
  };
  const old = inp('現在的密碼'), pw = inp('新密碼', '8～40 個字'), again = inp('再輸入一次新密碼');
  const body = h('div', { class: 'ui-fields' }, old.row, pw.row, again.row);
  let msg = '換了之後，朋友下次記帳或修改時要輸入新密碼。', focus = old.el;
  for (;;) {
    const ask = askOk('更改編輯密碼', { text: msg, body, ok: '更改' });
    focus.focus();
    if (!(await ask)) return;
    const o = old.el.value.trim(), p = pw.el.value.trim();
    if (!o) { msg = '⚠️ 請輸入現在的密碼'; focus = old.el; continue; }
    if (p.length < 8 || p.length > 40) { msg = '⚠️ 新密碼要 8～40 個字'; focus = pw.el; continue; }
    if (p !== again.el.value.trim()) { msg = '⚠️ 兩次輸入的新密碼不一樣'; focus = again.el; continue; }
    toast('更改中…');
    let j;
    try {
      const res = await fetch(CFG.APPS_SCRIPT_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ token: o, action: 'password', password: p }) });
      j = await res.json();
    } catch (e) { return toast('不確定有沒有改成功，下次記帳時先試新密碼（' + e.message + '）', 6000); }
    if (j.changed) {
      localStorage.setItem(TOKEN_KEY, p);
      return toast('✅ 編輯密碼改好了，記得告訴朋友', 4000);
    }
    if (j.auth === false) { msg = '⚠️ ' + (/錯誤/.test(j.error) ? '現在的密碼不對，沒有更改' : j.error); focus = old.el; continue; }
    return toast(j.error || '更改失敗', 4000);
  }
}

/** 依目的地帶入常用的日常用語（句子在 phrases.js，跟 TripKit 同一份）：只補還沒有的（用中文那欄比對） */
async function suggestPhrases() {
  // 防止連按：送出後到畫面更新前（Google 試算表版可能要好幾秒）再按不會重複帶入
  if (suggestPhrases.busy || !ensureToken(suggestPhrases)) return;
  suggestPhrases.busy = true;
  let sent = false;
  try { sent = await suggestPhrasesRun(); } finally { setTimeout(() => { suggestPhrases.busy = false; }, sent ? 15000 : 0); }
}
async function suggestPhrasesRun() {
  let mod;
  try { mod = await import('./phrases.js'); } catch { return toast('常用語載入失敗，請檢查網路'), false; }
  const P = mod.phraseList(tripCountry());
  if (!P) return toast('目的地講中文，不用帶日常用語 😄'), false;
  const S = '日常用語';
  const rows = sheet(S).rows;
  const have = new Set(rows.slice(1).map((r) => mod.phraseKey(r?.[2]?.v)).filter(Boolean));
  const need = P[1].filter((r) => !have.has(mod.phraseKey(r[2])));
  // 完全一樣的重複句子（當地語言、英文、中文都一樣）：留第一句，其他刪掉
  const seen = new Set(), dups = [];
  rows.forEach((row, r) => {
    const cells = [0, 1, 2].map((c) => String(row?.[c]?.v || '').trim());
    const k = JSON.stringify(cells);
    if (!r || !cells.some(Boolean)) return;
    if (seen.has(k)) dups.push({ r, old: row?.[0]?.v || '', zh: row?.[2]?.v || '' }); else seen.add(k);
  });
  const isDup = new Set(dups.map((x) => x.r));
  // 已經有的句子：當地語言一字不差、拼音那欄空著，就補上拼音
  const fill = P[0].length > 3 ? rows.map((row, r) => {
    if (!r || isDup.has(r) || row?.[3]?.v) return null;
    const m = P[1].find((p) => p[0] === String(row?.[0]?.v || '').trim());
    return m?.[3] ? { r, v: m[3], zh: m[2] } : null;
  }).filter(Boolean) : [];
  if (!need.length && !fill.length && !dups.length) return toast('常用的句子和拼音都已經有了 👍'), false;
  const lang = P[0][0];
  const title = [need.length ? `帶入 ${need.length} 句${lang === '當地語言' ? '常用語' : lang + '常用語'}${P[0].length > 3 ? '（含拼音）' : ''}` : '',
    fill.length ? `補上 ${fill.length} 句拼音` : '', dups.length ? `刪掉 ${dups.length} 句重複的` : ''].filter(Boolean).join('，');
  if (!(await askOk(title + '？', {
    text: [need.length ? need.map((r) => r[2]).join('、') + (lang === '當地語言' ? '（先放英文，當地語言可以自己補）' : '') : '',
      fill.length ? '補拼音：' + fill.map((x) => x.zh).join('、') : '',
      dups.length ? '刪掉重複：' + dups.map((x) => x.zh).join('、') : ''].filter(Boolean).join('\n'), ok: '好' }))) return false;
  const ops = [];
  // 表頭：空的就寫上；原本是「當地語言」而現在知道是哪種語言，就改成那種語言
  P[0].forEach((v, c) => {
    const cur = rows[0]?.[c]?.v || '';
    if (v && (!cur || (c === 0 && cur === '當地語言' && v !== cur))) ops.push({ op: 'set', sheet: S, row: 1, col: c + 1, v, old: cur });
  });
  for (const r of need) {
    const cols = {};
    r.forEach((v, i) => { if (v) cols[i + 1] = { v }; });
    ops.push({ op: 'insert', sheet: S, startRow: 2, cols, checkCols: [1, 2, 3] });
  }
  fill.forEach((x) => ops.push({ op: 'set', sheet: S, row: x.r + 1, col: 4, v: x.v, old: '' }));
  // 重複的最後才刪，從下面往上刪，前面的列號才不會跑掉
  dups.sort((a, b) => b.r - a.r).forEach((x) => ops.push({ op: 'deleteRow', sheet: S, row: x.r + 1, col: 1, old: x.old }));
  queueOps(ops, { now: true, reload: true });
  toast(need.length ? `帶入 ${need.length} 句常用語中…` : fill.length ? `補上 ${fill.length} 句拼音中…` : `刪掉 ${dups.length} 句重複的中…`);
  return true;
}

/** 新增日常用語：只填中文按「✨ 自動帶入」，其他欄會翻好填上，看過再按新增（翻譯服務是 config.js 的 PHRASE_API，程式在 worker/） */
let phraseForm = null; // { key, el, all }：標題沒變就沿用同一個表單，打好的字、翻譯到一半都還在
function addPhraseForm() {
  const head = [0, 1, 2, 3].map((c) => val('日常用語', 0, c).trim());
  const english = head[0] === '英文'; // 講英文的國家：英文就是當地語言，第 2 欄空著
  const box = (c, p) => h('input', { class: 'in', placeholder: head[c] || p, 'aria-label': head[c] || p });
  const zh = box(2, '中文'), local = box(0, '當地語言'), en = english ? null : box(1, '英文'), roman = head[3] ? box(3, '拼音') : null; // 有「拼音」欄才多一格
  const all = [local, en, zh, roman], auto = new Map(); // auto：上次自動填的字，沒改過才會被新的蓋掉
  const cc = tripCountry();
  const canAuto = CFG.PHRASE_API && !['TW', 'CN'].includes(cc) && (SPEAK_LANG[head[0]] || cc);
  const key = JSON.stringify([head, !!canAuto]);
  if (phraseForm?.key === key) return phraseForm.el;
  const fill = async () => {
    const text = zh.value.trim();
    if (autoBtn.disabled) return;
    if (!text) { toast('請先填中文'); return zh.focus(); }
    autoBtn.disabled = true; autoBtn.textContent = '翻譯中…'; zh.readOnly = true;
    let j;
    try {
      j = await (await fetch(CFG.PHRASE_API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ zh: text, lang: head[0], cc }) })).json();
    } catch { j = { error: '連不上翻譯，請檢查網路，或自己填' }; }
    autoBtn.disabled = false; autoBtn.textContent = '✨ 自動帶入'; zh.readOnly = false;
    if (phraseForm?.el !== el) return; // 翻到一半關掉了
    if (!j.ok) return toast(j.error || '翻譯沒有成功，請再試一次，或自己填', 4000);
    for (const [el, v] of [[local, j.local], [en, j.en], [roman, j.roman]]) {
      if (!el || (el.value.trim() && el.value !== auto.get(el))) continue; // 自己填的不蓋掉
      el.value = v || ''; auto.set(el, el.value);
    }
    toast('翻好了，看一下再按「新增」');
  };
  const autoBtn = canAuto ? h('button', { type: 'button', class: 'btn', onclick: fill }, '✨ 自動帶入') : null;
  if (autoBtn) zh.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); fill(); } });
  const add = () => {
    if (autoBtn?.disabled) return;
    if (!all.some((x) => x?.value.trim())) { toast('請先填一句'); return zh.focus(); }
    if (!ensureToken(add)) return;
    const cols = {};
    all.forEach((x, c) => { if (x?.value.trim()) cols[c + 1] = { v: x.value.trim() }; });
    insertNow([{ op: 'insert', sheet: '日常用語', startRow: 2, cols, checkCols: [1, 2, 3] }]);
    all.forEach((x) => { if (x) x.value = ''; });
    auto.clear();
    document.activeElement?.blur?.(); // 游標還在輸入框的話，存好後畫面不會更新
    toast('已加到日常用語');
    if (state.addOpen === 'phrase') openAdd(null); else render();
  };
  phraseForm?.all.forEach((x, c) => { if (x?.value && all[c]) all[c].value = x.value; }); // 標題或國家剛載入完：字搬過來
  const el = h('div', { class: 'phrase-new' },
    h('div', { class: 'add-row' }, zh, autoBtn),
    h('div', { class: 'add-row phrase-out' }, local, roman, en),
    autoBtn ? h('small', { class: 'muted' }, '只填中文，按「✨ 自動帶入」就會用 AI 翻好其他欄。可能翻錯，請看過再新增；不要填個人資料。') : null,
    h('button', { type: 'button', class: 'primary', onclick: add }, '＋ 新增'));
  phraseForm = { key, el, all };
  return el;
}

/* ---------- 版面 ---------- */

/* ---------- 加到主畫面 ---------- */

let installEvt = null; // Android / 電腦版 Chrome 的安裝事件（按按鈕時跳出系統安裝視窗）
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; if (state.data) renderHeader(); });
window.addEventListener('appinstalled', () => { installEvt = null; if (state.data) renderHeader(); });
const UA = navigator.userAgent;
const isIOS = /iPhone|iPad|iPod/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(UA);
const inAppBrowser = /Line\/|FBAN|FBAV|Instagram|MicroMessenger/i.test(UA);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function installBtn() {
  if (isStandalone()) return null;
  if (!installEvt && !isIOS && !isAndroid) return null; // 電腦版只有能安裝時才顯示
  return h('button', { class: 'help-btn install-btn', onclick: install }, '📲 加到主畫面');
}

async function install() {
  if (installEvt) {
    // Android / 電腦版 Chrome：直接跳出系統安裝視窗；被瀏覽器拒絕就改顯示步驟說明
    try {
      await installEvt.prompt();
      await installEvt.userChoice.catch(() => null);
      installEvt = null;
      renderHeader();
      return;
    } catch { installEvt = null; }
  }
  let text;
  if (inAppBrowser) text = '這個 App 裡的瀏覽器不能加到主畫面。\n\n① 按右下角（或右上角）的「⋯」\n② 選「用預設瀏覽器開啟」\n③ 打開後再按一次「📲 加到主畫面」';
  else if (isIOS && /CriOS|FxiOS|EdgiOS/.test(UA)) text = '① 按網址列右邊的「分享」按鈕\n② 往下滑，選「加入主畫面」\n③ 按「新增」';
  else if (isIOS) text = '① 按畫面下方（或網址列旁）的「分享」按鈕 ⬆️\n② 往下滑，選「加入主畫面」➕\n③ 按右上角「新增」';
  else text = '① 按右上角的「⋮」\n② 選「加到主畫面」或「安裝應用程式」\n③ 按「新增」或「安裝」';
  await uiDialog({ title: '📲 加到主畫面', text: text + '\n\n之後從主畫面打開，用起來就像 App。', ok: '知道了', cancel: '' });
}

const helpBtn = () => h('a', { class: 'help-btn', href: 'help.html' }, '📖 使用說明');

function renderHeader() {
  const d = state.data;
  window.applyScene?.(d); // 依旅遊地點和季節換頁首場景
  const title = d.title || CFG.TITLE;
  // 標題裡的 ❄️、⛄ 換成插圖
  document.getElementById('title').replaceChildren(...title.split(/(❄️?|⛄️?)/u).filter(Boolean).map((t) => (/^❄/.test(t) ? ico('snow') : /^⛄/.test(t) ? ico('snowman') : t)));
  document.title = title;
  const { days } = parsePlan();
  const sub = document.getElementById('subtitle');
  if (days.length) {
    const first = days[0].date, last = days.at(-1).date;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const left = Math.round((first - today) / 864e5);
    const n = Math.round((today - first) / 864e5) + 1;
    const badge = left > 0 ? `倒數 ${left} 天` : n <= days.length ? `旅途第 ${n} 天` : '旅程結束，下次見 👋';
    // 日期一行；倒數和使用說明按鈕一起放在下一行
    // 日期範圍按鈕（點了看行程總覽）、倒數、使用說明排成一列，放不下會自動換行
    const range = h('button', { class: 'badge range-btn', title: '看行程總覽', onclick: () => {
      state.view = 'plan'; state.day = 'all'; history.replaceState(null, '', '#plan'); render(); window.scrollTo({ top: 0 });
    } }, ico('cal'), `${first.getFullYear()}/${md(first)} – ${md(last)}・${days.length} 天`);
    // 倒數按鈕：回首頁（記帳）最上面的今天卡片
    const count = h('button', { class: 'badge range-btn', title: '看今天卡片', onclick: () => {
      state.view = 'money'; history.replaceState(null, '', '#money'); render(); window.scrollTo({ top: 0, behavior: 'smooth' });
    } }, left > 0 ? ico('plane') : null, badge);
    sub.replaceChildren(h('span', { class: 'sub-row' }, range, count, helpBtn(), installBtn()));
  } else sub.replaceChildren(h('span', { class: 'sub-row' }, helpBtn(), installBtn()));
  const st = document.getElementById('status');
  const t = new Date(d.source === 'live' && state.syncedAt ? state.syncedAt : d.updated);
  const when = isNaN(t) ? '' : `${t.getMonth() + 1}/${t.getDate()} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
  st.textContent = d.source === 'live' ? `● 即時同步 ${when}` : `○ 快照 ${when}`;
  st.className = 'status ' + (d.source === 'live' ? 'live' : '');
  st.title = d.source === 'live' ? '直接讀取 Google 試算表' : 'GitHub Actions 定時從試算表產生的快照';
}

function render() {
  if (!state.data) return;
  renderHeader();
  applyTheme();
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
  const views = { plan: renderPlan, places: renderPlaces, money: renderMoney, pack: renderPack, notes: renderNotes };
  const fn = views[state.view] || renderMoney;
  const y = window.scrollY;
  state.afterRender = [];
  document.getElementById('app').replaceChildren(...[fn(), addFab(), addSheet(), state.driver ? driverOverlay() : null].flat(Infinity).filter(Boolean));
  themePop(document.getElementById('app'));
  window.scrollTo(0, y);
  state.afterRender.splice(0).forEach((fn) => fn());
  FILTERS.sync();
}

/* ---------- 啟動 ---------- */

document.getElementById('tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) goTab(b.dataset.view);
});
const tabY = {}; // 每個分頁滑到哪裡（關掉網頁就重來）
function goTab(view) {
  const same = view === state.view; // 再點一次目前的分頁：回到最上面
  tabY[state.view] = window.scrollY;
  state.view = view;
  if (state.expenseOpen || state.addPlace || state.driver || state.addOpen) { state.expenseOpen = false; state.addPlace = null; state.driver = null; state.addOpen = null; document.body.classList.remove('sheet-open'); }
  history.replaceState(null, '', '#' + state.view);
  render();
  window.scrollTo(0, same ? 0 : tabY[view] || 0);
}
/* 手機左右滑換分頁：往左滑到下一頁，往右滑回上一頁。
 * 自己會左右滑的東西（行程項目的打勾／刪除、日期列、地圖、表格）、輸入框、彈出的表單和編輯模式都不算；螢幕邊緣留給手機的返回手勢 */
(() => {
  const app = document.getElementById('app'), EDGE = 24;
  const SKIP = 'input, textarea, select, .swipe-row, .leaflet-container, .day-map, .sheet-backdrop, .driver, .filter-mini-wrap';
  let s = null;
  const shift = (x) => app.style.setProperty('--sx', x + 'px');
  const settle = () => { app.classList.add('sliding'); shift(0); clearTimeout(settle._t); settle._t = setTimeout(() => app.classList.remove('sliding', 'swiping-tab'), 240); };
  const canScrollX = (el) => { for (; el && el !== app; el = el.parentElement) if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true; return false; };
  const cancel = () => { if (s?.lock) settle(); s = null; };
  app.addEventListener('touchstart', (e) => {
    if (e.touches.length > 1) return cancel();
    if (app.classList.contains('swiping-tab')) settle(); // 上次滑到一半畫面剛好重畫，沒收到放開
    const t = e.touches[0];
    if (state.edit || t.clientX < EDGE || t.clientX > innerWidth - EDGE || (window.visualViewport?.scale || 1) > 1.05 || document.body.classList.contains('typing')
      || document.body.classList.contains('sheet-open') || e.target.closest(SKIP) || canScrollX(e.target)) return (s = null);
    s = { x: t.clientX, y: t.clientY, t: e.timeStamp, dx: 0, lock: false };
    // 滑到一半畫面剛好重畫（例如自動更新）：手指按著的東西已經不在頁面上，後面的觸控只會送到它那裡，要轉接過來（照 JoTrip 1fcbec8）
    const el = e.target, on = { touchmove: move, touchend: end, touchcancel: cancel };
    const relay = (ev) => {
      if (!app.contains(el)) on[ev.type](ev);
      if (ev.type !== 'touchmove') for (const k in on) el.removeEventListener(k, relay);
    };
    for (const k in on) el.addEventListener(k, relay, { passive: false });
  }, { passive: true });
  const move = (e) => {
    if (!s) return;
    const t = e.touches[0], dx = t.clientX - s.x, dy = t.clientY - s.y;
    if (!s.lock) {
      if (Math.abs(dy) > 10 && Math.abs(dy) * 1.8 > Math.abs(dx) || document.querySelector('.lifted')) return (s = null); // 在上下捲動，或長按拖卡片
      if (Math.abs(dx) < 14 || Math.abs(dx) < Math.abs(dy) * 1.8) return;
      if (!e.cancelable) return (s = null);
      s.lock = true;
      app.classList.remove('sliding'); app.classList.add('swiping-tab');
    }
    if (e.cancelable) e.preventDefault(); // 換頁時不要同時上下捲
    s.dx = dx;
    shift(Math.round(nextTab(dx) ? dx * 0.6 : dx * 0.15)); // 第一頁、最後一頁再滑：只動一點點
  };
  const nextTab = (dx) => {
    const all = [...document.querySelectorAll('#tabs button')].map((b) => b.dataset.view);
    return all[all.indexOf(state.view) + (dx < 0 ? 1 : -1)];
  };
  const end = (e) => {
    if (!s?.lock) return (s = null);
    const { dx, t } = s, to = nextTab(dx), fast = Math.abs(dx) / Math.max(1, e.timeStamp - t) > 0.5;
    s = null;
    if (!to || Math.abs(dx) < (fast ? 40 : 90)) return settle();
    goTab(to);
    shift(dx < 0 ? 70 : -70); // 新的一頁從滑過來的那一邊進來
    void app.offsetWidth;
    settle();
  };
  app.addEventListener('touchmove', move, { passive: false });
  app.addEventListener('touchend', end);
  app.addEventListener('touchcancel', cancel);
})();
document.getElementById('editBtn').addEventListener('click', () => setEdit(!state.edit));
document.getElementById('editDone').addEventListener('click', () => setEdit(false));
document.getElementById('refreshBtn').addEventListener('click', () => {
  if (queuePending() || queue.busy) return toast('還在儲存，存好後畫面會自動更新');
  load._last = Date.now();
  const btn = document.getElementById('refreshBtn');
  btn.classList.add('spinning');
  Promise.resolve(load(true)).catch(() => {}).finally(() => setTimeout(() => btn.classList.remove('spinning'), 400));
});
// 捲過封面後，右上角按鈕改成頂端細條（樣式在 styles.css）；往下捲時細條和右下角新增按鈕藏起來，往上捲或捲到底就出現
(() => {
  const hero = document.querySelector('.hero');
  let lastY = window.scrollY;
  const onScroll = () => {
    const y = window.scrollY;
    const past = !!hero && y > hero.offsetTop + hero.offsetHeight - 60;
    document.body.classList.toggle('scrolled', past);
    if (!past) document.body.classList.remove('bar-hide');
    else if (Math.abs(y - lastY) > 8) document.body.classList.toggle('bar-hide', y > lastY);
    if (!past || Math.abs(y - lastY) > 8) lastY = y;
    if (y + window.innerHeight >= document.documentElement.scrollHeight - 8) document.body.classList.remove('bar-hide');
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
})();
window.addEventListener('beforeunload', (e) => { if (queuePending() || queue.busy) { e.preventDefault(); e.returnValue = ''; } });
// iPhone 關掉 App 不會觸發 beforeunload：切到背景時先把還沒存的記在手機裡（下次打開補送），也試著馬上送
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && queuePending()) { persistQueue(); clearTimeout(queue.timer); flush(); } });
// 自動更新：畫面開著時每隔 REFRESH_MINUTES 分鐘抓一次；切回這個分頁時超過 1 分鐘也會抓。
// 編輯中、還有修改沒存完、或網頁在背景時都不抓。
function autoRefresh(minMs) {
  if (document.visibilityState !== 'visible' || state.edit || state.expenseOpen || state.addPlace || state.addOpen || state.driver || queuePending() || queue.busy || !state.data) return;
  if (Date.now() - (load._last || 0) < minMs) return;
  load._last = Date.now();
  load(true, true, true).catch(() => {});
  loadFx(); // 匯率超過 6 小時才會真的重抓
}
const REFRESH_MS = Math.max(1, Number(CFG.REFRESH_MINUTES) || 3) * 60000;
setInterval(() => autoRefresh(REFRESH_MS), 20000);
document.addEventListener('visibilitychange', () => autoRefresh(60000));

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
// 分頁列和頁首的插圖
if (window.ICONS) {
  const TAB_ICONS = { money: 'piggy', plan: 'cal', places: 'onigiri', pack: 'suitcase', notes: 'memo' };
  document.querySelectorAll('#tabs [data-view] .ti').forEach((el) => { el.innerHTML = ICONS[TAB_ICONS[el.parentElement.dataset.view]] || ''; });
}
// 頁首場景：先用上次存的資料，載入後 renderHeader 會再依行程更新
try { window.applyScene?.(JSON.parse(localStorage.getItem(CACHE_KEY) || 'null')); } catch { window.applyScene?.(null); }
applyTheme(); // 主題：先用這支手機上次的，資料載入後再依旅行設定更新
load._last = Date.now();
Promise.resolve(load(false)).finally(restoreQueue);
loadFx();
