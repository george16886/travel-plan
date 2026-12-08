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

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.geocode) return json_({ geo: geocode_(JSON.parse(p.geocode)) });
  return json_(readAll_());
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
    try {
      var r = geocoder.geocode(q);
      if (r.status === 'OK' && r.results.length) {
        var g = r.results[0];
        res = { lat: g.geometry.location.lat, lng: g.geometry.location.lng, addr: g.formatted_address };
      }
    } catch (err) {}
    if (res) props.setProperty(key, JSON.stringify(res));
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
  if (body.token !== token) return json_({ ok: false, error: '編輯密碼錯誤', auth: false });

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActive();
    var results = [];
    var conflicts = [];
    (body.ops || []).forEach(function (op, i) {
      var sh = ss.getSheetByName(op.sheet);
      if (!sh) { results.push({ i: i, ok: false, error: '找不到分頁 ' + op.sheet }); return; }
      if (SHEETS.indexOf(op.sheet) < 0) { results.push({ i: i, ok: false, error: '不允許修改這個分頁' }); return; }
      var r = applyOp_(sh, op);
      if (r.conflict) conflicts.push({ i: i, current: r.current });
      results.push(Object.assign({ i: i }, r));
    });
    SpreadsheetApp.flush();
    var data = readAll_();
    data.ok = true;
    data.results = results;
    data.conflicts = conflicts;
    return json_(data);
  } finally {
    lock.releaseLock();
  }
}

/**
 * 支援的操作（row / col 都從 1 開始）：
 *  {op:'set', sheet, row, col, v, l?, old?, clearLink?} 修改一格；old 與目前內容不同時視為衝突、不寫入
 *  {op:'append', sheet, col, startRow, v, l?}         在某一欄從 startRow 往下找第一個空格寫入
 *  {op:'insert', sheet, startRow, endRow?, cols:{col:{v,l}}, checkCols:[...]}
 *        在 startRow ~ endRow-1 之間找第一個 checkCols 都是空的列寫入；
 *        找不到就在 endRow 前插入一列（沒有 endRow 就加在最後）
 *  {op:'deleteRow', sheet, row, col, old}             刪除整列（col/old 用來確認刪的是同一筆）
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
    var check = op.checkCols && op.checkCols.length ? op.checkCols : cols;
    var target = 0;
    var end = op.endRow || sh.getLastRow() + 1;
    for (var r = op.startRow; r < end && !target; r++) {
      var empty = check.every(function (c) { return sh.getRange(r, c).getDisplayValue() === ''; });
      if (empty) target = r;
    }
    if (!target) {
      if (op.endRow) {
        sh.insertRowBefore(op.endRow);
        target = op.endRow;
      } else {
        target = sh.getLastRow() + 1;
      }
    }
    cols.forEach(function (c) {
      var cell = op.cols[c];
      write_(sh.getRange(target, c), cell.v, cell.l);
    });
    return { ok: true, row: target };
  }
  if (op.op === 'deleteRow') {
    var cur2 = cellJson_(sh.getRange(op.row, op.col));
    var v2 = cur2 ? cur2.v : '';
    if (v2 !== op.old) return { ok: false, conflict: true, current: v2 };
    sh.deleteRow(op.row);
    return { ok: true };
  }
  return { ok: false, error: '未知的操作 ' + op.op };
}

function write_(range, v, l, clearLink) {
  v = v === undefined || v === null ? '' : String(v);
  if (l && v !== '') {
    range.setRichTextValue(SpreadsheetApp.newRichTextValue().setText(v).setLinkUrl(l).build());
  } else if (clearLink && v !== '') {
    // 調換行程順序時，確保原本那格的連結不會留下來
    range.setRichTextValue(SpreadsheetApp.newRichTextValue().setText(v).build());
  } else if (v === '') {
    range.clearContent();
  } else {
    range.setValue(v);
  }
}

function readAll_() {
  var ss = SpreadsheetApp.getActive();
  var tz = ss.getSpreadsheetTimeZone();
  var out = { title: ss.getName(), updated: new Date().toISOString(), source: 'live', sheets: {} };
  SHEETS.forEach(function (name) {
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
  if (link) cell.l = link;
  if (formula) cell.f = 1;
  return cell;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
