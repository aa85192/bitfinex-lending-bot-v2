# Bitfinex 自動放貸機器人 v2
感謝[戴均民](https://github.com/taichunmin) 前輩無私地分享

Bitfinex 自動放貸機器人，自動調整放貸利率並生成收益統計報表。

基於 [taichunmin/bitfinex-lending-bot](https://github.com/taichunmin/bitfinex-lending-bot) 修改而來。

---

## 主要功能

- 自動調整放貸利率（支援多幣種）
- 根據利率自動設定借出天數
- Telegram 即時狀態提醒
- 收益統計報表（部署至 GitHub Pages）
- 即時狀態儀表板

---

## 快速開始

### 1. 準備 Bitfinex API Key

在 Bitfinex 後台建立 API Key，需要以下權限：
- Margin Funding: 讀取與操作
- Wallets: 讀取
- Account Settings: 讀寫（存放 Telegram 訊息狀態）
- **不要開「提領（Withdraw）」**：機器人用不到，開了一旦 key 外洩就能被提走資金（機器人每次執行都會檢查並警告）

### 2. 準備 Telegram Bot

向 [@BotFather](https://t.me/BotFather) 申請 Bot，取得 Token

### 3. Fork & 設置

1. Fork 本專案
2. 修改 `.github/workflows/wtkuo-auto-renew-3.yml`（改為你的帳號和參數設定）
3. 在 Repository Secrets 中設置：
   - `BITFINEX_API_KEY`
   - `BITFINEX_API_SECRET`
   - `TELEGRAM_TOKEN`
   - `TELEGRAM_CHAT_ID`
4. 在 `Settings → Environments` 建立同名環境
5. 在 `Settings → Pages` 設置 GitHub Actions 部署

---

## 專案結構

| 路徑 | 說明 |
| --- | --- |
| `bin/funding-auto-renew-3.ts` | 放貸機器人主程式（API 呼叫與流程），由 `wtkuo-auto-renew-3.yml` 執行 |
| `lib/lending-strategy.ts` | 策略純函式：定價百分位、天期、利率階梯拆單、殭屍單判斷、保留金額 |
| `lib/utilization.ts` | 每日借出金額／資金利用率計算（處理部分還款造成的重複計算） |
| `bin/funding-statistics-1.ts` | 每日收益統計（年化、利用率），輸出到 GitHub Pages |
| `bin/export-current-status.ts` | 匯出目前借出／掛單狀態給 webapp |
| `bin/funding-stop.ts` | 緊急停止：停用自動借出並取消所有掛單（`funding-stop.yml`） |
| `config/reserve-amount.json` | 保留金額（webapp 可直接編輯） |
| `webapp/` | Next.js 靜態儀表板（GitHub Pages） |
| `test/` | 單元測試 |

### 放貸策略（v4）

1. **定價**：最近 24 小時 91~120 天期 1 分鐘 K 線，以「收盤利率 × 成交量（上限為中位數 10 倍）× 時間權重（1.0 → 0.85）」
   建立分布，取第 `rank` 百分位；沒有成交時用 FRR。夾在 `rateMin` ~ `rateMax`。
2. **天期**：利率 ≥ `longMinRate` 借 120 天，否則借 `shortPeriod` 天。
3. **大額分批**：可借出 ≥ `splitThreshold` 時，依 `ladder` 各階（百分位、金額比例）拆成每筆 ≤ `chunkSize` 的掛單。
4. **auto-renew**：接手到期歸還的小額資金，利率為主目標利率。
5. **殭屍單**：利率 > 階梯最高利率 × 1.05 的掛單會被取消重掛。

參數設定在 `.github/workflows/wtkuo-auto-renew-3.yml` 的 `INPUT_AUTO_RENEW_3`。

### 開發

```bash
yarn              # 安裝
yarn test         # 策略單元測試（workflow 會先跑，沒過就不執行機器人）
yarn typecheck    # TypeScript 型別檢查
yarn lint         # ESLint
```

改策略時請先改 `lib/lending-strategy.ts` 並補測試，主程式只負責呼叫 API。

---

## 相關連結

- [原始專案](https://github.com/taichunmin/bitfinex-lending-bot)
- [Bitfinex 放貸教學](https://www.youtube.com/watch?v=OL0cZabjl3U)
