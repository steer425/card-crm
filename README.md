# card-crm

FutureMed Custom Relationship Management：名片客戶管理雲端版。目前版本：v1.3.1（畫面左上角，點版本號可看更新紀錄）。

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
| 暫存修改 | 依批號逐筆看原圖；「欄位辨識」改選辨識行對應欄位，或「全文字」列出全部辨識文字，點選／複製／拖曳到欄位；修正欄位；切換時自動暫存；「存檔為客戶名片」後正反面圖片一併帶入 |
| 客戶名片 | 各欄位分開查詢；欄位標題排序；點一筆開啟名片展示：正面／背面原圖、三張個人照片（左右箭頭或鍵盤 ← → 瀏覽） |
| 我的帳號／重設密碼 | 每人可設定帳號名稱與修改密碼；管理員可重設密碼（產生臨時密碼，對方登入後必須改） |
| 操作紀錄 | 新增、修改、刪除、匯入、審核、備份、還原、登入、登入失敗、改密碼全部留紀錄 |

## Cloudflare 設定（一次性）

| 設定位置 | 名稱 | 值 |
| --- | --- | --- |
| `wrangler.jsonc` | D1 資料庫 | 綁定名稱 `DB`、資料庫名稱 `card-crm`（部署時自動建立或沿用同名資料庫） |
| （選用）`wrangler.jsonc` | D1 圖片資料庫 | 目前圖片存在 `DB` 的 `images` 資料表。免費方案每個資料庫上限 500MB，約可放 1,000 張名片的正反面；不夠時可加綁定 `IMG` 指向第二個資料庫（舊圖片需搬移） |
| Worker → 設定 → 變數和祕密 | `ADMIN_EMAILS` | 初始管理員 Email（多個用逗號分隔；只在 Access 登入時生效，自行申請帳號的不會自動成為管理員） |
| 同上 | `ACCESS_TEAM_DOMAIN` | `https://<團隊名稱>.cloudflareaccess.com` |
| 同上 | `ACCESS_AUD` | Access 應用程式的 Application Audience (AUD) Tag |

Workers Builds 設定：建置命令留空、部署命令 `npx wrangler deploy`、根目錄 `/`。`keep_vars` 已開啟，後台設定的變數不會被部署覆蓋。

Access（v1.3.0 起可不用）：改用帳號密碼後，先在 Access 開著時讓管理員在「我的帳號」設定帳號密碼，再到 Worker → 設定 → 網域和路由 → `workers.dev` 關閉 Cloudflare Access。`ACCESS_*` 變數可留著，Access 關閉時不會被使用。

**不要在正式環境設定 `DEV_MODE`**：它只供本機測試，會讓伺服器接受未驗證的 `X-Dev-Email` 標頭。未登入（沒有有效的登入 Cookie 或 Access 憑證）時 API 一律回 401，不會放行。

## 本機開發與測試

```bash
npm install
npm run dev          # http://localhost:8788，使用本機 D1，admin@example.com 為管理員
npm test             # 另開一個終端機執行；SEED=名片.json npm test 可一併測試匯入 780 筆
```

本機開啟網頁前，在瀏覽器主控台執行 `localStorage.setItem('crm_dev_email','admin@example.com')` 模擬登入。

備份只含名片文字；圖片不進備份，但仍被備份引用的圖片不會被刪除，還原後圖片仍在。

## 版本規則

每次更新上線：`public/version.js` 的 `APP_VERSION` 加一（主.次.修：大改版／新功能／修正），並在 `CHANGELOG` 最上面加一筆；README 開頭的版本號一併更新。

客戶資料不要提交到這個 repo。初始資料請由管理員在「資料與備份」頁匯入。
