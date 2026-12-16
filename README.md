# ❄️2026冬遊北海道🇯🇵⛄

<p align="center">
  <a href="https://george16886.github.io/travel-plan/"><img alt="打開網站" src="https://img.shields.io/badge/%F0%9F%8C%90%20%E6%89%93%E9%96%8B%E7%B6%B2%E7%AB%99-e2574c?style=for-the-badge"></a>
  <a href="https://george16886.github.io/travel-plan/help.html"><img alt="使用說明" src="https://img.shields.io/badge/%F0%9F%93%96%20%E4%BD%BF%E7%94%A8%E8%AA%AA%E6%98%8E-2f80c9?style=for-the-badge"></a>
  <a href="#從範本開始做自己的旅行網頁"><img alt="做自己的旅行網頁" src="https://img.shields.io/badge/%F0%9F%A7%B3%20%E5%81%9A%E8%87%AA%E5%B7%B1%E7%9A%84%E6%97%85%E8%A1%8C%E7%B6%B2%E9%A0%81-1f9d6b?style=for-the-badge"></a>
  <a href="https://portaly.cc/george16886/support"><img alt="請作者喝杯咖啡" src="https://img.shields.io/badge/%E2%98%95%20%E8%AB%8B%E4%BD%9C%E8%80%85%E5%96%9D%E6%9D%AF%E5%92%96%E5%95%A1-f6c453?style=for-the-badge"></a>
</p>
<p align="center">
  <a href="https://george16886.github.io/travel-plan/#plan/all"><img alt="日期範圍" src="https://img.shields.io/endpoint?style=for-the-badge&url=https%3A%2F%2Fgeorge16886.github.io%2Ftravel-plan%2Fdata%2Fbadge-range.json"></a>
  <a href="https://george16886.github.io/travel-plan/#money"><img alt="倒數天數" src="https://img.shields.io/endpoint?style=for-the-badge&url=https%3A%2F%2Fgeorge16886.github.io%2Ftravel-plan%2Fdata%2Fbadge-countdown.json"></a>
</p>

把一份 Google 試算表變成手機好用的旅行網頁：行程、記帳分帳、美食景點、行李清單都在一起，網頁上改的東西會直接存回試算表。

