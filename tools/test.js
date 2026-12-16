// 部署前的檢查（tools/deploy.js 會先跑這支）：node tools/test.js
//  - apps-script/ 的 .gs 和網站的 .js 都能被解析（語法正確）
//  - WebApi.gs 有 doGet / doPost，網站才讀寫得到
//  - 換密碼、住宿和交通的合併：用假的服務跑（tools/fake_sheet.js），不會連到真的試算表
//  - Apps Script 程式裡沒有寫死金鑰（金鑰、密碼放「指令碼屬性」）
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
let failed = 0;
const check = (ok, msg) => { console.log((ok ? '  ✓ ' : '  ✗ ') + msg); if (!ok) failed++; };

const gsFiles = fs.readdirSync(path.join(ROOT, 'apps-script')).filter((f) => f.endsWith('.gs')).map((f) => 'apps-script/' + f);
const jsFiles = ['config.js', 'app.js', 'icons.js', 'scene.js', 'share.js', 'print.js', 'sw.js'].filter((f) => fs.existsSync(path.join(ROOT, f)));

for (const file of [...gsFiles, ...jsFiles]) {
  const code = fs.readFileSync(path.join(ROOT, file), 'utf8');
  let err = '';
  try { new vm.Script(code, { filename: file }); } catch (e) { err = e.message; }
  check(!err, `${file} 語法${err ? '錯誤：' + err : '正確'}`);
}

const api = fs.readFileSync(path.join(ROOT, 'apps-script/WebApi.gs'), 'utf8');
check(/function doGet\s*\(/.test(api) && /function doPost\s*\(/.test(api), 'WebApi.gs 有 doGet 和 doPost');

for (const file of gsFiles) {
  const code = fs.readFileSync(path.join(ROOT, file), 'utf8');
  check(!/AIza[\w-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY/.test(code), `${file} 沒有寫死金鑰`);
}

// 換編輯密碼：用假的 Apps Script 服務跑 doPost（不連線）
{
  const props = { EDIT_TOKEN: 'old-pass-1' }, cache = {};
  let wrote = 0;
  const ctx = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: (k, v) => { props[k] = v; wrote++; } }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache[k] ?? null, put: (k, v) => { cache[k] = v; } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: { createTextOutput: (s) => ({ s, setMimeType() { return this; } }), MimeType: { JSON: 1 } },
  };
  vm.createContext(ctx); vm.runInContext(api, ctx);
  // 7-11、1/2 這種字要照原文存，不能變成日期；一般數字、日期照舊
  const text = ['7-11', '1/2', '50%', '10:30', '0912345678', '12345678901234567', '=1+1', 'TRUE', '1月2日', '$100', '7－11'];
  const raw = ['100', '-500', '12.5', '15,000', '2027-01-14', '晚餐', '✅ 散步', 'https://a.com/1', ''];
  const bad = [...text.filter((v) => !ctx.asText_(v)), ...raw.filter((v) => ctx.asText_(v))];
  check(!bad.length, `寫入 7-11、1/2 這種字時不會變成日期${bad.length ? `（不對的：${bad.join('、')}）` : ''}`);
  const post = (b) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(b) } }).s);
  const go = (token, password) => post({ token, action: 'password', password });
  check(go('wrong', 'new-pass-2').auth === false && !wrote, '換密碼：舊密碼不對，不會改');
  check(!go('old-pass-1', 'short').ok && !go('old-pass-1').ok && !go('old-pass-1', 'x'.repeat(41)).ok && !wrote, '換密碼：新密碼太短、沒填、太長，不會改');
  check(go('old-pass-1', ' new-pass-2 ').changed && props.EDIT_TOKEN === 'new-pass-2', '換密碼：改成新密碼');
  check(go('old-pass-1', 'new-pass-3').auth === false && ctx.password_('old-pass-1', 'new-pass-3').auth === false && props.EDIT_TOKEN === 'new-pass-2', '換密碼：舊密碼失效，同時換也不會互相蓋掉');
}

