// 網站設定：改完 commit + push，GitHub Actions 會自動重新部署
// iOS 15.0～15.3 沒有 Array.prototype.at（網頁用到 .at(-1)）
if (!Array.prototype.at) {
  Object.defineProperty(Array.prototype, 'at', { configurable: true, writable: true, value: function (i) {
    i = Math.trunc(i) || 0; if (i < 0) i += this.length; return this[i];
  } });
}
window.TRIP_CONFIG = {
  // 試算表的 ID（網址 /d/ 和 /edit 中間那段）
  SHEET_ID: '1NC5vkGhVcimTNqPaN_m3jVeIbp5TdrRCTcoCtTzp8lQ',

  // 部署 apps-script/WebApi.gs 後得到的網址（…/exec）。
  // 留空時網頁只讀 GitHub Actions 產生的快照，而且不能編輯。
  APPS_SCRIPT_URL: 'https://script.google.com/macros/s/AKfycbzR_Vmap4LntX0Ve2hKkiKxRHS-5qLRR98UjOj5fG_Vq-QPw6_Tzg4DJ4CnrTuv4sNifw/exec',

  // 日常用語「✨ 自動帶入」的翻譯服務（JoTrip 的 Cloudflare Worker，不用密碼，次數上限跟 JoTrip 共用）。
  // 留空就沒有這個按鈕，日常用語自己填
  PHRASE_API: 'https://tripkit-api.tripkit.workers.dev/api/phrase',

  // 網頁開著時每隔幾分鐘自動抓一次試算表（編輯中不會抓）
  REFRESH_MINUTES: 3,

  // 試算表讀不到標題時用的標題
  TITLE: '❄️2026冬遊北海道🇯🇵⛄',

  // 頁首場景：'auto' 依第一天的日期和地點自動選季節（北半球 12–2 月冬、3–5 春、6–8 夏、9–11 秋；
  // 南半球相反；熱帶一律夏天），也可以直接指定 'winter'、'spring'、'summer'、'autumn'
  SCENE: 'auto',

  // 天氣預報用的地點：區域文字裡出現這些關鍵字就用對應座標
  PLACES: {
    小樽: [43.1907, 140.9947],
    洞爺湖: [42.5655, 140.819], // 洞爺湖溫泉
    定山溪: [42.9655, 141.1635], // 要排在札幌前面（定山溪在札幌市南區，寫「札幌市定山溪」時才對得到）
    定山渓: [42.9655, 141.1635],
    札幌: [43.0618, 141.3545],
    千歲: [42.7752, 141.6923],
    函館: [41.7687, 140.7288],
    旭川: [43.7706, 142.365],
    富良野: [43.3421, 142.3832],
    二世谷: [42.8048, 140.6874],
    Niseko: [42.8048, 140.6874],
  },
};
