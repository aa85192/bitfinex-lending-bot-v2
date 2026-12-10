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

/**
 * 借款人部分還款時，Bitfinex 會關閉原本的 credit，再開一筆剩餘金額的新 credit，
 * 新 credit 的 mtsOpening 沿用原本的開始時間。直接相加會讓「原本那筆」和「剩餘那筆」
 * 在還款前的期間重複計算，造成利用率超過 100%（例如 11 月出現 168%）。
 *
 * 這裡把同一筆借貸（mtsOpening、利率、天期都相同）的各段依結束時間排序，
 * 金額變小的下一段從上一段結束時才開始計算。
 */
export interface Interval { id?: number, amount: number, start: number, end: number }

export function effectiveIntervals (credits: CreditSegment[]): Interval[] {
  // 同一個 id 只算一次（進行中與歷史清單若重疊，以較晚結束的為準）
  const unique = _.uniqBy(_.orderBy(credits, c => +c.mtsUpdate, 'desc'), c => c.id ?? Symbol('no-id'))
  const lend = unique
    .filter(c => c.side === 1)
    .map(c => ({ amount: Math.abs(c.amount), id: c.id, key: `${+c.mtsOpening}|${c.rate}|${c.period}`, start: +c.mtsOpening, end: +c.mtsUpdate }))
    .filter(c => c.amount > 0 && Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start)

  const result: Interval[] = []
  for (const group of _.values(_.groupBy(lend, 'key'))) {
    const sorted = _.sortBy(group, 'end')
    sorted.forEach((seg, i) => {
      const prev = sorted[i - 1]
      // 金額相同視為不同筆（例如同時被借走的多筆等額拆單），只有金額變小才是部分還款後的剩餘
      const start = prev != null && prev.amount > seg.amount ? Math.max(seg.start, prev.end) : seg.start
      if (seg.end > start) result.push({ id: seg.id, amount: seg.amount, start, end: seg.end })
    })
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
