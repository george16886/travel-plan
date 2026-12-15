// 部署前的檢查（tools/deploy.js 會先跑這支）：node tools/test.js
//  - apps-script/ 的 .gs 和網站的 .js 都能被解析（語法正確）
//  - WebApi.gs 有 doGet / doPost，網站才讀寫得到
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
  const post = (b) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(b) } }).s);
  const go = (token, password) => post({ token, action: 'password', password });
  check(go('wrong', 'new-pass-2').auth === false && !wrote, '換密碼：舊密碼不對，不會改');
  check(!go('old-pass-1', 'short').ok && !go('old-pass-1').ok && !go('old-pass-1', 'x'.repeat(41)).ok && !wrote, '換密碼：新密碼太短、沒填、太長，不會改');
  check(go('old-pass-1', ' new-pass-2 ').changed && props.EDIT_TOKEN === 'new-pass-2', '換密碼：改成新密碼');
  check(go('old-pass-1', 'new-pass-3').auth === false && ctx.password_('old-pass-1', 'new-pass-3').auth === false && props.EDIT_TOKEN === 'new-pass-2', '換密碼：舊密碼失效，同時換也不會互相蓋掉');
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
