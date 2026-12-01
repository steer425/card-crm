# card-crm

FutureMed Custom Relationship Management：名片客戶管理雲端版。

- 前端：`public/`（純 HTML + JS，無建置步驟）
- 後端：Cloudflare Workers（`src/worker.js`：`/api/*` → `lib/api.js`，其餘由 `public/` 靜態資源提供），設定在 `wrangler.jsonc`
- 資料庫：Cloudflare D1（SQLite），資料表第一次被呼叫時自動建立
- 登入：Cloudflare Access（Email 驗證碼或 Google），後端驗證 Access JWT 簽章
- 名片掃描：瀏覽器內 Tesseract.js（繁中＋英文），圖片不上傳

全部使用 Cloudflare 免費額度，不需付費。

## 功能

| 功能 | 說明 |
| --- | --- |
| 帳號申請與審核 | 任何人通過 Access 登入後可送出申請；管理員核准並指定角色（管理員／編輯者／檢視者），也可拒絕、停用、直接加入 |
| 多人同步 | 所有人讀寫同一份 D1 資料；畫面每 60 秒及切回分頁時增量同步；兩人同時修改同一張名片時，後存的人會收到提示而不會覆蓋 |
| 每日備份 | 每天第一次有人使用時自動備份，保留 30 天；匯入與還原前也自動備份；管理員可下載 JSON／CSV 或一鍵還原 |
| 新增客戶 | 開啟相機或上傳名片照片 → 辨識文字 → 自動猜測欄位 → 可逐行改選欄位 → 重複名片提示 → 儲存 |
| 操作紀錄 | 新增、修改、刪除、匯入、審核、備份、還原全部留紀錄 |

## Cloudflare 設定（一次性）

| 設定位置 | 名稱 | 值 |
| --- | --- | --- |
| `wrangler.jsonc` | D1 資料庫 | 綁定名稱 `DB`、資料庫名稱 `card-crm`（部署時自動建立或沿用同名資料庫） |
| Worker → 設定 → 變數和祕密 | `ADMIN_EMAILS` | 初始管理員 Email（多個用逗號分隔） |
| 同上 | `ACCESS_TEAM_DOMAIN` | `https://<團隊名稱>.cloudflareaccess.com` |
| 同上 | `ACCESS_AUD` | Access 應用程式的 Application Audience (AUD) Tag |

Workers Builds 設定：建置命令留空、部署命令 `npx wrangler deploy`、根目錄 `/`。`keep_vars` 已開啟，後台設定的變數不會被部署覆蓋。

Access：Worker → 設定 → 網域和路由 → `workers.dev` 開啟 Cloudflare Access；預覽網址（Preview URLs）請關閉或一併保護。

**不要在正式環境設定 `DEV_MODE`**：它只供本機測試，會讓伺服器接受未驗證的 `X-Dev-Email` 標頭。缺少 `ACCESS_*` 時 API 一律回 503，不會放行。

## 本機開發與測試

```bash
npm install
npm run dev          # http://localhost:8788，使用本機 D1，admin@example.com 為管理員
npm test             # 另開一個終端機執行；SEED=名片.json npm test 可一併測試匯入 780 筆
```

本機開啟網頁前，在瀏覽器主控台執行 `localStorage.setItem('crm_dev_email','admin@example.com')` 模擬登入。

客戶資料不要提交到這個 repo。初始資料請由管理員在「資料與備份」頁匯入。