// 住宿、交通的合併（setStay）和插入列：用假的試算表跑 WebApi.gs
{
  const S = '行程表', x = (v) => (v ? { v } : null), row = (...v) => v.map(x);
  const fake = require('./fake_sheet.js')(api, { sheets: { [S]: {
    rows: [row('', '2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30'),
      row('路上交通', 'JR'), row('Price (NT$)', '100'), [],
      [x('住宿'), { v: '1 hour', f: 1 }, null, { v: '2 hours', f: 1 }], row('', '甲', '', '乙'), row('Price (NT$)', '10', '', '20')],
    merges: [4, 5, 6].flatMap((r) => [[r, 1, r, 2], [r, 3, r, 4]]) } } });
  const go = (...ops) => fake.post({ ops: ops.map((o) => ({ sheet: S, ...o })) });
  const stay = (col, nights, more) => ({ op: 'setStay', col, nights, r1: 5, r2: 7, label: '住宿', ...more });
  const spans = (j, r) => j.sheets[S].merges.filter((m) => m[0] === r).map((m) => m[1] + '-' + m[3]).sort().join();
  check(fake.get().kit === 4, 'WebApi.gs 告訴網頁可以改住宿和交通（kit 4）');
  let j = go(stay(2, 3));
  check(!j.results[0].ok && spans(j, 5) === '1-2,3-4', '改住幾晚：跟下一段住宿重疊就不動');
  check(!go(stay(2, 1, { r1: 4, r2: 6 })).results[0].ok, '改住幾晚：列已經移動過就不動');
  j = go(stay(2, 1), stay(4, 3));
  check(j.results.every((r) => r.ok) && spans(j, 5) === '3-5' && j.sheets[S].rows[4][1].f, '改住幾晚：縮短、延長都對，交通時間公式留著');
  j = go(stay(4, 1, { del: true }), { op: 'set', row: 6, col: 4, v: '', old: '乙' }, { op: 'set', row: 7, col: 4, v: '', old: '20' });
  check(spans(j, 4) === '' && j.sheets[S].rows[4].length === 2 && j.sheets[S].rows[5][1].v === '甲' && j.sheets[S].rows[5].length === 2, '刪除住宿：合併、公式、文字都清掉，別段不受影響');
  check(go({ op: 'setStay', col: 2, nights: 2, r1: 2, r2: 2, old: '租車' }).conflicts.length === 1 && spans(fake.get(), 1) === '', '合併交通：那格的文字對不上就不動');
  j = go({ op: 'insert', startRow: 4, endRow: 4, cols: { 1: { v: 'Price (NT$)' } } }, { op: 'insert', startRow: 4, endRow: 4, cols: { 3: { v: '租車' } } },
    { op: 'setStay', col: 3, nights: 2, r1: 4, r2: 4 });
  check(j.sheets[S].rows[3][2].v === '租車' && spans(j, 3) === '2-3' && j.sheets[S].rows[6][0].v === '住宿', '新增一段交通：插在住宿前面，租車可以合併好幾天');
}

// 一批修改裡有一項丟錯：只回報那一項，其他照存；同一批重送不會再寫一次
{
  const fake = require('./fake_sheet.js')(api, { sheets: { 備註: { rows: [[{ v: '標題' }]], merges: [] } } });
  const send = () => fake.post({ batch: 'b1', ops: [{ op: 'append', sheet: '備註', col: 1, startRow: 1, v: '甲' }, { op: 'set', sheet: '備註', row: 0, col: 1, v: 'x' }, { op: 'append', sheet: '備註', col: 1, startRow: 1, v: '乙' }] });
  const j = send(), again = send();
  check(j.ok && j.results.map((r) => r.ok).join() === 'true,false,true', '存檔：一項丟錯只回報那一項，前後都照存');
  check(again.dup && again.sheets['備註'].rows.map((r) => r[0]?.v).join() === '標題,甲,乙', '存檔：同一批重送不會變兩筆');
}

