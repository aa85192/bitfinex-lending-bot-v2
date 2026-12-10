/*
每日借出金額（用來算資金利用率），純函式方便測試。
*/

import _ from 'lodash'
import { dayjs } from './dayjs.mjs'

const MS_PER_DAY = 24 * 60 * 60 * 1000

export interface CreditSegment {
  id?: number
  amount: number
  rate: number
  period: number
  side: number
  mtsOpening: Date
  /** 已結束的借貸 = 結束時間；進行中的借貸請傳入現在時間 */
  mtsUpdate: Date
}

export interface Interval { id?: number, amount: number, start: number, end: number }

/** 同一批成交的 credit id 是連號（每秒約增加數百～數千）；差距超過這個值代表是日後重新建立的紀錄 */
const SAME_BATCH_ID_GAP = 20_000

/**
 * Bitfinex 的 credit 有兩種情況會讓同一筆借貸出現多筆紀錄，直接相加會重複計算，
 * 造成利用率超過 100%（例如 11 月出現 168%）：
 *
 * 1. 部分還款：關閉原本的 credit，再開一筆剩餘金額的新 credit，沿用原本的開始時間。
 * 2. 換 id：舊 credit 結束、新 credit 以相同的開始時間、金額、利率、天期接續（實際資料：
 *    id 463177524 與 470162278，金額 40,162.04，開始時間完全相同，id 差近 700 萬）。
 *
 * 同一個開始時間、利率、天期的紀錄視為同一組。組內 id 連號的是「同時成交的多筆拆單」，
 * 各自獨立計算；id 差距很大的是日後重新建立的紀錄，從前一批對應那筆結束時才開始算。
 */
export function effectiveIntervals (credits: CreditSegment[]): Interval[] {
  // 同一個 id 只算一次（進行中與歷史清單若重疊，以較晚結束的為準）
  const unique = _.uniqBy(_.orderBy(credits, c => +c.mtsUpdate, 'desc'), c => c.id ?? Symbol('no-id'))
  const lend = unique
    .filter(c => c.side === 1)
    .map(c => ({ id: c.id, amount: Math.abs(c.amount), key: `${+c.mtsOpening}|${c.rate}|${c.period}`, start: +c.mtsOpening, end: +c.mtsUpdate }))
    .filter(c => c.amount > 0 && Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start)

  const result: Interval[] = []
  for (const group of _.values(_.groupBy(lend, 'key'))) {
    // 依 id 切成批次
    const byId = _.sortBy(group, c => c.id ?? 0)
    const batches: Array<typeof group> = []
    for (const c of byId) {
      const last = batches.at(-1)
      if (last != null && c.id != null && last.at(-1)!.id != null && c.id - last.at(-1)!.id! <= SAME_BATCH_ID_GAP) last.push(c)
      else batches.push([c])
    }

    let prevBatch: typeof group = []
    for (const batch of batches) {
      const sorted = _.sortBy(batch, 'end')
      sorted.forEach((seg, i) => {
        // 與上一批對應（依結束時間排序後同位置）的那筆接續；沒有就看同批內是否為部分還款後的剩餘
        const prev = prevBatch[i] ?? (sorted[i - 1] != null && sorted[i - 1].amount > seg.amount ? sorted[i - 1] : undefined)
        const start = prev != null ? Math.max(seg.start, prev.end) : seg.start
        if (seg.end > start) result.push({ id: seg.id, amount: seg.amount, start, end: seg.end })
      })
      prevBatch = sorted
    }
  }
  return result
}

/** 每日平均借出金額：{ 'YYYY-MM-DD': 金額 × 當天借出時間比例 } */
export function dailyLentAmount (credits: CreditSegment[]): Record<string, number> {
  const results: Record<string, number> = {}
  for (const { amount, start, end } of effectiveIntervals(credits)) {
    for (let dayStart = dayjs(start).startOf('day'); dayStart.valueOf() < end; dayStart = dayStart.add(1, 'day')) {
      const overlap = Math.min(dayStart.valueOf() + MS_PER_DAY, end) - Math.max(dayStart.valueOf(), start)
      if (overlap <= 0) continue
      const date = dayStart.format('YYYY-MM-DD')
      results[date] = _.round((results[date] ?? 0) + amount * overlap / MS_PER_DAY, 8)
    }
  }
  return results
}

/** 診斷用：某一天有哪些借貸區間重疊（當天總額異常時用來找重複計算的來源） */
export function intervalsOnDay (credits: CreditSegment[], date: string): Interval[] {
  const dayStart = dayjs(date).startOf('day').valueOf()
  return effectiveIntervals(credits).filter(i => i.start < dayStart + MS_PER_DAY && i.end > dayStart)
}
