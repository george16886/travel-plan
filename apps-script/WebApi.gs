/**
 * 旅遊行程網頁的 Google 試算表 API。
 *
 * 部署方式（只需做一次）：
 *  1. 打開試算表 → 擴充功能 → Apps Script，左側「檔案」旁的 ＋ → 指令碼，命名為 WebApi，
 *     把這個檔案的內容整份貼上，儲存。
 *     ※ 不要覆蓋原本的 Code.gs：行程表裡的 =GOOGLEMAPS_DURATION() 公式要靠它。
 *       兩個檔案的函式名稱不重複，可以放在同一個專案裡。
 *  2. 左側「專案設定」(齒輪) → 指令碼屬性 → 新增屬性
 *       EDIT_TOKEN = 你自己想的編輯密碼
 *  3. 右上「部署」→ 新增部署作業 → 類型選「網頁應用程式」
 *       執行身分：我
 *       誰可以存取：所有人
 *     按「部署」，授權後複製「網頁應用程式網址」(…/exec)。
 *  4. 把網址填進 repo 的 config.js 的 APPS_SCRIPT_URL。
 *
 * 之後如果修改了這段程式碼，要用「部署 → 管理部署作業 → 編輯 → 版本：新版本」才會生效，
 * 網址不會變。
 */

// 網頁會讀取的分頁
var SHEETS = ['行程表', '記帳', '吃', '景點', '物品', '日常用語', '備註'];
// 有的話也一起讀：「設定」分頁（整趟旅行的設定，例如網頁主題）。沒有這個分頁時，網頁第一次存設定會自動建立
var EXTRA_SHEETS = ['設定'];
// 「設定」分頁能改的項目和可以填的值
var SETTINGS = { '主題': ['', '經典', '繪本風', '像素風', '素描風', '手繪風', '梵谷風'] };

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.geocode) {
    var qs;
    try { qs = JSON.parse(p.geocode); } catch (err) { return json_({ geo: {} }); }
    return json_({ geo: geocode_(Array.isArray(qs) ? qs : []) });
  }
  var out = readAll_(p.sheets ? String(p.sheets).split(',') : null); // ?sheets=記帳,設定：只讀這幾個分頁，比較快（jotrip-mcp 用的）
  out.kit = 4; // 2：地理編碼看得懂 Google 地圖連結（網頁看到這個才會用連結查座標）；3：有「設定」分頁（整趟旅行的主題）；4：可以在網頁上新增、刪除住宿和交通（setStay）
  out.pw = 1; // 可以在網頁上換編輯密碼（password_）。kit 的數字跟 JoTrip 共用，JoTrip 的 5、6 這裡沒有，所以另外用一個欄位
  return json_(out);
}

/**
 * 把地名 / 地址換成座標，給網頁的「今日地圖」用。
 * 用 Google 地圖的地理編碼（和 Code.gs 的 GOOGLEMAPS_* 公式同一個服務），
 * 查過的結果存在指令碼屬性裡，同一個地點不會重複查。
 */
function geocode_(queries) {
  var props = PropertiesService.getScriptProperties();
  var out = {};
  var geocoder = Maps.newGeocoder().setLanguage('ja').setRegion('jp');
  (queries || []).slice(0, 25).forEach(function (q) {
    q = String(q || '').trim();
    if (!q || out.hasOwnProperty(q)) return;
    var key = 'geo:' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, q, Utilities.Charset.UTF_8));
    var cached = props.getProperty(key);
    if (cached) { out[q] = JSON.parse(cached); return; }
    var res = null;
    if (/^https?:\/\//i.test(q)) {
      res = geocodeLink_(q, geocoder);
      if (res) try { props.setProperty(key, JSON.stringify(res)); } catch (err) {} // 指令碼屬性滿了就不存，照樣回傳
      out[q] = res;
      return;
    }
    try {
      var r = geocoder.geocode(q);
      if (r.status === 'OK' && r.results.length) {
        var g = r.results[0];
        res = { lat: g.geometry.location.lat, lng: g.geometry.location.lng, addr: g.formatted_address };
      }
    } catch (err) {}
    if (res) try { props.setProperty(key, JSON.stringify(res)); } catch (err) {} // 指令碼屬性滿了就不存，照樣回傳
    out[q] = res;
  });
  return out;
}

function doPost(e) {
  var body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: '無法解析請求內容' });
  }
  var token = PropertiesService.getScriptProperties().getProperty('EDIT_TOKEN');
  if (!token) return json_({ ok: false, error: '尚未在指令碼屬性設定 EDIT_TOKEN' });
  // 密碼錯太多次：10 分鐘內最多 20 次（不然短密碼可以一直猜）
  var cache = CacheService.getScriptCache();
  var fails = Number(cache.get('pw-fails') || 0);
  if (fails >= 20) return json_({ ok: false, error: '密碼錯太多次，請 10 分鐘後再試', auth: false });
  if (body.token !== token) {
    cache.put('pw-fails', String(fails + 1), 600);
    return json_({ ok: false, error: '編輯密碼錯誤', auth: false });
  }
  if (body.action === 'password') return json_(password_(token, body.password));

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActive();
    // 同一批修改重送（上次網路斷掉、其實已經存到）：不再寫一次
    var batchKey = typeof body.batch === 'string' && body.batch.length <= 40 ? 'batch:' + body.batch : '';
    if (batchKey && cache.get(batchKey)) {
      var same = readAll_(body.sheets);
      same.ok = true; same.results = []; same.conflicts = []; same.dup = true;
      return json_(same);
    }
    var results = [];
    var conflicts = [];
    (Array.isArray(body.ops) ? body.ops.slice(0, 200) : []).forEach(function (op, i) {
      // 一個寫不進去（例如那格有限制輸入內容）只回報那一個：整批出錯的話，網頁會整批重送，前面存好的就變兩筆（照 JoTrip 1cc8b94）
      var r;
      try {
        r = oneOp_(ss, op);
        SpreadsheetApp.flush(); // 試算表的錯誤有時到這時候才出現
      } catch (err) { r = { ok: false, error: '有一項沒存到：' + err.message }; }
      if (r.conflict) conflicts.push({ i: i, current: r.current });
      results.push(Object.assign({ i: i }, r));
    });
    // 交通時間只是附加的：公式沒更新成功，剛才的修改一樣算存好
    try { travelFormulas_(ss.getSheetByName('行程表'), body.ops, results); } catch (err) { Logger.log('交通時間公式沒更新：' + err.message); }
    SpreadsheetApp.flush();
    if (batchKey) cache.put(batchKey, '1', 21600);
    var data = readAll_(body.sheets);
    data.ok = true;
    data.results = results;
    data.conflicts = conflicts;
    return json_(data);
  } finally {
    lock.releaseLock();
  }
}

function oneOp_(ss, op) {
  if (op.op === 'setting') return setting_(ss, op);
  var sh = ss.getSheetByName(op.sheet);
  if (!sh) return { ok: false, error: '找不到分頁 ' + op.sheet };
  if (SHEETS.indexOf(op.sheet) < 0) return { ok: false, error: '不允許修改這個分頁' };
  return applyOp_(sh, op);
}

