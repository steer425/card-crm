# card-crm

FutureMed Custom Relationship Management：名片客戶管理雲端版。目前版本：v1.26.0（畫面左上角，點版本號可看更新紀錄）。

- 前端：`public/`（純 HTML + JS，無建置步驟）
- 後端：Cloudflare Workers（`src/worker.js`：`/api/*` → `lib/api.js`，其餘由 `public/` 靜態資源提供），設定在 `wrangler.jsonc`
- 資料庫：Cloudflare D1（SQLite），資料表第一次被呼叫時自動建立
- 登入：帳號密碼（PBKDF2-SHA256 加鹽雜湊、HttpOnly 登入 Cookie、7 天未使用自動登出、連錯 5 次鎖 15 分鐘、同 IP 失敗過多暫停）。仍相容 Cloudflare Access：Access 開著時後端驗證 Access JWT 簽章
- 名片圖片：存在同一個 D1 的 `images` 資料表（程式也支援另加綁定 `IMG` 分到第二個資料庫）；瀏覽器先壓縮成 JPEG（名片長邊 1400px、照片 1000px）再上傳
- 文字辨識：瀏覽器內 Tesseract.js（繁中＋英文），不經過第三方辨識服務

全部使用 Cloudflare 免費額度，不需付費。

## 功能

