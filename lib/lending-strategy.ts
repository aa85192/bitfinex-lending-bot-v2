/*
放貸策略的純函式（不呼叫 API、不讀環境變數），方便單元測試與日後調整。
bin/funding-auto-renew-3.ts 負責 I/O，所有「怎麼定價、怎麼拆單、哪些單要取消」的決策都在這裡。

測試：yarn test（test/lending-strategy.test.ts）
*/

import _ from 'lodash'
import { floatFloor8 } from './helper.mjs'

/** 長天期：利率 ≥ longMinRate 時借出的天數 */
export const LONG_PERIOD = 120
/** Bitfinex 單筆放貸掛單最低金額（USD 或等值） */
export const OFFER_MIN_AMOUNT = 150
/** 既有掛單利率 > 階梯最高利率 × 此比例，視為行情已走掉的殭屍單 */
export const STALE_OFFER_RATIO = 1.05
/** 單根 K 線成交量權重上限 = 成交量中位數 × 此倍數，避免單一大戶主導分布 */
export const CANDLE_VOLUME_CAP_MULTIPLE = 10
/** 久掛降價時，利率差距在此比例內視為同一階 */
export const SAME_TIER_TOLERANCE = 0.005

// 時間權重：以 30 分鐘為一格，最新一格 1.0，24 小時前（第 48 格）線性降到 0.85
const BUCKET_MS = 30 * 60 * 1000
const WINDOW_BUCKETS = 48
const TIME_WEIGHT_MAX = 1_000_000 // 精度 1e-6
const TIME_WEIGHT_MIN = 850_000

export interface Candle { mts: Date, close: number, volume: number }
export interface LadderTier { rate: number, weight: number }
export interface OfferChunk { amount: number, rate: number }
export interface OfferLike { id: number, amount: number, rate: number }

/** K 線的時間權重：1.0（最新）→ 0.85（24h 前），取到 1e-6 精度 */
export function timeWeight (mts: number, nowTs: number): number {
  const bucketIndex = _.clamp(Math.floor((nowTs - mts) / BUCKET_MS), 0, WINDOW_BUCKETS - 1)
  const decay = Math.floor((TIME_WEIGHT_MAX - TIME_WEIGHT_MIN) * bucketIndex / (WINDOW_BUCKETS - 1))
  return (TIME_WEIGHT_MAX - decay) / TIME_WEIGHT_MAX
}

/**
 * 120 天市場的加權收盤利率分布，取第 p 百分位（0~1）。沒有有效成交時回傳 null。
 *
 * - 每根 K 線的收盤利率為一點，權重 = min(成交量, 中位數 × 10) × 時間權重。
 * - 用收盤而不是 [low, high] 區間：區間法會把大量 K 線的成交量攤到整個高低區間，
 *   一筆暴衝就能把中位數拉到 100% 以上（11/26 實際發生過）。
 * - 成交量設上限：12/2 一根 5.5M 的 K 線（當天 50% 成交量）在 17.7%，其餘多在 10~12%，
 *   不設上限時 p65 被拉到 17.7%；設上限後為 11.5%（FRR 11.44%）。
 */
export function weightedClosePercentile (candles: Candle[], nowTs: number, p: number): number | null {
  const valid = candles.filter(c => c.close > 0 && c.volume > 0)
  const sortedVol = _.sortBy(_.map(valid, 'volume'))
  const volCap = (sortedVol[Math.floor(sortedVol.length / 2)] ?? 0) * CANDLE_VOLUME_CAP_MULTIPLE
  const pts = _.sortBy(
    valid.map(c => ({ rate: c.close, w: Math.min(c.volume, volCap) * timeWeight(+c.mts, nowTs) })),
    'rate',
  )
  const total = _.sumBy(pts, 'w')
  if (pts.length === 0 || !(total > 0)) return null
  let acc = 0
  for (const pt of pts) {
    acc += pt.w
    if (acc >= total * p) return pt.rate
  }
  return pts[pts.length - 1].rate
}

/**
 * 樣本不足時用的保守定價：同時算短視窗與長視窗的百分位，取較低者。
 * 長視窗只用來壓住少數高價成交，不會讓利率高於短視窗；任一邊沒有成交時用另一邊。
 */