旅伴怎麼用，看[使用說明](https://george16886.github.io/travel-plan/help.html)。這份 README 是給維護網站、或想自己架一個的人看的。

**目錄**

- [功能](#功能)
- [和 JoTrip 的差別](#和-jotrip-的差別)
- [試算表的格式](#試算表的格式)
- [從範本開始做自己的旅行網頁](#從範本開始做自己的旅行網頁)
- [開啟網頁編輯功能](#開啟網頁編輯功能)
- [更新 Apps Script](#更新-apps-script)
- [日常用語自動翻譯（選用）](#日常用語自動翻譯選用)
- [運作方式和檔案](#運作方式和檔案)
- [本機開發](#本機開發)
- [隱私與安全](#隱私與安全)

## 功能

**記帳（首頁）**
- **今天卡片**：出發前顯示倒數；旅途中顯示今天的天氣、日出日落、下一站（一鍵導航）、今天的行程打勾、今晚住宿（一鍵回住宿）。
- **我是誰**：每支手機選一次自己的名字，記帳時付款人自動帶入，並顯示自己「要付 / 要收多少」。
- **記一筆**：可以用日圓記帳，依即時匯率（open.er-api.com，6 小時更新一次，可手動改成刷卡匯率）換算成台幣存進試算表，備註留下日圓金額和匯率。
- **分攤**：每筆可以選哪幾個人分，空白就是全員平分；網頁和試算表公式都照實際分攤計算。
- **結算**：算出每人已付、應付、差額和「誰給誰多少」，按 📤 分享結算可以直接傳到 LINE。
- 明細可以依日期或依分類看；分類可以在網頁上新增、改名，支出可以換分類。

**行程**
- 總覽：全部天數、航班、住宿、整趟交通，以及一張每天不同顏色的大地圖（沒有地點的日子會標出來）。
- 每日：天氣、日出日落、主題、行程打勾（存成試算表裡的「✅」）、今日地圖（住宿 → 1 → 2 → …，可一鍵用 Google 地圖導航整條路線）、住宿、交通、附近的美食景點（可一鍵排入當天）。
- **交通**：一天可以有好幾段，每段費用分開。寫成「A → B」就有 Google 地圖路線按鈕，依交通方式查大眾運輸或開車；租車可以橫跨好幾天，會提醒取車、還車和日本自駕要注意的事。
- **誰先回家**：大家搭不同天的飛機回台灣時，每天顯示誰今天回家、誰還在。
- **一鍵記帳**：住宿和交通有價格、還沒記過帳，就會出現「💰 記到帳上」，自動帶入日期、項目、金額和訂房或車票連結；有人先回家時，分攤預設只選還在的人。
- 手機上可以左右滑打勾、刪除，長按改內容或拖曳排序；編輯模式下可以用 ↑↓ 調整順序。
- **編輯模式可以新增、刪除住宿、交通和航班**，也能改住幾晚、租車幾天，網頁會自動合併試算表的儲存格。

**美食景點**
- 搜尋，依日期 / 美食或景點 / 分類 / 地區篩選，地圖跟著篩選結果變。
- 每個地點可以看地圖、導航、加入某一天的行程。
- 📍 **地圖位置要準，最好貼 Google 地圖連結**：在 Google 地圖找到那個地方 → 「分享」→ 複製連結，貼到地址或「Google 地圖連結」欄（短網址也可以），就會精準到門牌；只打店名的話，小店常常只查得到在哪個鄉鎮。

**行李**
- 依分類列出，打勾只存在自己的手機；不用進編輯模式就能新增物品和分類。
- **出發前要辦**：入境登記、eSIM、換錢、保險等，不算在打包進度裡；有租車會自動多一項辦駕照日文譯本。
- **補上建議行李**：依目的地和季節列出清單裡還沒有的，自己勾要補哪些。

**更多**
- **備註**：照試算表顯示，連結會變成可點的按鈕。
- **日常用語**：一鍵帶入 11 句日文和拼音；點一句打開單字卡，大字給店員看，左右滑換句子，也能用手機內建的語音唸出來。自己加句子只要打中文，按「✨ 自動帶入」就用 AI 翻好日文、英文、拼音，看過再新增。
- **外觀**：經典、繪本風、像素風、素描風、手繪風、梵谷風，可以設整趟旅行的預設，也可以每支手機各自選。

**隨處可用**
- 🚕 **給司機看**：全螢幕大字顯示日文地名、地址和「ここまでお願いします」。
- **分享圖 / 列印**：把一天或整趟行程做成 IG 限時動態、貼文大小的圖；也可以印成 A4 黑白版面或存 PDF。
- **季節場景**：頁首依旅遊地點和季節自動換裝：冬天下雪配雪人、春天櫻花瓣、夏天海和刨冰、秋天楓葉（南半球季節相反，熱帶一律夏天）。
- **可以加到手機主畫面**，像 App 一樣打開。

**存檔和離線**
- 網頁開著時每 3 分鐘抓一次試算表，別人改的會自動出現。
- 沒網路時可以看上次載入的內容；這時的修改先留在手機裡，有網路再自動送出，不會重複記。
- 新增表單打到一半遇到畫面更新，字會留著；還沒按「新增」就關掉網頁的話不會留。
- 編輯密碼打錯或換過時，剛才的修改也會留著，輸入對的密碼就補存。
- 兩個人改到同一格時，先存的算數，後存的人會看到提示和最新內容。

## 和 JoTrip 的差別

[JoTrip](https://george16886.github.io/jotrip/) 是同一套網頁的通用版：任何人都能建立旅行，哪個國家都能去。旅途中用的功能兩邊幾乎一樣（記帳分攤、每日行程、交通、誰先回家、一鍵記帳、美食景點、給司機看、行李、日常用語、六種外觀、分享圖、列印、離線補存），差別在下面：

| | 這個網站 | JoTrip |
| --- | --- | --- |
| 適合 | 想自己架站、自己改程式 | 只想要一個旅行網頁 |
| 建立 | Fork 這個 repo，再設定試算表，約 15 分鐘 | 在首頁填表，約 30 秒；也可以用自己的 Google 試算表，約 3 分鐘 |
| 需要的帳號 | Google 和 GitHub | 不用；用試算表的話要 Google |
| 旅行數量 | 一個網站一趟 | 很多趟，每趟有自己的網址 |
| 國家和貨幣 | 日本，日圓換台幣 | 依目的地自動判斷，記帳貨幣可以選 |
| 資料放在 | 自己的 Google 試算表 | JoTrip 的伺服器，或自己的 Google 試算表 |
| 保留多久 | 自己決定 | 伺服器上的在旅程結束 30 天後自動刪除；自己的試算表不會 |
| 改日期、成員 | 在試算表改 | 網頁上就能改（以前建的試算表要先更新 `WebApi.gs`） |
| 換編輯密碼 | 網頁上就能改；忘記時在 Apps Script 改 | 網頁上就能改（以前建的試算表要先更新 `WebApi.gs`）；忘記時，首頁建立的救不回來，用試算表的從試算表選單改 |
| 日常用語「✨ 自動帶入」 | 翻成日文；自己架站的話要[另外設定](#日常用語自動翻譯選用) | 依目的地翻成當地語言，不用設定 |
| 同一天或前後兩天有好幾班飛機 | 放不下 | 可以 |
| 連不到後端時 | 先看 GitHub 上每 30 分鐘更新的快照 | 看這支手機上次載入的內容 |
| 備份 | 試算表的版本記錄 | 都可以在網頁上下載備份；用試算表的還有版本記錄 |

## 試算表的格式

網頁依照 A 欄的標籤和第 1 列的標題找資料，所以可以在中間加列，但**標籤文字不要改**：

| 分頁 | 讀取方式 |
| --- | --- |
| 行程表 | 第 1 列是日期（每欄一天），A 欄是標籤，寫法看[下面](#行程表的寫法) |
| 吃 / 景點 | 第 1 列是欄位名稱：`地點`、`Google map link`（名稱，可加連結）、`名稱 in 當地語言`、`Address`，景點另外有 `與飯店距離`、`交通時間`。只有 A 欄有字的列是分類（例如 居酒屋、壽司店） |
| 記帳 | 第 1 列是成員名字和 `TOTAL`；第 2～4 列是應付 / 已付 / 差額公式；B 欄寫著 `item` 的那一列是標題列（A 欄 `日期`、`分攤` 欄）。之後 A 欄有字、B 欄空白的列是分類，其餘每列一筆支出：A 欄日期（空白 = 行前），金額填在付錢那個人的欄位，`分攤` 欄填要分的人（例如 `Yong,Sophia`，空白 = 全員平分），`TOTAL` 欄是備註 |
| 物品 | 每一列 A 欄是分類，右邊每一格是一個物品。第 1 列寫著 `須採購` 的那一欄，往下是另一張購物清單 |
| 備註 | 每一列一則，A 欄標題，右邊是內容或連結 |
| 日常用語 | 第 1 列 `日文`、`英文`、`中文`、`拼音`（可以沒有），之後每列一句 |
| 設定 | 不用自己建。第一次在網頁設定整趟旅行的外觀時會自動新增 |

**常要改的東西**

- **改日期**：改「行程表」第 1 列。每天的內容留在原本那一欄，所以每一天的日期都要一起改；多玩一天就在最後一天右邊那欄填日期。
- **改成員名字**：改「記帳」第 1 列，再把「分攤」欄和「行程表」航班上面寫過的舊名字一起改掉，不然對不到人。每支手機的「我是誰」也要重選。
- **加減成員**：會動到記帳公式。在「記帳」成員那幾欄中間插入或刪除一欄（新增的話，第 3 列「已付」的公式從旁邊那欄複製過來），再執行一次 [`setupExpenseSplit`](#記帳公式舊試算表升級用)。
- **換編輯密碼**：「更多」頁最下面按「🔑 更改編輯密碼」（要輸入現在的密碼）。忘記的話，改 Apps Script 指令碼屬性的 `EDIT_TOKEN`，不用重新部署。
- **貼 Google 地圖連結**：Google 問要不要換成智慧型方塊時，選不要。Apps Script 讀不到方塊裡的網址，要等 GitHub 更新快照（約半小時）才補得回來。

### 行程表的寫法

| A 欄標籤 | 這一列和下面幾列 |
| --- | --- |
| `區域` | 當天在哪裡，天氣、日出日落和附近的美食景點靠這個。換地方住的那天寫成 `小樽市 -> 洞爺湖町` |
| `天上交通` | 這一列寫誰搭這班（可以空白）；下面 4 列依序是航空公司 / 航班號碼、時間、機場、航廈 |
| `路上交通` | 從這一列開始寫第一段交通，到 `Price (NT$)` 那一列為止 |
| `住宿` | 這一列是從上一站過來的時間，下一列是住宿名稱，接著是 `酒店`（簡稱）、`地址`、`人數`、`Price (NT$)` |
| `行程` | 這一列是當天主題，下面每一格一個行程，可以加 Google 地圖連結 |

下面這些在網頁的編輯模式都能新增和刪除，合併儲存格也會自動處理；想直接改試算表再看這裡。

**航班**：左右兩欄一組，左邊出發、右邊抵達，所以每班會佔「那天」和「下一欄」。同一天或前後兩天的兩班會互相蓋到，目前放不下。

**誰搭哪班**：名字寫在航空公司上面那一格，要和「記帳」的成員一樣，多人寫成 `小明、小華`。有兩班以上回台灣的航班時，網頁才會顯示誰先回家（抵達機場要看得出是台灣，例如 `台北市 (TPE)`）；只剩一班沒寫名字，其他人就算搭那一班。

**交通**：一段可以寫很多列，同一天有好幾段就往下接。例如先搭 JR 再租車：

| | 12/29 | 12/30 | 12/31 |
| --- | --- | --- | --- |
| **路上交通** | JR 快速 小樽 → 札幌 | | |
| **Price (NT$)** | （這段的費用） | | |
| | 租車 札幌 → 洞爺湖（合併到還車那天） | ← | ← |
| | 取車 11:00 | | 還車 18:00 |
| **Price (NT$)** | （租車的費用） | | |

- 寫成 `A → B` 才有路線按鈕；圖示和開車 / 大眾運輸是看文字裡的 JR、巴士、租車、計程車這些字。
- 最後一段忘了寫 `Price (NT$)` 也會顯示，只是沒有費用。

**住宿**：名稱、地址、價格等每一列都橫向合併，住幾晚就合併幾格。從上一站過來的時間可以自己填，或用 `=GOOGLEMAPS_DURATION(上一間地址, 這間地址, "driving")` 自動算（大眾運輸用 `"transit"`）。在網頁新增有地址的住宿會自動加上（結尾多一個 `"auto"`，開車或大眾運輸跟著那天有沒有租車）；中間多了或少了一間，下一間的起點也會跟著改；這個公式不在 `WebApi.gs` 裡，要另外加上 [labnol 的 Google Maps 公式](https://labnol.org/google-maps-formulas-for-sheets-200817)。

## 從範本開始做自己的旅行網頁

> 不需要自己架站的話，用 [JoTrip](https://george16886.github.io/jotrip/) 比較快，看[和 JoTrip 的差別](#和-jotrip-的差別)。

不用照著別人的試算表改，用 `setupTemplate` 可以在一份**空白**試算表裡自動建好所有分頁、欄位、記帳公式和範例資料。

**A. 複製網站**
1. 在 GitHub 按 **Fork**，複製這個 repo 到自己的帳號。
2. 到自己 repo 的 **Settings → Pages**，Source 選 **GitHub Actions**。
3. 點上方 **Actions** 分頁，按 **I understand my workflows, go ahead and enable them**。Fork 出來的 repo 預設不會跑 Actions，不開的話不會部署，也不會每 30 分鐘更新。

**B. 建立試算表**
1. 開一份新的空白 Google 試算表 → **擴充功能 → Apps Script**。
2. 把 [`apps-script/WebApi.gs`](apps-script/WebApi.gs) 整份貼上，取代原本的內容。
3. 找到檔案下方的 `TEMPLATE`，改成自己的旅行：

   ```js
   var TEMPLATE = {
     title: '我的旅行',                       // 試算表名稱，也是網頁標題
     start: '2027-03-01',                      // 出發日
     days: 5,                                  // 共幾天
     people: ['小明', '小華', '小美', '阿強'],  // 成員（記帳用，最多 8 人）
     region: '東京都',                          // 每天預設的「區域」
     sample: true,                             // 要不要放範例資料
   };
   ```
4. 儲存，上方函式選單選 **`setupTemplate`** → **執行**，第一次要授權。執行記錄出現「✅ 範本建好了」就完成了。
   - 只能在空白試算表執行：同名分頁裡已經有資料時會直接停下來，不會覆蓋。
   - 範例資料標明「範例」，看懂格式後直接改掉或刪掉。
5. 照下面[開啟網頁編輯功能](#開啟網頁編輯功能)的第 3～4 步，設定 `EDIT_TOKEN` 並部署網頁應用程式，拿到 `/exec` 網址。
6. 試算表右上 **共用 → 一般存取權** 改成「知道連結的任何人」可以**檢視**（GitHub 每 30 分鐘抓一次快照要用）。

**C. 改設定**

改 [`config.js`](config.js)，commit 並 push（在 GitHub 網頁上按 ✏️ 直接改也可以）：
- `SHEET_ID`：試算表網址 `/d/` 和 `/edit` 中間那段
- `APPS_SCRIPT_URL`：上面拿到的 `/exec` 網址
- `TITLE`：旅行名稱
- `PLACES`：要去的城市和座標，例如 `東京: [35.68, 139.76]`。「區域」欄的文字出現這些關鍵字，才會顯示天氣和日出日落，也用來判斷季節場景。
- `SCENE`（可不改）：預設 `'auto'` 依出發月份和地點自動選季節；想固定的話填 `'winter'`、`'spring'`、`'summer'` 或 `'autumn'`。
- `PHRASE_API`：**先改成空的 `''`**。原本的網址只收這個網站的請求，Fork 的網站按了會失敗。想要「✨ 自動帶入」再看[日常用語自動翻譯](#日常用語自動翻譯選用)。

約 1 分鐘後，網站就在 `https://你的帳號.github.io/repo名稱/`。

> 這個網站是為日本寫的。去其他國家要改程式：`WebApi.gs` 的 `geocode_`（用日文查日本地址），以及 `app.js` 裡的日圓匯率、`tripCountry`（出發前要辦、日常用語、建議行李）、「給司機看」的日文和自駕提醒 `CAR_TIPS`。嫌麻煩就用 JoTrip。

## 開啟網頁編輯功能

已經有試算表（不是用範本建的）時，照這裡做一次：

1. 打開試算表 → **擴充功能 → Apps Script**。
2. 左側「檔案」旁按 **＋ → 指令碼**，命名為 `WebApi`，把 [`apps-script/WebApi.gs`](apps-script/WebApi.gs) 的內容整份貼上，然後儲存。
   如果專案裡原本有 `Code.gs`（例如提供 `=GOOGLEMAPS_DURATION()` 公式的程式），**不要覆蓋它**，兩個檔案可以並存。
3. 左側 **專案設定（齒輪）→ 指令碼屬性 → 新增指令碼屬性**：
   - 屬性：`EDIT_TOKEN`
   - 值：自己想一組編輯密碼（要分享給一起編輯的旅伴，建議 12 字以上）
4. 右上 **部署 → 新增部署作業**，按齒輪選 **網頁應用程式**：
   - 執行身分：**我**
   - 誰可以存取：**所有人**

   按「部署」並完成授權。授權時若出現「Google 尚未驗證這個應用程式」，點「進階 → 前往（不安全）」，因為這是你自己的程式碼。最後複製 **網頁應用程式網址**（結尾是 `/exec`）。
5. 把網址填進 [`config.js`](config.js) 的 `APPS_SCRIPT_URL`，commit 並 push，約 1 分鐘後網頁就會更新。

## 更新 Apps Script

repo 裡的 `apps-script/WebApi.gs` 有更新時，可以用指令自動部署，或在網頁上手動貼。

### 用指令部署（clasp）

第一次要先做：

1. 到 <https://script.google.com/home/usersettings> 開啟「Google Apps Script API」。
2. 執行 `npx @google/clasp@2.4.2 login`，用試算表擁有者的 Google 帳號登入。憑證存在家目錄的 `.clasprc.json`，不要 commit。
3. 把 `deploy.example.json` 複製成 `deploy.json`（已在 `.gitignore`），填入：
   - `scriptId`：Apps Script →「⚙️ 專案設定」→ ID
   - `webappDeploymentId`：`config.js` 的 `APPS_SCRIPT_URL` 裡 `/s/` 和 `/exec` 中間那段

之後每次：

```bash
node tools/deploy.js          # 先跑 tools/test.js，再推 WebApi.gs、把網頁應用程式換到新版本（網址不變）
```

- 線上的 `appsscript.json`（時區、權限、網頁應用程式設定）會保留，不會被 repo 蓋掉。
- `keep` 列的線上檔案（`Code.gs`，行程表的 `=GOOGLEMAPS_DURATION()` 公式要靠它）會原封不動保留。
- 線上有其他 repo 沒有的程式檔時會先停下來列出來，因為 push 會刪掉它們；確認可以刪再加 `--force`。
- 不會動到觸發條件、指令碼屬性（`EDIT_TOKEN`、金鑰）和試算表內容。用到新的權限時，要在 Apps Script 網頁上執行一次函式手動同意。
- 部署和 `git push` 是兩件事，各自做。

### 手動更新

1. 打開 Apps Script 的 `WebApi.gs`，全選後換成 repo 裡最新的內容，然後儲存。
2. 選 **部署 → 管理部署作業 → ✏️ 編輯 → 版本選「新版本」→ 部署**。網址不會改變，`config.js` 不用動。

只是在編輯器裡執行函式（例如 `setupExpenseSplit`）的話，不用重新部署。

### 記帳公式（舊試算表升級用）

用範本建的試算表已經設定好了，不用做這一步。

舊的試算表可以執行 `setupExpenseSplit`，把「記帳」分頁改成依「分攤」欄計算：
- 第 2 列：每人應付（依分攤）
- 第 4 列：已付減應付
- 每個分類標題列的 `TOTAL` 欄：這個分類的總花費
- 分攤欄會移到最後一位成員右邊（例如 G 欄）

新增分類或移動標題列後，再執行一次即可。執行後到「執行記錄」確認出現「✅ 公式已更新」。

## 日常用語自動翻譯（選用）

「✨ 自動帶入」的翻譯放在 [`worker/`](worker/)，是一個小的 Cloudflare Worker，用 Workers AI 翻譯，再用一個 D1 資料庫記每天的次數。不設定也沒關係，`PHRASE_API` 留空就不會出現這個按鈕，日常用語照樣可以自己填。

**在自己的 Cloudflare 架一個**（免費帳號就可以，指令都在 `worker/` 資料夾裡執行）：

1. `npx wrangler login` 登入，再用 `npx wrangler whoami` 查 Account ID，填進 `wrangler.toml` 的 `account_id`。一個登入可能看得到好幾個帳號，要選對。
2. 把 `ORIGINS` 改成自己的網站，只寫到網域，例如 `https://你的帳號.github.io`；有好幾個就用逗號隔開。
3. `npx wrangler d1 create travel-plan-api`，把它給的 `database_id` 填進 `wrangler.toml`。
4. `npx wrangler d1 execute travel-plan-api --remote --file schema.sql` 建立資料表。
5. `npx wrangler deploy`，把最後出現的 `https://….workers.dev` 網址填進 `config.js` 的 `PHRASE_API`，commit 並 push。

- 次數上限：同一個 IP 每天 60 句，全部加起來每天 300 句，台灣時間早上 8 點重新計算。要改的話，改 `worker/src/index.js` 的 `PER_IP_PER_DAY`、`PER_DAY`。Workers AI 的免費額度是整個 Cloudflare 帳號共用的。
- 之後改了 `worker/` 裡的東西、或 `phrases.js` 的語言清單，要再執行一次 `npx wrangler deploy`；`git push` 不會更新它。

## 運作方式和檔案

```
Google 試算表 ──(Apps Script WebApi.gs)──▶ 網頁即時讀寫
      │
      └──(每 30 分鐘匯出 xlsx)──▶ GitHub Actions ──▶ data/snapshot.json ──▶ GitHub Pages

網頁「✨ 自動帶入」──▶ Cloudflare Worker（worker/）──▶ Workers AI ──▶ 填回表單，按「新增」才存進試算表
```

網頁優先向 Apps Script 讀即時資料，連不到時才用快照。寫入一律經過 Apps Script，需要編輯密碼（`EDIT_TOKEN`）。

| 檔案 | 用途 |
| --- | --- |
| `index.html`、`app.js`、`styles.css` | 網頁本體（純 JavaScript，沒有建置步驟） |
| `icons.js` | 自己畫的可愛插圖（分頁列、標題、天氣、季節吉祥物） |
| `share.js`、`print.js` | 分享圖；列印 / 存 PDF 的 A4 版面 |
| `phrases.js` | 一鍵帶入的日常用語（各國語言和拼音） |
| `worker/` | 日常用語「✨ 自動帶入」的[翻譯服務](#日常用語自動翻譯選用)（Cloudflare Worker）。要自己部署，push 不會更新它 |
| `packlist.js` | 建議行李清單（依國家、季節、天數），跟 JoTrip 的 `worker/src/packlist.js` 同一份 |
| `scene.js`、`scene.css` | 頁首的季節場景（網站和使用說明頁共用） |
| `ehon.css`、`pixel.css`、`sketch.css`、`hand.css`、`gogh.css` | 繪本風、像素風、素描風、手繪風、梵谷風主題（經典是 `styles.css`）；`node tools/theme_art.js` 產生繪本風、素描風、手繪風、梵谷風頁首的圖 |
| `config.js` | 試算表 ID、Apps Script 網址、翻譯服務網址、標題、季節場景、城市座標 |
| `help.html` | 給旅伴看的使用說明 |
| `sw.js`、`manifest.webmanifest` | 加到主畫面、離線使用 |
| `icon.svg`、`apple-touch-icon.png`、`icon-512.png` | 網站圖示（和 [JoTrip](https://github.com/george16886/jotrip) 同一張）；PNG 是從 `icon.svg` 轉出來的（iPhone 主畫面不吃 SVG），改了 SVG 要重轉 |
| `apps-script/WebApi.gs` | 貼到試算表的 Apps Script：讀寫 API、地址查座標、記帳公式、產生範本。行程表的 `=GOOGLEMAPS_DURATION()` 不在裡面 |
| `tools/deploy.js`、`tools/test.js`、`tools/fake_sheet.js` | 用指令部署 Apps Script；部署前的自動測試，用假的試算表跑，不會動到真的資料 |
| `scripts/build_snapshot.py` | 把試算表的 xlsx 轉成 `data/snapshot.json` |
| `scripts/build_badges.py` | 算出 README 的日期範圍、倒數天數按鈕內容 |
| `scripts/sync_readme_title.py` | 部署時把 README 標題換成試算表名稱（有變才由 GitHub Actions 自動提交） |
| `.github/workflows/deploy.yml` | 產生快照並部署到 GitHub Pages |

**和 JoTrip 共用的檔案**：改了其中一邊，要記得看另一邊要不要跟。
- 內容一樣，可以直接複製：`icons.js`、`scene.css`、五個主題的 CSS、`tools/theme_art.js`、`packlist.js`（JoTrip 在 `worker/src/`）。
- 只差幾行，複製後要改回來：`worker/src/translate.js`（import 路徑）、`share.js`（底部徽章的名字）、`scene.js`（查座標、分頁圖示）；`print.js`、`phrases.js`（JoTrip 在 `worker/src/`）只差註解。
- 差很多，只能手動對照：`app.js`、`styles.css`、`help.html`、`apps-script/WebApi.gs`。

## 本機開發

```bash
python -m http.server 8000   # 打開 http://localhost:8000
```

網頁會連到 `config.js` 裡的 Apps Script，**輸入編輯密碼後存檔會寫進真的試算表**，試功能時要小心。

「✨ 自動帶入」在本機只有 `http://localhost:8000` 能用（Worker 的 `ORIGINS` 有限制），會真的呼叫 AI、算進每天的次數。

改完先跑檢查（語法、日常用語、建議行李、有沒有寫死金鑰）：

```bash
node tools/test.js
```

想更新本機快照時，下載試算表的 xlsx，再執行：

```bash
python scripts/build_snapshot.py sheet.xlsx data/snapshot.json "❄️2026冬遊北海道🇯🇵⛄"
```

**新增網站檔案時**，兩個地方都要加：
- `.github/workflows/deploy.yml` 的 `cp` 清單，不然不會被部署。
- `sw.js` 的 `SHELL` 清單，不然離線時可能讀不到。

部署時 `index.html` 裡的 `?v=dev` 會換成 commit 版本號，讓手機一定拿到新檔案。

## 隱私與安全

- 這是公開的 repo 和網頁，知道網址的人都看得到行程、住宿地址、日期和記帳。**不要把護照號碼、訂位代號、電話、信用卡資料寫進試算表。**
- 編輯需要密碼，10 分鐘內輸入錯 20 次會暫時鎖住。`EDIT_TOKEN` 只存在 Apps Script 的指令碼屬性和各自的手機裡，不在 repo 裡。密碼外流或有人手機遺失時，馬上在網頁的「更多」頁換掉，大家重新輸入即可，還沒存到的修改會留著等補存。
- 透過網頁只能改那 7 個分頁和「設定」裡的外觀，不能刪檔案，也碰不到其他試算表。
- 日常用語按「✨ 自動帶入」時，那句中文會送到 Cloudflare 的 AI 翻譯。伺服器不記句子內容，只記每天的次數和轉成代碼的 IP，之後有人再用時會清掉前幾天的。還是不要填姓名、電話、訂位代號。
- 網頁只會打開 `http`、`https`、電話和郵件連結，試算表裡其他種類的連結會被擋掉。
- 旅行結束後，可以把試算表改回不公開，或到 Settings → Pages 關掉網站。