| 功能 | 說明 |
| --- | --- |
| 帳號申請與審核 | 登入畫面「申請帳號」自設帳號密碼送出申請；管理員核准並指定角色（管理員／編輯者／檢視者），也可拒絕、停用、直接加入 |
| 多人同步 | 所有人讀寫同一份 D1 資料；畫面每 60 秒及切回分頁時增量同步；兩人同時修改同一張名片時，後存的人會收到提示而不會覆蓋 |
| 每日備份 | 每天第一次有人使用時自動備份，保留 30 天；匯入與還原前也自動備份；管理員可下載 JSON／CSV 或一鍵還原 |
| 新增客戶 | 開啟相機或上傳名片照片 → 辨識文字 → 自動猜測欄位 → 可逐行改選欄位 → 重複名片提示 → 儲存 |
| 掃描暫存 | 開始新批次取得批號（`yyyymmdd-NN`）→ 左欄正面、右欄背面（橫式相機畫面或選檔）→ 自動校正（轉正、裁成名片大小、亮度）→「影像存檔」並提示下一張；點縮圖可重新編輯或刪除；存檔後背景辨識 |
| 用手機拍 | 電腦掃描暫存按「📱 用手機拍」顯示 QR code，手機掃描後免登入開啟拍照頁（`/phone`），拍好的正反面即時傳進該批次並在電腦上辨識；連結 2 小時有效、只能傳進該批次，可隨時中斷 |
| AI 名片辨識 | Cloudflare Workers AI（`wrangler.jsonc` 的 `ai` 綁定，部署時自動生效，不需到後台設定）看圖直接擷取欄位；只用免費額度：每天上限 `AI_DAILY_NEURONS`（預設 8000，最高 9500，免費為 10000），用完或失敗自動改用瀏覽器 Tesseract；可設 `AI_OFF=1` 關閉、`AI_MODEL` 指定模型 |
| 付費 AI 備援 | 免費額度用完時改用 Claude／OpenAI（Worker 祕密 `ANTHROPIC_API_KEY`、`OPENAI_API_KEY`；未設定就不使用）。預設模型 `claude-haiku-5-5`、`gpt-4.1-mini`，可用 `ANTHROPIC_MODEL`、`OPENAI_MODEL` 指定；每日／每月花費上限與順序由管理者在「資料與備份」設定（預設 US$0.3／US$3，最高 US$20／US$200），用量記在 `ai_paid` 表 |
| 標籤查公司 | 勾選標籤（可複選、全部或任一符合）列出符合的公司，點公司跳到公司查詢 |
| 清單顯示 | 所有清單用 `public/listview.js`：欄寬可調並保存、欄位可選擇顯示／隱藏、每欄可排序、表格／卡片／逐筆檢視、每頁筆數、匯出 CSV／JSON／Excel／PDF。規則見 `rules.md` |
| 標籤管理 | 標籤新增／說明／改名（同名合併）／刪除；`tag_defs` 表存標籤定義與說明，名片上的標籤仍存在名片資料 |
| 歷史資料 | 上傳 PDF（`public/vendor/pdfjs`，pdf.js 5.4.624，Apache-2.0）→ 瀏覽器內找出每張名片並切開存成暫存批次；上傳 CSV／.xlsx 對照後存檔，存檔前檢查重複並可合併（`POST /api/scan/items/:id/merge`） |
| 縮圖與原始圖 | 名片圖自動裁切校正並另存未裁切原始圖（可檢視／下載）；每張圖另存約 480 像素縮圖，手機與慢速網路先載入縮圖 |
| 標籤 | 每張名片可加多個自訂標籤；依標籤篩選（全部／任一符合）、批次加／移除、標籤管理（改名、合併、刪除）、複製查詢結果的 Email |
| 公司查詢 | 同公司多窗口自動歸戶（名稱正規化、英文縮稱、公司 Email 網域、公司欄位含部門）；公司樹狀選單＋名片清單＋名片與標籤 |
| 模糊搜尋 | 一個框搜尋全部欄位，不分大小寫／全半形／臺台、忽略符號，容許一兩個錯字；與各欄位查詢並用 |
| 批次查詢 | 批號可自行輸入與修改；系統記錄每個批次的建立、拍攝上傳、修改、存檔、捨棄人員與次數；可依批號、處理人員、日期查詢 |
| 暫存修改 | 依批號逐筆看原圖；「欄位辨識」改選辨識行對應欄位，或「全文字」列出全部辨識文字，點選／複製／拖曳到欄位；修正欄位；切換時自動暫存；「存檔為客戶名片」後正反面圖片一併帶入 |
| 客戶名片 | 各欄位分開查詢；欄位標題排序；點一筆開啟名片展示：正面／背面原圖、三張個人照片（左右箭頭或鍵盤 ← → 瀏覽） |
| 清空資料庫 | 管理員限定：須先下載名片 JSON、輸入「清空資料庫」確認；刪除全部名片（含標籤）與掃描暫存，帳號、備份、操作紀錄保留；清空前自動備份（類型「清空前」）；圖片可選擇一併刪除 |
| 我的帳號／重設密碼 | 每人可設定帳號名稱與修改密碼；管理員可重設密碼（產生臨時密碼，對方登入後必須改） |
| Google／LINE 登入 | `lib/oauth.js`、`public/oauth.js`（v1.26.0）：授權碼流程＋state／nonce／PKCE；綁定既有帳號要輸入密碼，新的人用 Google／LINE 驗證後申請、管理員核准。沒設定金鑰時不顯示按鈕 |
| 忘記密碼 | 登入頁送出申請（帳號＋聯絡方式），系統管理員在「帳號管理」看到後聯絡本人並重設 |
| 預設公司 | 申請帳號時可選公司；沒選的核准後進「人人股份有限公司」（看不到任何客戶名片、成員互相看不到），系統管理員在「帳號管理」勾選多人「更改公司」 |
| 公司申請確認 | 個人做好名片後選公司送請確認；公司名片管理員確認（加入公司、設定人員狀態）或否決（名片暫停瀏覽，顯示「名片確認中」） |
| 我的名片 | 每個帳號自己的名片（`my_cards` 表，`lib/mycard.js`、`public/mycard.js`）：名片掃描（AI 辨識）、編輯名片（所有欄位、照片、8 碼專屬連結名稱；付費方案可自訂）、LINE 名片（Flex Message，經 `/liff` 頁用 `liff.shareTargetPicker` 傳送）、網頁名片（公開頁 `/share/<連結名稱>`，vCard、QR code）。管理員在「名片方案管理」設定付費方案、LIFF ID、收費說明 |
| 企業名片管理 | `lib/org.js`、`public/org.js`：企業資料（多語名稱、logo、多語多筆地址、分公司、部門）、唯一企業代碼與加入 QR code（`/join` 頁，代碼＋金鑰）、公司名片管理員、人員狀態（可自訂、刪除只做標記、名片停用＝網頁／LINE 名片顯示「此名片已停用」）、名片審查與公司認證防偽標章、公司名片夾（全公司／群組／個人分享）。v1.21.0 起現有帳號與客戶名片屬於 fmh（新興科技未來股份有限公司） |
| 客戶名片屬於企業 | v1.22.0：客戶名片、掃描暫存、標籤、聯絡狀態、公司資料、備份依企業分開（`cardScope`）；公司名片管理員指定客戶名片維護人員（群組／個人）、指定負責人、轉出給別家企業、企業備份還原 |
| 相關日期、專案管理 | `lib/projects.js`、`public/projects.js`（v1.23.0）：客戶名片相關日期（全公司共用、可加入我的提醒）、公司專案管理（起訖、沒結束日＝產品、自訂狀態、維護人員、相關客戶名片） |
| 操作紀錄 | 新增、修改、刪除、匯入、審核、備份、還原、登入、登入失敗、改密碼全部留紀錄 |

