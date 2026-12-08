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
 *  {op:'addSection', sheet:'記帳', name}              記帳新增分類，並更新各分類小計公式
 *  {op:'moveRow', sheet, row, col, old, startRow, endRow?, checkCols?} 整列搬到另一個範圍（記帳改分類）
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
    var target = findTargetRow_(sh, op.startRow, op.endRow, op.checkCols && op.checkCols.length ? op.checkCols : cols).row;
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
    sh.getRange(at, 1).setValue(name);
    sectionTotals_(sh, lay.first, lay.people, lay.totalCol);
    return { ok: true, row: at };
  }
  if (op.op === 'moveRow') {
    // 記帳改分類：把整列（值、連結、格式）搬到目標分類，再刪掉原本那列
    var src = op.row;
    var cur3 = cellJson_(sh.getRange(src, op.col));
    if ((cur3 ? cur3.v : '') !== op.old) return { ok: false, conflict: true, current: cur3 ? cur3.v : '' };
    var t = findTargetRow_(sh, op.startRow, op.endRow, op.checkCols || [op.col]);
    if (t.inserted && t.row <= src) src++; // 在上面插了一列，原本那列往下移
    var width = sh.getLastColumn();
    sh.getRange(src, 1, 1, width).copyTo(sh.getRange(t.row, 1, 1, width));
    sh.deleteRow(src);
    return { ok: true, row: t.row > src ? t.row - 1 : t.row };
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

/** 在 startRow ~ endRow-1 找第一個 checkCols 都空白的列；找不到就在 endRow 前插入一列（沒有 endRow 就用最後面） */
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
