// 北海道網站的 Cloudflare Worker：只做日常用語「✨ 自動帶入」（中文 → 日文、英文、拼音）。
//  POST / {zh, lang（「日文」）, cc（'JP'）} → {ok, local, en, roman}；失敗 {ok:false, error}
// 沒有密碼，所以只收 ORIGINS 的網頁送來的請求，再加上每天的次數上限。
import { targetLang, translatePhrase } from './translate.js';

const PER_IP_PER_DAY = 60;
const PER_DAY = 300; // 一句大約 3 neurons；免費額度每天 10,000 neurons，是整個 Cloudflare 帳號共用的
const MAX_BODY = 2000;

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const allowed = env.ORIGINS.split(',').includes(origin);
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Origin',
      ...(allowed ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' } : {}) };
    const fail = (error, status = 400) => {
      console.log(JSON.stringify({ rejected: status, error })); // 不記句子內容和 IP
      return new Response(JSON.stringify({ ok: false, error }), { status, headers });
    };
    try {
      if (!allowed) return fail('這個服務只給北海道行程網站使用', 403);
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      if (req.method !== 'POST') return fail('只接受 POST', 405);
      if (Number(req.headers.get('Content-Length') || 0) > MAX_BODY) return fail('請求太大', 413);
      const text = await req.text();
      if (text.length > MAX_BODY) return fail('請求太大', 413);
      let body;
      try { body = JSON.parse(text); } catch { return fail('無法解析請求內容'); }
      const zh = String(body?.zh || '').replace(/\s+/g, ' ').trim();
      if (!zh) return fail('請先填中文');
      if (zh.length > 60) return fail('句子太長了，請在 60 個字以內');
      const L = targetLang(String(body.lang || ''), body.cc);
      if (!L) return fail('認不出目的地的語言，請自己填');
      if (!(await bump(env, 'ip:' + (await ipKey(req)), PER_IP_PER_DAY))) return fail('今天自動翻譯太多次了，請明天再試，或自己填', 429);
      if (!(await bump(env, 'all', PER_DAY))) return fail('今天的自動翻譯用完了，請明天再試，或自己填', 429);
      const card = await translatePhrase(env, L, zh);
      return card ? new Response(JSON.stringify({ ok: true, ...card }), { headers }) : fail('翻譯沒有成功，請再試一次，或自己填', 502);
    } catch (e) {
      console.error('phrase', e.message);
      return fail('翻譯沒有成功，請再試一次，或自己填', 502);
    }
  },
};

/** 今天的次數加 1，還在上限內就回傳 true；換日後的第一次順便刪掉以前的記錄 */
async function bump(env, k, limit) {
  const day = new Date().toISOString().slice(0, 10);
  const { n } = await env.DB.prepare(
    `INSERT INTO limits (k, day, n) VALUES (?1, ?2, 1)
     ON CONFLICT(k) DO UPDATE SET n = CASE WHEN day = ?2 THEN n + 1 ELSE 1 END, day = ?2 RETURNING n`).bind(k, day).first();
  if (k === 'all' && n === 1) await env.DB.prepare('DELETE FROM limits WHERE day < ?1').bind(day).run();
  return n <= limit;
}

/** IP 只存雜湊；IPv6 用前 64 位元算同一個來源 */
async function ipKey(req) {
  let ip = req.headers.get('CF-Connecting-IP') || 'local';
  if (ip.includes(':')) ip = ip.split(':').slice(0, 4).join(':');
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('travel-plan-ip|' + ip));
  return [...new Uint8Array(d)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
}
