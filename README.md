# 定德財務 — 捐款統計獨立報表（取代 Looker Studio）

獨立存放於 `D:\Sean\定德財務`，與原本的「報名系統」完全分離：

- `gas/ReportApi.gs`：新增至您「財務對帳單」Apps Script 的報表讀取 API（不覆蓋原本的 `程式碼.gs`）
- `docs/`：獨立前端網頁（`index.html`、`config.js`、`styles.css`、`app.js`）

---

## 步驟 1：在「財務對帳單」Apps Script 新增 `ReportApi.gs`
1. 開啟原本的 Apps Script（「財務對帳單」），**不要覆蓋 `程式碼.gs`**。
2. 左側「檔案」右邊按 **`+` →「指令碼」**，命名為 **`ReportApi`**（產生 `ReportApi.gs`）。
3. 複製 `gas/ReportApi.gs` 全部內容貼進去並儲存。
4. 在原本的 `程式碼.gs` 按 `Ctrl+F` 搜尋 `function doGet`：
   - **沒有 `doGet`**：直接進行第 5 步。
   - **已經有 `doGet`**：刪除 `ReportApi.gs` 裡的 `function doGet(e) { ... }`，並在原本 `doGet(e)` 最前面加上：
     ```js
     if (e && e.parameter && e.parameter.action === 'donation_report') {
       return dr_handleDonationReportGet_(e);
     }
     ```
5. 點右上角 **部署 → 新增部署作業 → 網頁應用程式**（執行身分：`我`、誰可以存取：`所有人`），複製產生的 `/exec` 網址。

---

## 步驟 2：開啟前端報表

### A. 本機直接開
1. 直接雙擊打開 `D:\Sean\定德財務\docs\index.html`。
2. 點右上角「**設定 API**」，貼上 `/exec` 網址 →「**儲存並載入**」即可同步真實資料。

### B. 發佈到獨立的 GitHub Pages（讓大家開網址看）
1. 先把 `/exec` 網址填進 `docs/config.js` 的 `GAS_API_URL`。
2. 在 GitHub 建立一個新的倉庫（例如 `dingde-finance`），將 `D:\Sean\定德財務` 推送上去。
3. 到該 GitHub 倉庫的 **Settings → Pages**，Source 選 **Deploy from a branch**，Branch 選 **`main`**、資料夾選 **`/docs`**，按 Save 即可取得專屬網址！