## Cloudflare 設定（一次性）

| 設定位置 | 名稱 | 值 |
| --- | --- | --- |
| `wrangler.jsonc` | D1 資料庫 | 綁定名稱 `DB`、資料庫名稱 `card-crm`（部署時自動建立或沿用同名資料庫） |
| （選用）`wrangler.jsonc` | D1 圖片資料庫 | 目前圖片存在 `DB` 的 `images` 資料表。免費方案每個資料庫上限 500MB，約可放 1,000 張名片的正反面；不夠時可加綁定 `IMG` 指向第二個資料庫（舊圖片需搬移） |
| Worker → 設定 → 變數和祕密 | `ADMIN_EMAILS` | 初始管理員 Email（多個用逗號分隔；只在 Access 登入時生效，自行申請帳號的不會自動成為管理員） |
| 同上（類型選「祕密」） | `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET` | Google 登入。Google Cloud Console 建立「網頁應用程式」OAuth 用戶端，重新導向 URI 填 `https://<網站>/api/oauth/google/callback` |
| 同上（類型選「祕密」） | `LINE_CHANNEL_ID`、`LINE_CHANNEL_SECRET` | LINE 登入。LINE Developers 的 LINE Login channel，Callback URL 填 `https://<網站>/api/oauth/line/callback`，channel 要改成 Published 其他人才能用 |
| 同上 | `ACCESS_TEAM_DOMAIN` | `https://<團隊名稱>.cloudflareaccess.com` |
| 同上 | `ACCESS_AUD` | Access 應用程式的 Application Audience (AUD) Tag |

Workers Builds 設定：建置命令留空、部署命令 `npx wrangler deploy`、根目錄 `/`。`keep_vars` 已開啟，後台設定的變數不會被部署覆蓋。

Access（v1.3.0 起可不用）：改用帳號密碼後，先在 Access 開著時讓管理員在「我的帳號」設定帳號密碼，再到 Worker → 設定 → 網域和路由 → `workers.dev` 關閉 Cloudflare Access。`ACCESS_*` 變數可留著，Access 關閉時不會被使用。

**不要在正式環境設定 `DEV_MODE`**：它只供本機測試，會讓伺服器接受未驗證的 `X-Dev-Email` 標頭。未登入（沒有有效的登入 Cookie 或 Access 憑證）時 API 一律回 401，不會放行。

## 本機開發與測試

```bash
npm install
npm run dev          # http://localhost:8788，使用本機 D1（設定檔 wrangler.dev.jsonc，AI 以 AI_MOCK 模擬），admin@example.com 為管理員
npm test             # 另開一個終端機執行；SEED=名片.json npm test 可一併測試匯入 780 筆
```

本機開啟網頁前，在瀏覽器主控台執行 `localStorage.setItem('crm_dev_email','admin@example.com')` 模擬登入。

備份只含名片文字；圖片不進備份，但仍被備份引用的圖片不會被刪除，還原後圖片仍在。

## 版本規則

每次更新上線：`public/version.js` 的 `APP_VERSION` 加一（主.次.修：大改版／新功能／修正），並在 `CHANGELOG` 最上面加一筆；README 開頭的版本號一併更新。

客戶資料不要提交到這個 repo。初始資料請由管理員在「資料與備份」頁匯入。