export function conservativePercentile (candles: Candle[], longCandles: Candle[] | null, nowTs: number, p: number): number | null {
  const rates = [candles, longCandles ?? []]
    .map(c => weightedClosePercentile(c, nowTs, p))
    .filter((r): r is number => r != null)
  return _.min(rates) ?? null
}

/** 天期：利率夠高借 120 天鎖住好價；低於 longMinRate 代表冷行情，借短天期讓資金早點回來重新定價 */
export function periodFor (rate: number, cfg: { longMinRate: number, shortPeriod: number }): number {
  return rate >= cfg.longMinRate ? LONG_PERIOD : cfg.shortPeriod
}

/**
 * 依各階比例把可借出金額分配到各階，再把每階平均拆成每筆最多 chunkSize 的掛單。
 * 不足最低掛單金額的階併入利率最低的那一階（最容易成交）。回傳依利率由低到高排序。
 */
export function buildLadderChunks (
  lendable: number,
  tiers: LadderTier[],
  chunkSize: number,
  minAmount: number = OFFER_MIN_AMOUNT,
): OfferChunk[] {
  if (!(lendable >= minAmount) || tiers.length === 0) return []
  const sorted = _.sortBy(tiers, 'rate')
  const totalWeight = _.sumBy(sorted, 'weight')
  const amounts = sorted.map(t => lendable * t.weight / totalWeight)
  for (let i = amounts.length - 1; i > 0; i--) {
    if (amounts[i] < minAmount) {
      amounts[0] += amounts[i]
      amounts[i] = 0
    }
  }
  const chunks: OfferChunk[] = []
  sorted.forEach((t, i) => {
    if (amounts[i] < minAmount) return
    const n = Math.ceil(amounts[i] / chunkSize)
    const amount = floatFloor8(amounts[i] / n)
    for (let j = 0; j < n; j++) chunks.push({ amount, rate: t.rate })
  })
  return chunks
}

/** 殭屍掛單：利率比階梯最高利率高出 STALE_OFFER_RATIO，行情已走掉、不會成交 */
export function isStaleOffer (offer: OfferLike, ladderTopRate: number): boolean {
  return offer.rate > ladderTopRate * STALE_OFFER_RATIO
}

/**
 * 分批出借前要取消、重新拆分的掛單：
 * 殭屍單 ＋ 大額單（例如 auto-renew 在兩次執行之間把歸還資金整筆掛出）。
 */
export function selectReofferOffers<T extends OfferLike> (offers: T[], ladderTopRate: number, splitThreshold: number): T[] {
  return offers.filter(o => isStaleOffer(o, ladderTopRate) || o.amount > splitThreshold)
}

/**
 * 久掛降價：掛超過 maxAgeMs 仍未成交的單，改用「低於目前利率的下一階」重掛（每次只降一階）。
 * 重掛後建立時間會更新，所以要再等 maxAgeMs 才會降下一階。
 * 已在最低階、或剩餘金額低於最低掛單金額（取消後掛不回去）的單不動。
 */
export function stepDownOffers<T extends OfferLike & { mtsCreate: Date }>(
  offers: T[],
  tierRates: number[],
  nowTs: number,
  maxAgeMs: number,
  minAmount: number = OFFER_MIN_AMOUNT,
): Array<{ offer: T, rate: number }> {
  if (!(maxAgeMs > 0)) return []
  return offers.flatMap(offer => {
    if (offer.amount < minAmount || nowTs - +offer.mtsCreate < maxAgeMs) return []
    // 差距 0.5% 以內視為同一階，避免為了尾數差異取消重掛
    const rate = _.max(tierRates.filter(r => r < offer.rate * (1 - SAME_TIER_TOLERANCE)))
    return rate == null ? [] : [{ offer, rate }]
  })
}

/**
 * 扣除保留金額後 auto-renew 可借出的上限。
 * 回傳 null 代表剩餘可借出金額低於 minLendable，應暫停自動借出（保留金額已全數保留）。
 * reserveAmount = 0 時回傳 configAmount（0 代表不限制）。
 */
export function autoRenewAmount (
  totalAmount: number,
  reserveAmount: number,
  configAmount: number,
  minLendable: number,
): number | null {
  if (!(reserveAmount > 0)) return configAmount
  const reserveCap = floatFloor8(totalAmount - reserveAmount)
  if (reserveCap < minLendable) return null
  return configAmount > 0 ? Math.min(configAmount, reserveCap) : reserveCap
}