/** 換編輯密碼 {token: 舊密碼, action:'password', password: 新密碼} → {ok, changed}。舊密碼在 doPost 核對過了（照 JoTrip；網址是公開的，新密碼至少 8 個字） */
function password_(old, v) {
  var p = String(v === undefined || v === null ? '' : v).trim();
  if (p.length < 8 || p.length > 40) return { ok: false, error: '編輯密碼要 8～40 個字' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var props = PropertiesService.getScriptProperties();
    // 兩個人同時換：後到的舊密碼已經不對了，不蓋掉先換好的
    if (props.getProperty('EDIT_TOKEN') !== old) return { ok: false, error: '編輯密碼錯誤', auth: false };
    props.setProperty('EDIT_TOKEN', p);
    return { ok: true, changed: true };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 支援的操作（row / col 都從 1 開始）：
 *  {op:'set', sheet, row, col, v, l?, old?, clearLink?} 修改一格；old 與目前內容不同時視為衝突、不寫入
 *  {op:'append', sheet, col, startRow, v, l?}         在某一欄從 startRow 往下找第一個空格寫入
 *  {op:'insert', sheet, startRow, endRow?, cols:{col:{v,l}}, checkCols:[...], section?}
 *        在 startRow ~ endRow-1 之間找第一個 checkCols 都是空的列寫入；
 *        找不到就在 endRow 前插入一列（沒有 endRow 就加在最後）
 *        要寫的格子有東西的列一律跳過（不蓋掉任何資料）；A 欄有字的列（記帳、美食景點的分類標題）也跳過，物品分頁除外。
 *        記帳有給 section（分類名稱）時，用現在試算表裡那個分類的位置，不用網頁算的列號：
 *        別人剛在上面加了一列、這支手機還沒更新時，列號會差一列，以前會寫到分類標題上把它蓋掉
 *  {op:'deleteRow', sheet, row, col, old}             刪除整列（col/old 用來確認刪的是同一筆）
 *  {op:'addSection', sheet:'記帳', name}              記帳新增分類，並更新各分類小計公式
 *  {op:'sectionTotals', sheet:'記帳'}                  重新放各分類小計公式（補回被蓋掉的分類標題之後用）
 *  {op:'moveRow', sheet, row, col, old, startRow, endRow?, checkCols?, section?} 整列搬到另一個範圍（記帳改分類）
 *  {op:'setStay', sheet:'行程表', col, nights, r1, r2, label?, old?, del?} r1～r2 列從 col 起橫向合併 nights 欄（住幾晚、租車幾天；1 是取消合併）
 */
function applyOp_(sh, op) {
  if (op.op === 'set') {
    var range = sh.getRange(op.row, op.col);
    if (op.old !== undefined && op.old !== null) {
      var cur = cellJson_(range);
      var curV = cur ? cur.v : '';
      if (curV !== op.old) return { ok: false, conflict: true, current: curV };
    }
    if (range.getFormula()) return { ok: false, error: '這格是公式，不能從網頁修改' };
    write_(range, op.v, op.l, op.clearLink);
    return { ok: true };
  }
  if (op.op === 'append') {
    var row = Math.max(op.startRow, 1);
    var last = Math.max(sh.getLastRow(), row);
    var vals = sh.getRange(row, op.col, last - row + 1, 1).getDisplayValues();
    var k = 0;
    while (k < vals.length && vals[k][0] !== '') k++;
    write_(sh.getRange(row + k, op.col), op.v, op.l);
    return { ok: true, row: row + k };
  }
  if (op.op === 'insert') {
    var cols = Object.keys(op.cols).map(Number);
    sectionRange_(sh, op);
    var found = findTargetRow_(sh, op.startRow, op.endRow, guardCols_(sh, (op.checkCols && op.checkCols.length ? op.checkCols : []).concat(cols)));
    var target = found.row;
    if (found.inserted && sh.getName() === '行程表') planRowStyle_(sh, target, op.cols[1] && op.cols[1].v);
    cols.forEach(function (c) {
      var cell = op.cols[c];
      write_(sh.getRange(target, c), cell.v, cell.l);
    });
    return { ok: true, row: target };
  }
  if (op.op === 'addSection') {
    // 記帳：在最後面新增一個分類（空一列再放標題），並重新整理所有分類小計
    var lay = expenseLayout_(sh);
    var name = String(op.name || '').trim();
    if (!name) return { ok: false, error: '分類名稱是空的' };
    var existing = sh.getRange(lay.first, 1, Math.max(sh.getLastRow() - lay.first + 1, 1), 2).getDisplayValues();
    if (existing.some(function (r) { return r[0].trim() === name && r[1] === ''; })) return { ok: false, error: '已經有「' + name + '」這個分類' };
    // 如果下面有「Clear」那一列，新分類插在它上面；否則加在最後面（中間空一列）
    var clearAt = 0;
    existing.forEach(function (r, i) { if (!clearAt && r[1].trim() === 'Clear') clearAt = lay.first + i; });
    var at;
    if (clearAt) {
      sh.insertRowsBefore(clearAt, 2);
      at = clearAt + 1;
    } else {
      at = Math.max(sh.getLastRow() + 2, lay.first);
    }
    write_(sh.getRange(at, 1), name);
    sectionTotals_(sh, lay.first, lay.people, lay.totalCol);
    return { ok: true, row: at };
  }
  if (op.op === 'sectionTotals') {
    if (sh.getName() !== '記帳') return { ok: false, error: '只有記帳有分類小計' };
    var lay2 = expenseLayout_(sh);
    return { ok: true, rows: sectionTotals_(sh, lay2.first, lay2.people, lay2.totalCol) };
  }
  if (op.op === 'moveRow') {
    // 記帳改分類：把整列（值、連結、格式）搬到目標分類，再刪掉原本那列
    var src = op.row;
    var cur3 = cellJson_(sh.getRange(src, op.col));
    if ((cur3 ? cur3.v : '') !== op.old) return { ok: false, conflict: true, current: cur3 ? cur3.v : '' };
    sectionRange_(sh, op);
    var t = findTargetRow_(sh, op.startRow, op.endRow, guardCols_(sh, op.checkCols || [op.col]));
    if (t.inserted && t.row <= src) src++; // 在上面插了一列，原本那列往下移
    var width = sh.getLastColumn();
    sh.getRange(src, 1, 1, width).copyTo(sh.getRange(t.row, 1, 1, width));
    sh.deleteRow(src);
    return { ok: true, row: t.row > src ? t.row - 1 : t.row };
  }
  if (op.op === 'setStay') return setStay_(sh, op);
  if (op.op === 'deleteRow') {
    var cur2 = cellJson_(sh.getRange(op.row, op.col));
    var v2 = cur2 ? cur2.v : '';
    if (v2 !== op.old) return { ok: false, conflict: true, current: v2 };
    sh.deleteRow(op.row);
    return { ok: true };
  }
  return { ok: false, error: '未知的操作 ' + op.op };
}

/** 行程表剛插入的列：不沿用隔壁列的合併；A 欄有標籤（Price）才用粗體 */
function planRowStyle_(sh, r, label) {
  try { sh.getRange(r, 1, 1, sh.getMaxColumns()).breakApart(); } catch (e) {} // 有直向合併跨過這列就算了
  sh.getRange(r, 1).setFontWeight(label ? 'bold' : 'normal');
}

var TRAVEL_RE_ = /^=GOOGLEMAPS_DURATION\(/i; // 住宿那一列自動算交通時間的公式
/** 行程表：r1～r2 列，從 col 起橫向合併 nights 欄；跟別段重疊就不動（照 JoTrip；交通時間的公式在 doPost 最後由 travelFormulas_ 更新） */
function setStay_(sh, op) {
  if (sh.getName() !== '行程表') return { ok: false, error: '只有行程表可以合併' };
  var col = Number(op.col), n = Number(op.nights), r1 = Number(op.r1), r2 = Number(op.r2);
  var whole = [col, n, r1, r2].every(function (x) { return Math.floor(x) === x; });
  if (!(whole && r1 >= 1 && r2 >= r1 && r2 - r1 <= 10)) return { ok: false, error: '住宿列的範圍不對' };
  if (!(col >= 2 && n >= 1 && n <= 60)) return { ok: false, error: '住宿晚數要在 1～60 之間' };
  var c1 = col + n - 1, rows = r2 - r1 + 1;
  if (r2 > sh.getMaxRows() || c1 > sh.getMaxColumns()) return { ok: false, error: '超出範圍' };
  if (op.label !== undefined && sh.getRange(r1, 1).getDisplayValue().trim() !== op.label) return { ok: false, error: '行程表剛被改過，請重新整理再試一次' };
  if (op.old !== undefined) { // 租車那格的文字對不上（列移動過）：不動，免得拆到別段
    var cur = cellJson_(sh.getRange(r1, col)), curV = cur ? cur.v : '';
    if (curV !== op.old) return { ok: false, conflict: true, current: curV };
  }

  var merges = sh.getRange(r1, 1, rows, sh.getMaxColumns()).getMergedRanges();
  if (merges.some(function (m) { return m.getNumRows() > 1; })) return { ok: false, error: '這裡有直向合併的儲存格，請在試算表調整' };
  var width = Math.max(sh.getLastColumn(), c1);
  var area = sh.getRange(r1, 1, rows, width), vals = area.getDisplayValues(), fx = area.getFormulas();
  // 自動算交通時間的公式不算「有資料」
  var empty = function (c) {
    if (c > width) return true;
    for (var i = 0; i < rows; i++) if (vals[i][c - 1] !== '' && !TRAVEL_RE_.test(fx[i][c - 1])) return false;
    return true;
  };
  var hit = merges.filter(function (m) { return m.getColumn() <= c1 && m.getLastColumn() >= col; });
  var taken = hit.some(function (m) { return m.getColumn() !== col && !empty(m.getColumn()); });
  for (var c = col + 1; c <= c1 && !taken; c++) {
    var c0 = c;
    if (!hit.some(function (m) { return m.getColumn() <= c0 && m.getLastColumn() >= c0; }) && !empty(c)) taken = true;
  }
  if (taken) return { ok: false, error: '跟其他住宿的日期重疊了' };

  hit.forEach(function (m) {
    var s = m.getColumn();
    m.breakApart();
    // 沒填資料的舊住宿拿掉了，它的交通時間公式也不要留著
    if (s !== col && s <= width && TRAVEL_RE_.test(fx[m.getRow() - r1][s - 1])) sh.getRange(m.getRow(), s).clearContent();
  });
  if (n > 1) {
    sh.getRange(r1, col + 1, rows, n - 1).clearContent(); // 上面確認過是空的，只可能有公式
    sh.getRange(r1, col, rows, n).mergeAcross();
  }
  if (op.del) for (var i = 0; i < rows; i++) if (fx[i][col - 1]) sh.getRange(r1 + i, col).clearContent();
  return { ok: true };
}

/**
 * 住宿那一列「從上一站約多久」的公式：整批改完後跑一次，只在住宿合併、住宿地址或租車有改時才做。
 *  - 剛新增（或剛填地址）的住宿，那格還空著：加上公式，從上一間有地址的住宿算；第一間從 A 欄的機場（住宿名稱那一列）算
 *  - 原本的公式：起點是別間的地址或機場、而且上一間換了，才改起點；自己打的起點和文字都不動
 *  - 第 4 個參數 "auto" 是「這條是自動加的」記號（Code.gs 不會用到）：那天路上交通有租車就算開車，沒有算大眾運輸
 * 用的是 Code.gs 的 GOOGLEMAPS_DURATION，沒有 Code.gs 就不加
 */
var CAR_RE_ = /租車|レンタカー|自駕|開車|rent.?a.?car|car rental/i; // 跟 app.js 的 isCar 一樣
function travelFormulas_(sh, ops, results) {
  if (!sh || typeof GOOGLEMAPS_DURATION !== 'function') return;
  var fresh = {}, run = false;
  (ops || []).slice(0, 200).forEach(function (op, i) {
    if (op.sheet !== '行程表' || !(results[i] && results[i].ok)) return;
    if (op.op === 'setStay') { run = true; if (op.label === '住宿' && !op.del) fresh[op.col] = true; return; }
    var text = [op.v, op.old].concat(Object.keys(op.cols || {}).map(function (c) { return op.cols[c].v; })).join(' ');
    if (CAR_RE_.test(text)) run = true;
    if (op.op === 'set' && op.col > 1 && sh.getRange(op.row, 1).getDisplayValue().trim() === '地址') { run = true; fresh[op.col] = true; }
  });
  if (!run) return;

  var A = sh.getRange(1, 1, sh.getLastRow(), 1).getDisplayValues().map(function (x) { return x[0].trim(); });
  var rStay = A.indexOf('住宿') + 1, rGround = A.indexOf('路上交通') + 1;
  var rAddr = rStay ? A.indexOf('地址', rStay) + 1 : 0;
  if (!rAddr) return;
  var width = sh.getLastColumn(), top = rGround && rGround < rStay ? rGround : rStay;
  var area = sh.getRange(top, 1, rAddr - top + 1, width), vals = area.getDisplayValues();
  var fx = sh.getRange(rStay, 1, 1, width).getFormulas()[0];
  var at = function (r, c) { return vals[r - top][c - 1]; };
  var cars = {};
  area.getMergedRanges().forEach(function (m) {
    if (m.getRow() < rStay && CAR_RE_.test(at(m.getRow(), m.getColumn()))) for (var c = m.getColumn(); c <= m.getLastColumn(); c++) cars[c] = true;
  });
  for (var r = top; r < rStay; r++) for (var k = 2; k <= width; k++) if (CAR_RE_.test(at(r, k))) cars[k] = true;

  var airport = at(rStay + 1, 1) ? 'A' + (rStay + 1) : '', prev = airport;
  for (var c = 2; c <= width; c++) {
    if (!at(rAddr, c)) continue; // 沒有地址的住宿：自己算不出來，也不拿來當下一間的起點
    var mode = cars[c] ? 'driving' : 'transit', here = columnLetter_(c) + rAddr;
    var m = /^=GOOGLEMAPS_DURATION\(\s*([^,]+?)\s*,([\s\S]*)$/i.exec(fx[c - 1] || '');
    var want = '';
    if (m && prev) {
      var from = m[1].replace(/\$/g, '').toUpperCase();
      var ours = from === airport || new RegExp('^[A-Z]+' + rAddr + '$').test(from);
      if (/"auto"\s*\)\s*$/i.test(m[2])) { if (ours) want = travelFormula_(prev, here, mode); }
      else if (ours && from !== prev) want = '=GOOGLEMAPS_DURATION(' + prev + ', ' + m[2].trim();
    } else if (prev && fresh[c] && !fx[c - 1] && !at(rStay, c)) want = travelFormula_(prev, here, mode);
    if (want && want !== fx[c - 1]) sh.getRange(rStay, c).setFormula(want);
    prev = here;
  }
}
function travelFormula_(from, to, mode) { return '=GOOGLEMAPS_DURATION(' + from + ', ' + to + ', "' + mode + '", "auto")'; }

/** 在 startRow ~ endRow-1 找第一個 checkCols 都空白的列；找不到就在 endRow 前插入一列（沒有 endRow 就用最後面） */
/** 找空位時要是空的欄：再加 A 欄——記帳、美食景點的分類標題只有 A 欄有字，不能當成空位。
 * 物品分頁例外：每一欄是一個分類，A 欄有東西的列，別欄照樣可以寫 */
function guardCols_(sh, cols) {
  var out = cols.map(Number).filter(function (c, i, a) { return c >= 1 && a.indexOf(c) === i; });
  if (sh.getName() !== '物品' && out.indexOf(1) < 0) out.push(1);
  return out;
}

/** 記帳：op.section（分類名稱）→ 用現在試算表裡的位置改掉 op.startRow／op.endRow（跟網頁 parseMoney 的分法一樣）；找不到那個分類就照網頁給的列號 */
function sectionRange_(sh, op) {
  if (sh.getName() !== '記帳' || !op.section) return;
  var lay = expenseLayout_(sh), last = sh.getLastRow();
  if (last < lay.first) return;
  var n = last - lay.first + 1;
  var v = sh.getRange(lay.first, 1, n, 2).getValues(), d = sh.getRange(lay.first, 1, n, 2).getDisplayValues();
  var heads = [], clear = 0;
  for (var i = 0; i < n; i++) {
    if (d[i][1].trim() === 'Clear') { clear = lay.first + i; continue; }
    if (d[i][0].trim() !== '' && d[i][1] === '' && !(v[i][0] instanceof Date) && !/^\d{1,4}[-\/.]\d{1,2}([-\/.]\d{1,4})?$/.test(d[i][0].trim())) heads.push({ name: d[i][0].trim(), r: lay.first + i });
  }
  var name = String(op.section).trim();
  for (var k = 0; k < heads.length; k++) {
    if (heads[k].name !== name) continue;
    op.startRow = heads[k].r + 1;
    op.endRow = heads[k + 1] ? heads[k + 1].r : clear > heads[k].r ? clear : undefined;
    return;
  }
}

function findTargetRow_(sh, startRow, endRow, checkCols) {
  var end = endRow || sh.getLastRow() + 1;
  for (var r = startRow; r < end; r++) {
    var empty = checkCols.every(function (c) { return sh.getRange(r, c).getDisplayValue() === ''; });
    if (empty) return { row: r, inserted: false };
  }
  if (endRow) {
    sh.insertRowBefore(endRow);
    return { row: endRow, inserted: true };
  }
  return { row: sh.getLastRow() + 1, inserted: false };
}

function write_(range, v, l, clearLink) {
  v = v === undefined || v === null ? '' : String(v);
  if (l && !/^https?:\/\//i.test(String(l))) l = ''; // 連結只收 http(s)
  if (l && v !== '') {
    range.setRichTextValue(SpreadsheetApp.newRichTextValue().setText(v).setLinkUrl(l).build());
  } else if (clearLink && v !== '') {
    // 調換行程順序時，確保原本那格的連結不會留下來
    range.setRichTextValue(SpreadsheetApp.newRichTextValue().setText(v).build());
  } else if (v === '') {
    range.clearContent();
  } else {
    range.setValue(asText_(v) && (v.charAt(0) === '=' || range.getNumberFormat() !== '@') ? "'" + v : v); // 已經設成純文字的格子不會被轉換，不用加 '
  }
}

/**
 * 這些字前面要加 '，試算表才會照原文存：= 開頭的公式，還有會被當成日期、百分比、金額、數字的
 * （7-11、1/2、50%、0 開頭的電話、超過 15 位數的訂位代號、TRUE）。
 * 照舊交給試算表：一般的數字、完整的日期 yyyy-mm-dd；網址、沒有數字的字、長句子本來就不會被轉換
 */
function asText_(v) {
  if (v.charAt(0) === '=') return true;
  if (/^-?[1-9]\d{0,2}(,\d{3}){1,4}(\.\d+)?$|^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(v.trim())) return false;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  return /^\s*(true|false)\s*$/i.test(v) || (v.length <= 60 && /[\d０-９]/.test(v) && !/https?:\/\//i.test(v));
}

/** {op:'setting', sheet:'設定', key, v}：「設定」分頁 A 欄找 key，寫在 B 欄 */
function setting_(ss, op) {
  var key = String(op.key || ''), v = String(op.v == null ? '' : op.v);
  if (!SETTINGS[key]) return { ok: false, error: '不認得這個設定' };
  if (SETTINGS[key].indexOf(v) < 0) return { ok: false, error: '這個設定不能填「' + v + '」' };
  var sh = ss.getSheetByName('設定');
  if (!sh) {
    sh = ss.insertSheet('設定', ss.getSheets().length);
    sh.getRange(1, 1, 1, 2).setValues([['項目', '設定']]);
  }
  var keys = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 1).getDisplayValues();
  var r = -1;
  for (var k = 1; k < keys.length; k++) if (String(keys[k][0]).trim() === key) { r = k + 1; break; }
  if (r < 0) { r = Math.max(sh.getLastRow(), 1) + 1; sh.getRange(r, 1).setValue(key); }
  sh.getRange(r, 2).setValue(v);
  return { ok: true };
}

/** only：只讀這些分頁（陣列）；沒給就全部讀 */
function readAll_(only) {
  var ss = SpreadsheetApp.getActive();
  var tz = ss.getSpreadsheetTimeZone();
  var out = { title: ss.getName(), updated: new Date().toISOString(), source: 'live', sheets: {} };
  SHEETS.concat(EXTRA_SHEETS).forEach(function (name) {
    if (Array.isArray(only) && only.length && only.indexOf(name) < 0) return;
    var sh = ss.getSheetByName(name);
    if (!sh) return;
    var nr = sh.getLastRow(), nc = sh.getLastColumn();
    var rows = [], merges = [];
    if (nr > 0 && nc > 0) {
      var range = sh.getRange(1, 1, nr, nc);
      var values = range.getValues();
      var display = range.getDisplayValues();
      var formulas = range.getFormulas();
      var rich = range.getRichTextValues();
      for (var r = 0; r < nr; r++) {
        var row = [];
        for (var c = 0; c < nc; c++) {
          row.push(toCell_(values[r][c], display[r][c], formulas[r][c], rich[r][c], tz));
        }
        while (row.length && row[row.length - 1] === null) row.pop();
        rows.push(row);
      }
      while (rows.length && rows[rows.length - 1].length === 0) rows.pop();
      range.getMergedRanges().forEach(function (m) {
        merges.push([m.getRow() - 1, m.getColumn() - 1, m.getLastRow() - 1, m.getLastColumn() - 1]);
      });
    }
    out.sheets[name] = { rows: rows, merges: merges };
  });
  return out;
}

function cellJson_(range) {
  var tz = range.getSheet().getParent().getSpreadsheetTimeZone();
  return toCell_(range.getValue(), range.getDisplayValue(), range.getFormula(), range.getRichTextValue(), tz);
}

// 與 scripts/build_snapshot.py 的輸出格式一致：{v: 文字, l?: 連結, f?: 1 表示公式}
function toCell_(value, display, formula, rich, tz) {
  var v;
  if (value instanceof Date) {
    if (value.getFullYear() < 1900) {
      // 只有時間的格子：1899 年的時區換算會差幾分鐘，直接用顯示文字
      v = display;
    } else {
      var hm = Utilities.formatDate(value, tz, 'HH:mm');
      v = Utilities.formatDate(value, tz, 'yyyy-MM-dd') + (hm !== '00:00' ? ' ' + hm : '');
    }
  } else if (typeof value === 'number') {
    v = String(Math.round(value * 100) / 100);
  } else {
    v = display;
  }
  if (v === '' || v === null || v === undefined) return null;
  var cell = { v: String(v) };
  var link = null;
  if (rich) {
    link = rich.getLinkUrl();
    if (!link) {
      var runs = rich.getRuns();
      for (var i = 0; i < runs.length && !link; i++) link = runs[i].getLinkUrl();
    }
  }
  if (!link && formula) {
    var m = formula.match(/^=HYPERLINK\(\s*"([^"]+)"/i);
    if (m) link = m[1];
  }
  if (link && /^https?:\/\//i.test(link)) cell.l = link; // 只回傳 http(s) 連結
  if (formula) cell.f = 1;
  return cell;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * 【只需執行一次】把「記帳」分頁第 2～4 列的公式改成依實際分攤計算。
 * 在 Apps Script 編輯器上方的函式選單選 setupExpenseSplit，按「執行」。
 *
 *  第 2 列（應付）：每個人依「分攤」欄（最後一位成員右邊，例如 G 欄）計算該付多少；空白 = 全員平分
 *  分攤欄如果還在別的地方（例如 I 欄），會自動搬過來。之後移動了標題列，再執行一次即可。
 *  第 3 列（已付）：不變
 *  第 4 列（差額）：已付 − 自己的應付
 * 執行完會在「執行記錄」顯示驗算結果。
 */
function setupExpenseSplit() {
  var sh = SpreadsheetApp.getActive().getSheetByName('記帳');
  if (!sh) throw new Error('找不到「記帳」分頁');
  var lastCol = sh.getLastColumn();
  var head = sh.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  var totalCol = head.findIndex(function (x) { return x.trim().toUpperCase() === 'TOTAL'; }) + 1; // 1 起算
  if (!totalCol) throw new Error('第 1 列找不到 TOTAL');
  var people = [];
  for (var c = 3; c < totalCol; c++) if (head[c - 1].trim()) people.push(c);
  if (!people.length) throw new Error('第 1 列找不到成員名字');

  // 「item」標題列、分攤欄
  var colB = sh.getRange(1, 2, sh.getLastRow(), 1).getDisplayValues();
  var headRow = 0;
  for (var r = 0; r < colB.length; r++) if (colB[r][0].trim().toLowerCase() === 'item') { headRow = r + 1; break; }
  if (!headRow) throw new Error('B 欄找不到 item 標題列');
  var hdr = sh.getRange(headRow, 1, 1, Math.max(lastCol, totalCol + 1)).getDisplayValues()[0];
  // 分攤欄放在最後一位成員右邊（例如 G 欄）；那欄被占用時才放 TOTAL 右邊
  var lastRow = sh.getLastRow();
  var want = people[people.length - 1] + 1;
  var wantFree = want < totalCol && !head[want - 1].trim();
  var splitCol = hdr.findIndex(function (x) { return x.trim() === '分攤'; }) + 1;
  if (wantFree && splitCol && splitCol !== want) {
    var target = sh.getRange(headRow, want, lastRow - headRow + 1, 1);
    var empty = target.getDisplayValues().every(function (r) { return r[0] === ''; });
    if (empty) {
      // 和「剪下 → 貼上」一樣，引用這一欄的公式會自動跟著改
      sh.getRange(headRow, splitCol, lastRow - headRow + 1, 1).moveTo(target);
      Logger.log('分攤欄已從 ' + columnLetter_(splitCol) + ' 欄移到 ' + columnLetter_(want) + ' 欄');
      splitCol = want;
    } else {
      Logger.log('⚠️ ' + columnLetter_(want) + ' 欄已經有資料，分攤欄留在 ' + columnLetter_(splitCol) + ' 欄');
    }
  }
  if (!splitCol) splitCol = wantFree ? want : totalCol + 1;
  if (!sh.getRange(headRow, 1).getDisplayValue()) sh.getRange(headRow, 1).setValue('日期');
  if (!sh.getRange(headRow, splitCol).getDisplayValue()) sh.getRange(headRow, splitCol).setValue('分攤');

  var L = function (col) { return columnLetter_(col); };
  var first = headRow + 1;
  var rng = function (col) { return L(col) + '$' + first + ':' + L(col); };
  var tot = people.map(rng).join('+');
  var sp = '","&REGEXREPLACE(LOWER(TRIM(' + rng(splitCol) + ')),"[,，、/ ]+",",")&","';
  var has = function (nameCell) { return 'ISNUMBER(SEARCH(","&LOWER(' + nameCell + ')&",",sp))'; };
  var cnt = people.map(function (c) { return has(L(c) + '$1'); }).join('+');

  // 第 2 列先取消合併，再每人一格公式
  sh.getRange(2, people[0], 1, people[people.length - 1] - people[0] + 1).breakApart();
  people.forEach(function (c) {
    var me = has(L(c) + '$1');
    sh.getRange(2, c).setFormula(
      '=ARRAYFORMULA(LET(tot,IFERROR(' + tot + ',0),sp,' + sp + ',cnt,' + cnt + ',' +
      'SUM(IF(cnt=0,tot/' + people.length + ',IFERROR(' + me + '*tot/cnt,0)))))');
    sh.getRange(4, c).setFormula('=' + L(c) + '3-' + L(c) + '2');
  });
  sh.getRange(2, 2).setValue('應付（依分攤）');
  sh.getRange(2, totalCol).setFormula('=SUM(' + L(people[0]) + '2:' + L(people[people.length - 1]) + '2)');

  sectionTotals_(sh, first, people, totalCol);
  SpreadsheetApp.flush();

  // 驗算：用程式算一次，和公式結果比對
  var n = lastRow - first + 1;
  var vals = sh.getRange(first, 1, n, Math.max(lastCol, splitCol)).getValues();
  var names = people.map(function (c) { return head[c - 1].trim().toLowerCase(); });
  var owed = people.map(function () { return 0; });
  vals.forEach(function (row) {
    var t = people.reduce(function (s, c) { return s + (typeof row[c - 1] === 'number' ? row[c - 1] : 0); }, 0);
    if (!t) return;
    var toks = String(row[splitCol - 1] || '').toLowerCase().split(/[,，、\/\s]+/).filter(String);
    var idx = names.map(function (nm, i) { return toks.indexOf(nm) >= 0 ? i : -1; }).filter(function (i) { return i >= 0; });
    if (!idx.length) idx = names.map(function (_, i) { return i; });
    idx.forEach(function (i) { owed[i] += t / idx.length; });
  });
  var got = people.map(function (c) { return sh.getRange(2, c).getValue(); });
  var ok = got.every(function (g, i) { return typeof g === 'number' && Math.abs(g - owed[i]) < 0.5; });
  Logger.log('公式結果：' + JSON.stringify(got));
  Logger.log('程式驗算：' + JSON.stringify(owed.map(function (x) { return Math.round(x * 100) / 100; })));
  Logger.log(ok ? '✅ 公式已更新，結果與驗算一致' : '⚠️ 公式結果與驗算不一致，請把這段執行記錄貼給 Claude');
}

/**
 * 每個分類的標題列（A 欄有字、B 欄空白），在 TOTAL 欄顯示這個分類的總花費。
 * 範圍一路算到下一個分類的標題列：網頁在分類最後面插入新列時，範圍會自動跟著變大。
 */
function sectionTotals_(sh, first, people, totalCol) {
  var lastRow = sh.getLastRow();
  if (lastRow < first) return [];
  var ab = sh.getRange(first, 1, lastRow - first + 1, 2).getValues();
  var heads = [];
  ab.forEach(function (r, i) { if (r[0] !== '' && r[1] === '' && !(r[0] instanceof Date)) heads.push(first + i); });
  var p0 = columnLetter_(people[0]), p1 = columnLetter_(people[people.length - 1]);
  var done = [];
  heads.forEach(function (hr, i) {
    var cell = sh.getRange(hr, totalCol);
    if (cell.getDisplayValue() !== '' && !cell.getFormula()) {
      Logger.log('⚠️ ' + columnLetter_(totalCol) + hr + ' 已經有內容，沒有放分類小計');
      return;
    }
    var next = heads[i + 1];
    cell.setFormula('=SUM(' + p0 + (hr + 1) + ':' + p1 + (next ? next : '') + ')');
    done.push(hr);
  });
  SpreadsheetApp.flush();
  Logger.log('分類小計：' + done.map(function (hr) {
    return sh.getRange(hr, 1).getDisplayValue() + ' ' + sh.getRange(hr, totalCol).getDisplayValue();
  }).join('、'));
  return done;
}

/** 記帳分頁的版面：成員欄、TOTAL 欄、item 標題列 */
function expenseLayout_(sh) {
  var lastCol = sh.getLastColumn();
  var head = sh.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  var totalCol = head.findIndex(function (x) { return x.trim().toUpperCase() === 'TOTAL'; }) + 1;
  if (!totalCol) throw new Error('記帳第 1 列找不到 TOTAL');
  var people = [];
  for (var c = 3; c < totalCol; c++) if (head[c - 1].trim()) people.push(c);
  var colB = sh.getRange(1, 2, sh.getLastRow(), 1).getDisplayValues();
  var headRow = 0;
  for (var r = 0; r < colB.length; r++) if (colB[r][0].trim().toLowerCase() === 'item') { headRow = r + 1; break; }
  if (!headRow) throw new Error('記帳 B 欄找不到 item 標題列');
  return { people: people, totalCol: totalCol, headRow: headRow, first: headRow + 1 };
}

function columnLetter_(col) {
  var s = '';
  while (col > 0) { var m = (col - 1) % 26; s = String.fromCharCode(65 + m) + s; col = Math.floor((col - 1) / 26); }
  return s;
}

/* =====================================================================
 * 產生範本試算表（給第一次使用的人）
 *
 *  1. 開一份「空白」Google 試算表 → 擴充功能 → Apps Script
 *  2. 把這整個檔案貼上，改下面 TEMPLATE 的設定，儲存
 *  3. 上方函式選單選 setupTemplate → 執行（第一次要授權）
 *  4. 回到試算表，7 個分頁、欄位、記帳公式、範例資料都建好了
 *  5. 照檔案最上面的步驟 2～4 設定 EDIT_TOKEN、部署網頁應用程式
 *
 * 已經有資料的分頁不會被覆蓋：同名分頁裡有東西時會直接停下來。
 * ===================================================================== */
var TEMPLATE = {
  title: '我的旅行',                       // 試算表名稱，也是網頁標題
  start: '2027-03-01',                      // 出發日（yyyy-MM-dd）
  days: 5,                                  // 共幾天
  people: ['小明', '小華', '小美', '阿強'],  // 成員（記帳用，2～8 人）
  region: '東京都',                          // 每天預設的「區域」（網頁靠這裡對 config.js 的 PLACES 查天氣）
  sample: true,                             // 要不要放範例資料（看懂格式後可以刪掉）
};

function setupTemplate() {
  var T = TEMPLATE;
  var ss = SpreadsheetApp.getActive();
  if (!ss) throw new Error('請從試算表的「擴充功能 → Apps Script」打開這個專案再執行');
  if (!(T.days >= 1 && T.days <= 60)) throw new Error('TEMPLATE.days 要在 1～60 之間');
  if (!(T.people && T.people.length >= 1 && T.people.length <= 8)) throw new Error('TEMPLATE.people 要有 1～8 個人');
  var start = new Date(T.start + 'T00:00:00');
  if (isNaN(start)) throw new Error('TEMPLATE.start 的日期格式要像 2027-03-01');

  // 先檢查，全部沒問題才開始建，避免建到一半
  SHEETS.forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (sh && sh.getLastRow() > 0) throw new Error('「' + name + '」分頁已經有資料，為了不覆蓋，已停止。請用空白試算表，或先刪掉這個分頁。');
  });
  var blanks = ss.getSheets().filter(function (sh) { return SHEETS.indexOf(sh.getName()) < 0 && sh.getLastRow() === 0; });

  var get = function (name) { return ss.getSheetByName(name) || ss.insertSheet(name); };
  tplPlan_(get('行程表'), T, start);
  tplMoney_(get('記帳'), T, start);
  tplPlaces_(get('吃'), get('景點'), T);
  tplPack_(get('物品'), T);
  tplPhrases_(get('日常用語'), T);
  tplNotes_(get('備註'), T);

  // 分頁照網頁的順序排，刪掉原本空白的「工作表1」
  SHEETS.forEach(function (name, i) { ss.setActiveSheet(ss.getSheetByName(name)); ss.moveActiveSheet(i + 1); });
  blanks.forEach(function (sh) { if (ss.getSheets().length > 1) ss.deleteSheet(sh); });
  ss.setActiveSheet(ss.getSheetByName('行程表'));
  if (T.title) ss.rename(T.title);
  SpreadsheetApp.flush();

  // 記帳的分攤公式、分類小計（和舊試算表升級用的是同一個函式）
  setupExpenseSplit();
  Logger.log('✅ 範本建好了：' + SHEETS.join('、'));
  Logger.log('下一步：專案設定 → 指令碼屬性加 EDIT_TOKEN，再「部署 → 新增部署作業 → 網頁應用程式」');
}

function tplLink_(text, query) {
  return SpreadsheetApp.newRichTextValue().setText(text)
    .setLinkUrl('https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(query || text)).build();
}

function tplLabels_(sh, rows) {
  rows.forEach(function (r) { sh.getRange(r, 1).setFontWeight('bold').setBackground('#eef4fa'); });
}

/** 行程表：第 1 列日期，A 欄是標籤（區域、天上交通、路上交通、住宿…、行程） */
function tplPlan_(sh, T, start) {
  var n = T.days;
  var R = { region: 2, air: 4, ground: 10, groundPrice: 13, stay: 15, hotel: 17, addr: 18, people: 19, stayPrice: 20, plan: 22 };
  var dates = [];
  for (var i = 0; i < n; i++) { var d = new Date(start); d.setDate(d.getDate() + i); dates.push(d); }
  sh.getRange(1, 2, 1, n).setValues([dates]).setNumberFormat('m/d (ddd)').setFontWeight('bold');
  sh.getRange(1, 1).setValue('日期').setFontWeight('bold');
  var labels = [[R.region, '區域'], [R.air, '天上交通'], [R.ground, '路上交通'], [R.groundPrice, 'Price (NT$)'],
    [R.stay, '住宿'], [R.hotel, '酒店'], [R.addr, '地址'], [R.people, '人數'], [R.stayPrice, 'Price (NT$)'], [R.plan, '行程']];
  labels.forEach(function (x) { sh.getRange(x[0], 1).setValue(x[1]); });
  tplLabels_(sh, labels.map(function (x) { return x[0]; }));
  sh.getRange(R.region, 2, 1, n).setValues([dates.map(function () { return T.region || ''; })]);

  // 住宿：每一段住宿把那幾天的儲存格合併（網頁靠合併範圍判斷住哪幾晚）
  var nights = Math.max(1, n - 1);
  var half = nights >= 2 ? Math.ceil(nights / 2) : nights;
  var stays = nights >= 2 ? [[2, half], [2 + half, nights - half]] : [[2, 1]];
  stays.forEach(function (s) {
    for (var r = R.stay; r <= R.stayPrice; r++) if (s[1] > 1) sh.getRange(r, s[0], 1, s[1]).merge();
  });

  if (T.sample) {
    // 去程：出發 / 抵達兩欄一組，放在第一天；回程放在最後一天和它右邊那欄（3 天以上才放，否則會和去程撞欄）
    var fl = [['範例航空', 'XX123'], ['09:00', '13:00'], ['桃園 (TPE)', '成田 (NRT)'], ['T1', 'T2']];
    sh.getRange(R.air + 1, 2, 4, 2).setValues(fl);
    if (n >= 3) sh.getRange(R.air + 1, n + 1, 4, 2).setValues([['範例航空', 'XX456'], ['15:00', '18:00'], ['成田 (NRT)', '桃園 (TPE)'], ['T2', 'T1']]);
    sh.getRange(R.ground, 2, 2, 1).setValues([['機場 → 飯店：成田特快'], ['（一格寫一段交通）']]);
    sh.getRange(R.groundPrice, 2).setValue(1500);
    var hotels = [['範例飯店 A（點兩下改名字，可以貼訂房連結）', '淺草', '東京都台東区浅草1丁目', 4, 12000],
      ['範例飯店 B', '新宿', '東京都新宿区西新宿1丁目', 4, 15000]];
    stays.forEach(function (s, i) {
      var h = hotels[i] || hotels[0];
      sh.getRange(R.stay, s[0]).setValue(i === 0 ? '1 hour 20 mins' : '40 mins'); // 從上一站到這間住宿的交通時間（網頁顯示「從上一站約…」）
      sh.getRange(R.stay + 1, s[0]).setValue(h[0]);
      sh.getRange(R.hotel, s[0]).setValue(h[1]);
      sh.getRange(R.addr, s[0]).setValue(h[2]);
      sh.getRange(R.people, s[0]).setValue(h[3]);
      sh.getRange(R.stayPrice, s[0]).setValue(h[4]);
    });
    var themes = ['抵達', '市區散步', '購物', '自由活動', '回家'];
    var items = [['15:00 Check-in', '淺草寺'], ['東京晴空塔', '築地場外市場'], ['澀谷 Sky', '明治神宮'], ['上野公園'], []];
    for (var c = 0; c < n; c++) {
      var t = c === n - 1 ? themes[4] : themes[Math.min(c, 3)];
      sh.getRange(R.plan, c + 2).setValue(t);
      var its = c === n - 1 ? [] : (items[c] || []);
      its.forEach(function (x, k) { sh.getRange(R.plan + 1 + k, c + 2).setRichTextValue(tplLink_(x, x + ' ' + (T.region || ''))); });
    }
  }
  sh.setFrozenRows(1);
  sh.setFrozenColumns(1);
  sh.setColumnWidth(1, 110);
  sh.setColumnWidths(2, n + 1, 170);
}

/** 記帳：第 1 列成員 + TOTAL，第 2～4 列應付 / 已付 / 差額，第 5 列標題，之後是分類和明細 */
function tplMoney_(sh, T, start) {
  var P = T.people, n = P.length;
  var p0 = 3, pN = p0 + n - 1, split = pN + 1, total = pN + 2;
  var L = columnLetter_;
  sh.getRange(1, p0, 1, n).setValues([P]).setFontWeight('bold');
  sh.getRange(1, total).setValue('TOTAL').setFontWeight('bold');
  sh.getRange(2, 2, 3, 1).setValues([['應付（依分攤）'], ['total spent'], ['balance']]);
  for (var c = p0; c <= pN; c++) sh.getRange(3, c).setFormula('=SUM(' + L(c) + '6:' + L(c) + ')');
  sh.getRange(3, total).setFormula('=SUM(' + L(p0) + '3:' + L(pN) + '3)');
  sh.getRange(4, total).setFormula('=' + L(total) + '3-' + L(total) + '2');
  sh.getRange(5, 1, 1, 2).setValues([['日期', 'item']]);
  sh.getRange(5, split).setValue('分攤');
  sh.getRange(5, total).setValue('備註');
  sh.getRange(5, 1, 1, total).setFontWeight('bold').setBackground('#eef4fa');
  sh.getRange(2, p0, 3, n + 2).setNumberFormat('#,##0');

  var secs = ['住', '行', '吃', '玩', '買'];
  var r = 7;
  var day = function (k) { var d = new Date(start); d.setDate(d.getDate() + k); return d; };
  secs.forEach(function (s) {
    sh.getRange(r, 1).setValue(s).setFontWeight('bold');
    r++;
    if (T.sample && s === '住') {
      // 沒填日期 = 行前就付的；分攤空白 = 所有人平分
      sh.getRange(r, 2).setValue('（範例）飯店訂金');
      sh.getRange(r, p0).setValue(12000);
      sh.getRange(r, total).setValue('分攤空白就是大家平分');
      r++;
    }
    if (T.sample && s === '吃') {
      sh.getRange(r, 1).setValue(day(0));
      sh.getRange(r, 2).setValue('（範例）拉麵');
      sh.getRange(r, Math.min(p0 + 1, pN)).setValue(800);
      if (n >= 2) sh.getRange(r, split).setValue(P.slice(0, 2).join(','));
      sh.getRange(r, total).setValue('只有前兩個人吃 → 分攤寫他們的名字');
      r++;
    }
    r++; // 每個分類下面留一列空白
  });
  sh.getRange(6, 1, Math.max(1, r - 6), 1).setNumberFormat('yyyy-mm-dd');
  sh.getRange(6, p0, Math.max(1, r - 6), n).setNumberFormat('#,##0');
  sh.setFrozenRows(5);
  sh.setColumnWidth(2, 160);
  sh.setColumnWidth(total, 220);
}

/** 吃 / 景點：第 1 列標題；A 欄有字、其他空白的列是分類；名稱放「Google map link」欄，可以加連結 */
function tplPlaces_(eat, spot, T) {
  eat.getRange(1, 1, 1, 4).setValues([['地點', 'Google map link', '名稱 in 當地語言', 'Address']]);
  spot.getRange(1, 1, 1, 6).setValues([['地點', 'Google map link', '名稱 in 當地語言', '與飯店距離', '交通時間', 'Address']]);
  [eat, spot].forEach(function (sh) {
    sh.getRange(1, 1, 1, sh.getLastColumn()).setFontWeight('bold').setBackground('#eef4fa');
    sh.setFrozenRows(1);
    sh.setColumnWidth(2, 220);
  });
  if (!T.sample) return;
  var city = T.region || '';
  eat.getRange(3, 1).setValue('拉麵').setFontWeight('bold');
  eat.getRange(4, 1).setValue(city);
  eat.getRange(4, 2).setRichTextValue(tplLink_('一蘭 新宿中央東口店', '一蘭 新宿中央東口店'));
  eat.getRange(4, 3, 1, 2).setValues([['一蘭 新宿中央東口店', '東京都新宿区新宿3丁目34-11']]);
  eat.getRange(5, 1).setValue('甜點').setFontWeight('bold');
  eat.getRange(6, 1).setValue(city);
  eat.getRange(6, 2).setRichTextValue(tplLink_('淺草 浪花家', '浪花家総本店'));
  eat.getRange(6, 3).setValue('浪花家総本店');
  spot.getRange(3, 1).setValue('必去').setFontWeight('bold');
  spot.getRange(4, 1).setValue(city);
  spot.getRange(4, 2).setRichTextValue(tplLink_('東京鐵塔', '東京タワー'));
  spot.getRange(4, 3).setValue('東京タワー');
  spot.getRange(4, 6).setValue('東京都港区芝公園4丁目2-8');
}

/** 物品：每一列 A 欄是分類，右邊一格一個物品；第 1 列某一欄寫「須採購」，那欄往下是要買的東西 */
function tplPack_(sh, T) {
  var rows = [['證件', '護照', '機票', '信用卡', '日幣'], ['電器', '手機充電線', '行動電源', '萬用插頭'],
    ['衣服', '換洗衣物', '外套', '睡衣'], ['盥洗用品', '牙刷', '保養品'], ['藥品', '感冒藥', '腸胃藥']];
  var buyCol = 7;
  rows.forEach(function (row, i) { sh.getRange(i + 1, 1, 1, row.length).setValues([row]); });
  sh.getRange(1, 1, rows.length, 1).setFontWeight('bold');
  sh.getRange(1, buyCol).setValue('須採購').setFontWeight('bold');
  if (T.sample) sh.getRange(2, buyCol).setValue('暖暖包');
}

function tplPhrases_(sh, T) {
  sh.getRange(1, 1, 1, 3).setValues([['日文', '英文', '中文']]).setFontWeight('bold');
  if (T.sample) sh.getRange(2, 1, 4, 3).setValues([
    ['ありがとうございます', 'Thank you', '謝謝'], ['すみません', 'Excuse me', '不好意思'],
    ['これをください', 'I\'ll take this', '我要這個'], ['いくらですか', 'How much is it?', '多少錢？']]);
  sh.setColumnWidths(1, 3, 180);
}

function tplNotes_(sh, T) {
  // 每一列是一則備註：A 欄標題，右邊是內容或連結
  if (T.sample) sh.getRange(1, 1, 2, 2).setValues([['集合', '出發當天，起飛前 2 小時在機場集合'], ['緊急聯絡', '駐日代表處、保險公司電話可以寫在這']]);
  else sh.getRange(1, 1).setValue('（備註寫在這裡）');
  sh.setColumnWidth(1, 140);
  sh.setColumnWidth(2, 320);
}

/**
 * Google 地圖連結 → 座標：短網址（maps.app.goo.gl）先跟著轉址，網址裡有座標就用座標反查日文地址，
 * 沒有座標就用網址裡的地名去查。
 */
function geocodeLink_(url, geocoder) {
  var u = url;
  for (var hop = 0; hop < 6; hop++) {
    var host = (/^https?:\/\/([^/?#]+)/i.exec(u) || [])[1] || '';
    if (host === 'consent.google.com') { var c = /[?&]continue=([^&]+)/.exec(u); if (c) { u = decodeURIComponent(c[1]); continue; } }
    if (!/(^|\.)goo\.gl$|^g\.co$/.test(host)) break;
    try {
      var r = UrlFetchApp.fetch(u, { followRedirects: false, muteHttpExceptions: true });
      var loc = r.getHeaders()['Location'] || r.getHeaders()['location'];
      if (!loc) break;
      u = loc;
    } catch (err) { break; }
  }
  var full = u;
  try { full = decodeURIComponent(u.replace(/\+/g, ' ')); } catch (err) {}
  var n = '(-?\\d{1,3}(?:\\.\\d+)?)';
  var m = new RegExp('!3d' + n + '!4d' + n).exec(full)
    || new RegExp('[?&](?:q|query|ll|center|destination|daddr|sll)=' + n + ',\\s*' + n).exec(full)
    || new RegExp('@' + n + ',' + n).exec(full);
  var place = ((/\/place\/([^/@?]+)/.exec(full) || [])[1]) || ((/[?&](?:q|query|destination)=([^&]+)/.exec(full) || [])[1]) || '';
  try {
    if (m) {
      var lat = Number(m[1]), lng = Number(m[2]);
      var g = geocoder.reverseGeocode(lat, lng);
      return { lat: lat, lng: lng, addr: g.status === 'OK' && g.results.length ? g.results[0].formatted_address : place };
    }
    if (place && !/^https?:/i.test(place)) {
      var r2 = geocoder.geocode(place);
      if (r2.status === 'OK' && r2.results.length) {
        var g2 = r2.results[0];
        return { lat: g2.geometry.location.lat, lng: g2.geometry.location.lng, addr: g2.formatted_address };
      }
    }
  } catch (err) {}
  return null;
}