// 住宿的「從上一站約多久」公式：用跟真的試算表一樣的寫法
{
  const S = '行程表', x = (v) => (v ? { v } : null), F = (f) => ({ v: '1 hour', f });
  const fake = require('./fake_sheet.js')(api, { sheets: { [S]: {
    rows: [['', '2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30'].map(x), ['路上交通', 'JR', '', '租車 A → B'].map(x), [x('Price (NT$)')], [],
      [x('住宿'), F('=GOOGLEMAPS_DURATION(A6, B8, "transit")'), null, F('=GOOGLEMAPS_DURATION(B8, D8, "driving")')],
      ['機場', '甲', '', '乙'].map(x), [x('酒店')], ['地址', '甲地', '', '乙地'].map(x), [x('Price (NT$)')]],
    merges: [[1, 3, 1, 4]] } } });
  const go = (...ops) => { const j = fake.post({ ops: ops.map((o) => ({ sheet: S, ...o })) }); if (j.results.some((r) => !r.ok)) console.log(j.results); };
  const stay = (col, more) => ({ op: 'setStay', col, nights: 1, r1: 5, r2: 9, label: '住宿', ...more });
  const set = (row, col, v, old = '') => ({ op: 'set', row, col, v, old });
  const f = (c) => fake.formula(S, 5, c).replace('GOOGLEMAPS_DURATION', '');
  go(stay(6), set(6, 6, '丙'));
  check(!f(6), '交通時間：沒有地址就先不加公式');
  go(set(8, 6, '丙地'));
  check(f(6) === '=(D8, F8, "transit", "auto")' && f(2) === '=(A6, B8, "transit")' && f(4) === '=(B8, D8, "driving")', '交通時間：補上地址就自動加，原本的公式不動');
  go(stay(3), set(6, 3, '丁'), set(8, 3, '丁地'));
  check(f(3) === '=(B8, C8, "transit", "auto")' && f(4) === '=(C8, D8, "driving")', '交通時間：中間插入一間，下一間改從它算');
  go(stay(2, { del: true }), set(6, 2, '', '甲'), set(8, 2, '', '甲地'));
  check(!f(2) && f(3) === '=(A6, C8, "transit", "auto")' && f(4) === '=(C8, D8, "driving")', '交通時間：刪掉第一間，下一間改從機場算');
  go({ op: 'setStay', col: 4, nights: 3, r1: 2, r2: 2 });
  check(f(6) === '=(D8, F8, "driving", "auto")', '交通時間：租車延長到那天，改成算開車');
  go(set(2, 4, '', '租車 A → B'));
  check(f(6) === '=(D8, F8, "transit", "auto")' && f(4) === '=(C8, D8, "driving")', '交通時間：租車刪掉，自動加的改回大眾運輸，自己寫的不動');
}

// 日常用語（phrases.js 是 ES 模組，用 import 載入）
const { pathToFileURL } = require('url');
import(pathToFileURL(path.join(ROOT, 'phrases.js')).href).then((m) => {
  const P = m.phraseList('JP');
  check(P && P[0][0] === '日文' && P[1].length === 11 && P[1].every((r) => r[0] && r[1] && r[2]), 'phrases.js 的日文常用語完整');
}).catch((e) => check(false, 'phrases.js 載入失敗：' + e.message))
// 建議行李（packlist.js 也是 ES 模組）
.then(() => import(pathToFileURL(path.join(ROOT, 'packlist.js')).href)).then((m) => {
  const all = m.packList({ cc: 'JP', start: '2026-12-26', days: 15 }).flat();
  check(['發熱衣', '手套', '暖暖包'].every((v) => all.includes(v)) && !all.some((v) => /轉接頭/.test(v)), 'packlist.js 的日本冬天建議行李完整');
}).catch((e) => check(false, 'packlist.js 檢查失敗：' + e.message)).then(() => {
if (failed) { console.error(`\n${failed} 項沒通過`); process.exit(1); }
console.log('\n全部通過');
});
