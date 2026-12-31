/** 金額：千分位、固定兩位小數。全站金額統一這個格式 */
export function fmtAmount (n: number, digits = 2) {
  return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

/** 百分比（輸入已是百分比數字，例如 9.44 → 9.44%） */
export function fmtPercent (n: number, digits = 2) {
  return `${n.toFixed(digits)}%`
}

/** 日利率（小數）→ 年利率百分比字串 */
export function fmtApr (dailyRate: number) {
  return fmtPercent(dailyRate * 365 * 100)
}

/** 利息金額通常很小，金額小於 1 時多保留幾位小數才看得出變化 */
export function fmtInterest (n: number) {
  return Math.abs(n) >= 1 ? fmtAmount(n) : n.toFixed(6)
}

/** 台幣約當金額，金額大時取整數即可，小額才留小數 */
export function fmtTwd (n: number) {
  const digits = Math.abs(n) >= 100 ? 0 : 2
  return `NT$${n.toLocaleString('zh-TW', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
}

/** 以本地時區把年月轉成 `YYYY-MM`，與紀錄的日期字串前綴對齊 */
export function monthKey (year: number, monthIndex: number) {
  const d = new Date(year, monthIndex, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

/** 距離現在多久：兩天以上用「天 小時」，避免出現「2649 小時」 */
export function fmtDuration (ms: number): string {
  const totalMinutes = Math.floor(ms / 60000)
  const hours = Math.floor(totalMinutes / 60)
  if (hours >= 48) return `${Math.floor(hours / 24)} 天 ${hours % 24} 小時`
  const minutes = totalMinutes % 60
  return hours === 0 ? `${minutes} 分` : `${hours} 小時 ${minutes} 分`
}

/**
 * 統計資料的日期是 UTC，利息一天只入帳一次、利用率以整天為分母。
 * 當天（UTC）的紀錄只是「到目前為止」的部分數字，不能拿來當摘要或畫進圖表。
 */
export function isPendingDay (date: string): boolean {
  return date >= new Date().toISOString().slice(0, 10)
}

/** Bitfinex 放貸手續費（利息的 15%） */
const LENDING_FEE = 0.15

/**
 * 依目前借出中的部位估算收益：
 * 日利率 × 金額 加總 = 每日利息（已扣手續費）；加權年化 = 每日利息 ÷ 本金 × 365。
 * 只是「目前部位若不變」的估計，實際入帳以歷史紀錄為準。
 */
export function estimateEarnings (credits: Array<{ amount: number, rate: number }>): { daily: number, apr: number } {
  const lent = credits.reduce((s, c) => s + c.amount, 0)
  const gross = credits.reduce((s, c) => s + c.amount * c.rate, 0)
  const daily = gross * (1 - LENDING_FEE)
  return { daily, apr: lent > 0 ? (daily / lent) * 365 * 100 : 0 }
}
