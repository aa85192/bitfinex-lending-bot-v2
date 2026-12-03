/*
yarn tsx ./bin/funding-auto-renew-3.ts

程式決定借出利率的邏輯（策略 v4）：
1. 定價錨點是「120 天期市場自己的成交行情」：抓最近 24 小時 p91~p120 天期的 1 分鐘 K 線，
   以「收盤利率 × 成交量 × 時間權重」算出加權分布，取第 rank 百分位（預設 0.65）當目標利率。
   不再用 funding ticker 的 24h 最高：那是所有天期混在一起，短天期很常暴衝（近 180 天約一半的日子
   最高價超過收盤 2 倍），會把掛單利率拉到借不出去的高度。
   最近 24 小時沒有 120 天成交時，退回用 FRR。
2. 夾在 rateMin ~ rateMax 之間（rateMax 只當暴衝保險）。
3. 天期：利率 ≥ longMinRate（預設 8% APR）固定 120 天；低於代表真正的冷行情，改借 shortPeriod（預設 30 天）
   讓資金早點回來重新定價。不再「低於 FRR 就借 3 天」：短天期市場利率本來就低（2 天約 6%、120 天約 10%），
   用長天期的價格掛短天期幾乎不會成交。
4. 可借出金額 ≥ splitThreshold 時拆成多筆、利率階梯掛出（見下方「大額分批出借」）。

不使用 Funding Book：book 上只有未成交的掛單（利率太低沒人借的），不反映真實成交行情。
*/

// import first before other imports
import { getenv } from '../lib/dotenv.mjs'

import { Bitfinex, BitfinexSort, PlatformStatus } from '@taichunmin/bitfinex'
import _ from 'lodash'
import { readFileSync } from 'node:fs'
import { scheduler } from 'node:timers/promises'
import * as url from 'node:url'
import { z } from 'zod'
import { getFundingTicker, keyPermissions, rest, withNonceRetry as withNonceRetryRaw } from '../lib/bitfinex.mjs'
import { dayjs } from '../lib/dayjs.mjs'
import { floatFloor8, floatFormatDecimal, floatFormatPercent, floatIsEqual, parseYaml, progressPercent, rateStringify } from '../lib/helper.mjs'
import { createLoggersByUrl, ymlStringify } from '../lib/logger.mjs'
import * as telegram from '../lib/telegram.mjs'

const loggers = createLoggersByUrl(import.meta.url)
const filename = new URL(import.meta.url).pathname.replace(/^.*?([^/\\]+)\.[^.]+$/, '$1')
const DB_KEY = `api:wtkuo_${filename}`
const RATE_MIN = 0.0001 // APR 3.65%
const RESERVE_MIN_LENDABLE = 50 // Bitfinex 自動借出最小金額（USD 或等值），低於此視為保留金額已全數保留
const WINDOW_MS = 24 * 60 * 60 * 1000
const RECENT_WINDOW_MS = 2 * 60 * 60 * 1000
const LENDING_PERIOD = 120 // 固定借出天數
const BUCKET_MS = 30 * 60 * 1000 // 時間 bucket 大小：30 分鐘
const WINDOW_BUCKETS = Math.ceil(WINDOW_MS / BUCKET_MS) // 48 buckets
const WEIGHT_SCALE = 1_000_000n       // 時間權重精度 1e-6
const RATE_SCALE = 100_000_000n       // 利率精度 1e-8
const TIME_WEIGHT_MIN_BI = 850_000n   // 些微衰減：0.85（24h 前的 bucket）
const TIME_WEIGHT_MAX_BI = 1_000_000n // 最新 bucket：1.0
// 供 diagnostic log 使用
const TIME_WEIGHT_MIN = Number(TIME_WEIGHT_MIN_BI) / 1e6
const TIME_WEIGHT_MAX = Number(TIME_WEIGHT_MAX_BI) / 1e6
// 既有掛單若比目前目標利率高出這個比例，視為行情已走掉的殭屍單，取消後讓它以新利率重掛
const STALE_OFFER_RATIO = 1.05
// Bitfinex 單筆放貸掛單最低金額（USD 或等值）
const OFFER_MIN_AMOUNT = 150
// 24h 最高成交利率直接取 funding ticker 的 HIGH，與 Bitfinex 網頁顯示的數字一致。
// K 線僅供診斷 log：天期區間對齊實際借出的 120 天，因為長短天期的行情差很多
// （實測同一時間 2~30 天中位數 7.27%、91~120 天中位數 11.11%），
// 用短天期行情判讀長天期的單會嚴重低估。
const CANDLE_PERIOD = { start: 91, end: 120 }
const bitfinex = new Bitfinex({
  apiKey: getenv('BITFINEX_API_KEY'),
  apiSecret: getenv('BITFINEX_API_SECRET'),
  affCode: getenv('BITFINEX_AFF_CODE'),
})

function ymlDump (key: string, val: any): void {
  loggers.log({ [key]: val })
}

// 與 gh-pages 共用同一把 API key，兩個 workflow 同時啟動時 auth 呼叫會撞 nonce，
// 所以每個 auth 呼叫都包一層重試（詳見 lib/bitfinex.mjs 的 withNonceRetry）
const nonceRetry = async <T>(fn: () => Promise<T>): Promise<T> =>
  await withNonceRetryRaw(fn, { label: filename })

// workflow 會在同一次觸發內重跑多輪（補回被 GitHub 節流丟掉的排程），
// 每輪都發 Telegram 會讓通知量變成倍數，所以只有最後一輪才通知。
const notifyEnabled = getenv('INPUT_NOTIFY', '1') !== '0'

;(BigInt as any).prototype.toJSON ??= function () { return this.toString() }

function bigintAbs (a: bigint): bigint {
  return a < 0n ? -a : a
}

// 線性時間權重（BigInt 版）：最新 bucket = TIME_WEIGHT_MAX_BI，24h 前 = TIME_WEIGHT_MIN_BI
function linearTimeWeightBI (mts: number, nowTs: number): bigint {
  const bucketIndex = Math.min(
    Math.max(Math.floor((nowTs - mts) / BUCKET_MS), 0),
    WINDOW_BUCKETS - 1,
  )
  const decay = (TIME_WEIGHT_MAX_BI - TIME_WEIGHT_MIN_BI) * BigInt(bucketIndex) / BigInt(WINDOW_BUCKETS - 1)
  return TIME_WEIGHT_MAX_BI - decay
}

interface RangeEntryBI { low: bigint, high: bigint, vol: bigint }

// 把蠟燭轉成 [low, high, vol] BigInt 區間，合併相同區間，成交量 × 時間權重
function buildRangesBI (
  candles: Array<{ mts: Date, open: number, close: number, high: number, low: number, volume: number }>,
  nowTs: number,
  applyTimeWeight: boolean,
): RangeEntryBI[] {
  const rangeMap = new Map<string, bigint>()
  for (const c of candles) {
    if (c.volume <= 0) continue
    const lowN = _.min([c.open, c.close, c.high, c.low])!
    const highN = _.max([c.open, c.close, c.high, c.low])!
    if (highN <= 0 || lowN <= 0) continue
    const low = BigInt(_.round(lowN * 1e8))
    const high = BigInt(_.round(highN * 1e8))
    const volBI = BigInt(_.round(c.volume * 1e8))
    const tw = applyTimeWeight ? linearTimeWeightBI(+c.mts, nowTs) : WEIGHT_SCALE
    const weightedVol = volBI * tw / WEIGHT_SCALE
    if (weightedVol <= 0n) continue
    const key = `${low}|${high}`
    rangeMap.set(key, (rangeMap.get(key) ?? 0n) + weightedVol)
  }
  return [...rangeMap.entries()]
    .map(([key, vol]) => {
      const [lowStr, highStr] = key.split('|')
      return { low: BigInt(lowStr), high: BigInt(highStr), vol }
    })
    .filter(r => r.vol > 0n)
    .sort((a, b) =>
      a.low !== b.low
        ? (a.low < b.low ? -1 : 1)
        : (a.high < b.high ? -1 : a.high > b.high ? 1 : 0))
}

// 單根 K 線成交量權重上限 = 所有 K 線成交量中位數 × 這個倍數，避免單一大戶主導分布
const CANDLE_VOLUME_CAP_MULTIPLE = 10

// 120 天市場的加權收盤利率分布：以每根 K 線的收盤利率為一點，權重 = 成交量（有上限）× 時間權重，取第 p 百分位。
// 用收盤而不是 [low, high] 區間：區間法會把一根大量 K 線的成交量平均攤到整個高低區間，
// 一筆暴衝就能把分布中位數拉到 100% 以上（11/26 實際發生過）。
// 成交量設上限：12/2 實測一根 K 線 5.5M（當天 50% 成交量）成交在 17.7%，其餘大多在 10~12%，
// 不設上限時第 65 百分位會被拉到 17.7%；設上限後為 11.5%（FRR 11.44%），較貼近實際能成交的價格。
export function weightedClosePercentile (
  candles: Array<{ mts: Date, close: number, volume: number }>,
  nowTs: number,
  p: number,
): number | null {
  const valid = candles.filter(c => c.close > 0 && c.volume > 0)
  const sortedVol = _.sortBy(_.map(valid, 'volume'))
  const medianVol = sortedVol[Math.floor(sortedVol.length / 2)] ?? 0
  const volCap = medianVol * CANDLE_VOLUME_CAP_MULTIPLE
  const pts = _.sortBy(
    valid.map(c => ({ rate: c.close, w: Math.min(c.volume, volCap) * Number(linearTimeWeightBI(+c.mts, nowTs)) / Number(WEIGHT_SCALE) })),
    'rate',
  )
  const total = _.sumBy(pts, 'w')
  if (pts.length === 0 || !(total > 0)) return null
  let acc = 0
  for (const pt of pts) {
    acc += pt.w
    if (acc >= total * p) return pt.rate
  }
  return pts.at(-1)!.rate
}

// 依各階比例把可借出金額分配到各階，再把每階拆成每筆最多 chunkSize 的掛單。
// 不足最低掛單金額的階併入利率最低的那一階（最容易成交）。
export function buildLadderChunks (
  lendable: number,
  tiers: Array<{ rate: number, weight: number }>,
  chunkSize: number,
  minAmount: number = OFFER_MIN_AMOUNT,
): Array<{ amount: number, rate: number }> {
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
  const chunks: Array<{ amount: number, rate: number }> = []
  sorted.forEach((t, i) => {
    if (amounts[i] < minAmount) return
    const n = Math.ceil(amounts[i] / chunkSize)
    const amount = floatFloor8(amounts[i] / n)
    for (let j = 0; j < n; j++) chunks.push({ amount, rate: t.rate })
  })
  return chunks
}

// 二分搜尋（BigInt 版，含 +1n 端點修正）：找出累積加權體積 ≈ totalVol * rank 的利率
function binarySearchRateBI (
  ranges: RangeEntryBI[],
  totalVol: bigint,
  rank: bigint, // 單位 RATE_SCALE (1e8)，例如 rank=0.8 → 80_000_000n
): bigint {
  if (ranges.length === 0 || totalVol <= 0n) return 0n
  let lo = ranges[0].low
  let hi = ranges[0].high
  for (const r of ranges) {
    if (r.low < lo) lo = r.low
    if (r.high > hi) hi = r.high
  }
  let bestRate = lo
  let bestDiff: bigint | null = null
  while (lo <= hi) {
    const mid = (lo + hi) / 2n
    let midVol = 0n
    for (const { low, high, vol } of ranges) {
      if (mid < low) break
      midVol += mid >= high
        ? vol
        : vol * (mid - low + 1n) / (high - low + 1n)
    }
    const midRank = midVol * RATE_SCALE / totalVol
    const diff = bigintAbs(midRank - rank)
    if (bestDiff === null || diff < bestDiff) {
      bestDiff = diff
      bestRate = mid
    }
    if (midRank === rank) break
    if (rank < midRank) hi = mid - 1n
    else lo = mid + 1n
  }
  return bestRate
}

// 利率低於 FRR 時，用這張「利率 → 天數」對照表插值決定天數（利率越低、天數越短）
const ZodConfigPeriod = z.record(
  z.coerce.number().int().min(2).max(120),
  z.number().positive(),
).default({})

const ZodConfigCurrency = z.object({
  amount: z.coerce.number().min(0).default(0),
  reserveAmount: z.coerce.number().min(0).default(0),
  // 目標利率 = 120 天市場最近 24h 加權收盤利率分布的第 rank 百分位
  rank: z.coerce.number().min(0).max(1).default(0.65),
  // 利率 ≥ longMinRate 借 120 天，低於則借 shortPeriod 天
  longMinRate: z.coerce.number().min(0).default(0.000219),
  shortPeriod: z.coerce.number().int().min(2).max(120).default(30),
  rateMax: z.coerce.number().min(RATE_MIN).default(0.01),
  rateMin: z.coerce.number().min(RATE_MIN).default(0.0002),
  period: ZodConfigPeriod,
  // 大額分批出借：可借出金額 ≥ splitThreshold 時，拆成每筆最多 chunkSize 的多筆掛單（0 = 不拆，維持原本單一自動掛單）
  splitThreshold: z.coerce.number().min(0).default(0),
  chunkSize: z.coerce.number().min(OFFER_MIN_AMOUNT).default(2000),
  // 利率階梯：每階 = 120 天市場分布的第 rank 百分位，weight = 該階佔分批金額的比例（會自動正規化）
  // 未設定時只有一階，即主目標利率 rank
  ladder: z.array(z.object({
    rank: z.coerce.number().min(0).max(1),
    weight: z.coerce.number().positive(),
  })).default([]),
})

const ZodConfig = z.record(z.string(), ZodConfigCurrency).default({})

// 保留金額由 webapp（透過 GitHub Contents API）寫入 config/reserve-amount.json，
// 與 workflow 的 INPUT_AUTO_RENEW_3 分開存放，避免網頁需要能改動 .github/workflows/*.yml 的權限。
const ZodReserveAmountFile = z.record(z.string(), z.coerce.number().min(0)).catch({})

function readReserveAmountFile (): Record<string, number> {
  try {
    const raw = readFileSync(new URL('../config/reserve-amount.json', import.meta.url), 'utf8')
    return ZodReserveAmountFile.parse(JSON.parse(raw))
  } catch {
    return {}
  }
}

const ZodDb = z.object({
  schema: z.literal(1),
  notified: z.record(
    z.string(),
    z.object({
      balance: z.number().transform(floatFloor8),
      creditIds: z.array(z.number().int()),
      msgId: z.number().int(),
    }).nullish().catch(null),
  ).nullish().catch(null),
}).catch({ schema: 1 })

class SkipError extends Error {}

export async function main (): Promise<void> {
  if ((await Bitfinex.v2PlatformStatus()).status === PlatformStatus.MAINTENANCE) {
    loggers.error('Bitfinex API is in maintenance mode')
    return
  }

  ymlDump('runtime', {
    script: import.meta.url,
    githubSha: process.env.GITHUB_SHA ?? null,
    node: process.version,
  })

  // 資安檢查：放貸機器人只需要讀取與放貸權限。API key 若有「提領」權限，一旦外洩（例如 repo 程式被竄改、
  // GitHub token 外洩）就能把資金提走，所以每次執行都檢查並警告，請到 Bitfinex 關閉該權限。
  const perms: Record<string, { read?: boolean, write?: boolean }> | null = await nonceRetry(async () => await keyPermissions()).catch(() => null)
  ymlDump('keyPermissions', perms)
  if (perms?.withdraw?.write === true) {
    const msg = '⚠️ Bitfinex API key 開啟了「提領（Withdraw）」權限，放貸機器人不需要此權限，請到 Bitfinex API 設定關閉'
    loggers.error(msg)
    if (notifyEnabled) await telegram.sendMessage({ text: msg }).catch(err => loggers.error([err]))
  }

  const cfg = ZodConfig.parse(parseYaml(getenv('INPUT_AUTO_RENEW_3', '')))

  const reserveAmountFile = readReserveAmountFile()
  ymlDump('reserveAmountFile', reserveAmountFile)
  for (const [currency, cfg1] of _.entries(cfg)) {
    if (currency in reserveAmountFile) cfg1.reserveAmount = reserveAmountFile[currency]
  }

  const db = ZodDb.parse((await nonceRetry(async () => await bitfinex.v2AuthReadSettings([DB_KEY])).catch(() => ({})))[DB_KEY.slice(4)])
  ymlDump('db', db)

  const wallets = _.mapKeys(await nonceRetry(async () => await bitfinex.v2AuthReadWallets()), ({ type, currency }) => `${type}:${currency}`)
  ymlDump('wallets', wallets)

  for (const [currency, cfg1] of _.entries(cfg)) {
    const trace: Record<string, any> = { currency, cfg1 }
    try {
      ymlDump(`cfg.${currency}`, {
        currency,
        ...cfg1,
        rateMinStr: rateStringify(cfg1.rateMin),
        rateMaxStr: rateStringify(cfg1.rateMax),
      })

      try {
        let prevAutoRenew = await nonceRetry(async () => await bitfinex.v2AuthReadFundingAutoStatus({ currency }))
        if (_.isNil(prevAutoRenew)) ymlDump('prevAutoRenew', { status: false })
        else {
          ymlDump('prevAutoRenew', {
            ...prevAutoRenew,
            rateStr: rateStringify(prevAutoRenew.rate),
          })
        }

        // 即時 FRR 改用 funding ticker（與 Bitfinex 網頁顯示一致）；funding stats hist 是歷史快照會落後
        const fundingTicker = await getFundingTicker({ currency })
        const frr = fundingTicker?.frr ?? 0
        // 24h 最高成交利率：直接用 ticker 的 HIGH，與 Bitfinex 網頁顯示的數字一致
        const high24h = fundingTicker?.high ?? 0
        ymlDump('fundingTicker', {
          currency,
          frr: rateStringify(frr),
          frrApr: floatFormatPercent(frr * 365),
          high24h: rateStringify(high24h),
          high24hApr: floatFormatPercent(high24h * 365),
          low24h: rateStringify(fundingTicker?.low ?? 0),
          last: rateStringify(fundingTicker?.last ?? 0),
          frrAmountAvailable: floatFormatDecimal(fundingTicker?.frrAmountAvailable ?? 0, 2),
        })


        // 明確鎖定最近 24 小時視窗，避免 `limit: 1440` 跨越超過 24h
        const now = Date.now()
        const windowStart = new Date(now - WINDOW_MS)
        const windowEnd = new Date(now)

        const fetchCandles = async (period: { start: number, end: number }) => {
          const list = await Bitfinex.v2CandlesHist({
            aggregation: 30,
            currency,
            limit: 10000,
            periodEnd: period.end,
            periodStart: period.start,
            sort: BitfinexSort.DESC,
            start: windowStart,
            end: windowEnd,
            timeframe: '1m',
          })
          return { list, valid: list.filter(c => c.volume > 0 && c.high > 0) }
        }

        const { list: candles, valid: validCandles } = await fetchCandles(CANDLE_PERIOD)

        const newestCandleTs = validCandles[0] != null ? +validCandles[0].mts : null
        const oldestCandleTs = validCandles.at(-1) != null ? +validCandles.at(-1)!.mts : null
        const actualSpanHours = newestCandleTs != null && oldestCandleTs != null
          ? _.round((newestCandleTs - oldestCandleTs) / 3_600_000, 2)
          : null
        ymlDump('candleMetrics', {
          requestedWindowStart: dayjs(windowStart).utcOffset(8).format('M/D HH:mm:ss'),
          requestedWindowEnd: dayjs(windowEnd).utcOffset(8).format('M/D HH:mm:ss'),
          rawCount: candles.length,
          validEntries: validCandles.length,
          firstValidCandle: newestCandleTs != null ? dayjs(newestCandleTs).utcOffset(8).format('M/D HH:mm:ss') : null,
          lastValidCandle: oldestCandleTs != null ? dayjs(oldestCandleTs).utcOffset(8).format('M/D HH:mm:ss') : null,
          actualSpanHours,
          candlePeriod: `p${CANDLE_PERIOD.start}~p${CANDLE_PERIOD.end}`,
          candleHigh24h: rateStringify(validCandles.length > 0 ? _.maxBy(validCandles, 'high')!.high : 0),
        })

        // 定價：120 天市場最近 24h 加權收盤利率分布的第 rank 百分位；沒有成交時退回 FRR
        const marketRate = weightedClosePercentile(validCandles, now, cfg1.rank)
        if (_.isNil(marketRate) && !(frr > 0)) {
          throw new SkipError(`[${currency}] no 120-day trades in 24h and no FRR, skip.`)
        }
        const targetRate = marketRate ?? frr

        // === 診斷 log ===
        // 以下百分位分布不參與定價，只用來對照「目標利率落在 120 天市場的哪個位置」
        const weightedRanges = buildRangesBI(validCandles, now, true)
        const rawRanges = buildRangesBI(validCandles, now, false)
        const totalWeightedVol = weightedRanges.reduce((s, r) => s + r.vol, 0n)
        const totalRawVol = rawRanges.reduce((s, r) => s + r.vol, 0n)


        // 0. 成交量百分位分布（有時間權重）
        const percentiles = [0.1, 0.25, 0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 0.99]
        const pctMap: Record<string, string> = {}
        for (const p of percentiles) {
          pctMap[`p${_.round(p * 100)}`] = rateStringify(Number(binarySearchRateBI(weightedRanges, totalWeightedVol, BigInt(_.round(p * 1e8)))) / 1e8)
        }
        ymlDump('distribution', pctMap)

        const rawPctMap: Record<string, string> = {}
        for (const p of percentiles) {
          rawPctMap[`p${_.round(p * 100)}`] = rateStringify(Number(binarySearchRateBI(rawRanges, totalRawVol, BigInt(_.round(p * 1e8)))) / 1e8)
        }
        ymlDump('distributionNoDecay', rawPctMap)

        // 1. 最近 2 小時 vs 之前 22 小時（都限定在最近 24 小時視窗內）
        const recentCutoff = now - RECENT_WINDOW_MS
        const recentCandles = validCandles.filter(c => +c.mts >= recentCutoff)
        const olderCandles = validCandles.filter(c => +c.mts < recentCutoff)
        const avgHigh = (list: Array<{ high: number }>): number =>
          list.length > 0 ? _.meanBy(list, 'high') : 0
        ymlDump('recentVsOlder', {
          recent2h: {
            count: recentCandles.length,
            avgHigh: rateStringify(avgHigh(recentCandles)),
            totalVol: floatFormatDecimal(_.sumBy(recentCandles, 'volume'), 2),
          },
          older22h: {
            count: olderCandles.length,
            avgHigh: rateStringify(avgHigh(olderCandles)),
            totalVol: floatFormatDecimal(_.sumBy(olderCandles, 'volume'), 2),
          },
        })

        // 2. High vs Close 差距分析
        const highCloseGaps = validCandles
          .map(c => ({ gapPct: (c.high - c.close) / c.high, volume: c.volume }))
        const significantGaps = highCloseGaps.filter(g => g.gapPct > 0.3)
        ymlDump('highCloseAnalysis', {
          totalCandles: highCloseGaps.length,
          avgGapPct: floatFormatPercent(_.meanBy(highCloseGaps, 'gapPct')),
          medianGapPct: floatFormatPercent(_.sortBy(highCloseGaps, 'gapPct')[Math.floor(highCloseGaps.length / 2)]?.gapPct ?? 0),
          significantGapCount: significantGaps.length,
          significantGapAvgVol: floatFormatDecimal(_.meanBy(significantGaps, 'volume') ?? 0, 2),
          normalGapAvgVol: floatFormatDecimal(_.meanBy(highCloseGaps.filter(g => g.gapPct <= 0.3), 'volume') ?? 0, 2),
        })

        // 3. 每小時 high 均值趨勢（只看最近 24 小時有效 candles）
        const hourlyBuckets: Record<number, { sumRate: number, count: number }> = {}
        for (const c of validCandles) {
          const hour = new Date(+c.mts).getUTCHours()
          if (!hourlyBuckets[hour]) hourlyBuckets[hour] = { sumRate: 0, count: 0 }
          hourlyBuckets[hour].sumRate += c.high
          hourlyBuckets[hour].count++
        }
        const hourlyRates: Record<string, string> = {}
        for (const h of _.sortBy(_.keys(hourlyBuckets).map(Number))) {
          const b = hourlyBuckets[h]
          hourlyRates[`${String(h).padStart(2, '0')}:00`] = `${rateStringify(b.count > 0 ? b.sumRate / b.count : 0)} cnt=${b.count}`
        }
        ymlDump('hourlyRates', hourlyRates)

        const finalRate = _.clamp(targetRate, cfg1.rateMin, cfg1.rateMax)
        const periodFor = (rate: number): number => rate >= cfg1.longMinRate ? LENDING_PERIOD : cfg1.shortPeriod
        const finalPeriod = periodFor(finalRate)

        // 目標利率落在「實際借出天期」市場成交量的哪個百分位，用來判讀掛得出去的機率
        const targetPercentile = totalWeightedVol > 0n
          ? (() => {
              const targetBI = BigInt(_.round(targetRate * 1e8))
              let vol = 0n
              for (const { low, high, vol: v } of weightedRanges) {
                if (targetBI < low) break
                vol += targetBI >= high ? v : v * (targetBI - low + 1n) / (high - low + 1n)
              }
              return Number(vol * 10000n / totalWeightedVol) / 10000
            })()
          : null

        ymlDump('pricing', {
          method: 'p120_weighted_close_percentile',
          rank: cfg1.rank,
          marketRate: marketRate != null ? rateStringify(marketRate) : null,
          source: marketRate != null ? `p${CANDLE_PERIOD.start}~p${CANDLE_PERIOD.end} 24h` : 'FRR fallback (no 120-day trades)',
          frr: rateStringify(frr),
          tickerHigh24h: rateStringify(high24h),
          targetRate,
          targetRateStr: rateStringify(targetRate),
          finalRate,
          finalRateStr: rateStringify(finalRate),
          targetPercentileInMarket: targetPercentile != null ? floatFormatPercent(targetPercentile) : null,
          finalPeriod,
          periodSource: finalPeriod === LENDING_PERIOD ? `rate ≥ longMinRate ${rateStringify(cfg1.longMinRate)}` : `rate < longMinRate → ${cfg1.shortPeriod}d`,
        })

        const newAutoRenew = trace.newAutoRenew = {
          amount: cfg1.amount,
          currency,
          period: finalPeriod,
          rate: finalRate,
        }

        let walletAvailable = (wallets[`funding:${currency}`] as any)?.availableBalance ?? 0

        // 循序呼叫避免 nonce 衝突：需要已借出與掛單中的金額，才能算出扣除保留金額後可自動借出的上限
        const creditsRaw = await nonceRetry(async () => await bitfinex.v2AuthReadFundingCredits({ currency }))
        let orders = await nonceRetry(async () => await bitfinex.v2AuthReadFundingOffers({ currency }))
        const creditsForCalc = trace.creditsForCalc = _.chain(creditsRaw)
          .filter(({ side }) => side === 1)
          .map(credit => _.pick(credit, ['id', 'amount', 'rate', 'period', 'mtsOpening']))
          .value()
        const creditsAmountSum = trace.creditsAmountSum = _.sumBy(creditsForCalc, 'amount')
        const ordersAmountSum = trace.ordersAmountSum = _.sumBy(orders, 'amount')
        // 帳戶總金額 = 可用 + 已借出 + 掛單中（避免入金後利用率失真）
        const totalAmount = trace.totalAmount = walletAvailable + creditsAmountSum + ordersAmountSum

        // 保留金額：扣除保留金額後，若剩餘可借出上限低於 Bitfinex 最低借出金額，代表已無可借出的餘額，暫停自動借出
        let reserveHold = false
        if (cfg1.reserveAmount > 0) {
          const reserveCap = floatFloor8(totalAmount - cfg1.reserveAmount)
          if (reserveCap < RESERVE_MIN_LENDABLE) {
            reserveHold = true
          } else {
            newAutoRenew.amount = cfg1.amount > 0 ? _.min([cfg1.amount, reserveCap])! : reserveCap
          }
        }
        trace.reserveHold = reserveHold

        ymlDump('newAutoRenew', { ...newAutoRenew, rateStr: rateStringify(newAutoRenew.rate) })
        ymlDump('reserve', {
          reserveAmount: cfg1.reserveAmount,
          totalAmount: floatFormatDecimal(totalAmount, 3),
          reserveHold,
        })

        // 利率階梯最上層的利率；殭屍掛單判斷要以它為準，避免把剛掛的高階單當成殭屍單取消
        const clampRate = (r: number): number => floatFloor8(_.clamp(r, cfg1.rateMin, cfg1.rateMax))
        const ladderTiers = (cfg1.ladder.length > 0 ? cfg1.ladder : [{ rank: cfg1.rank, weight: 1 }])
          .map(t => ({ ...t, rate: clampRate(weightedClosePercentile(validCandles, now, t.rank) ?? frr) }))
        ymlDump('ladderTiers', ladderTiers.map(t => ({ rank: t.rank, weight: t.weight, rate: rateStringify(t.rate) })))
        const ladderTopRate = _.max([finalRate, ..._.map(ladderTiers, 'rate')])!

        // === 大額分批出借 ===
        // 一次把大筆資金整筆借出，容易整筆鎖在當下的低利率，或好利率的大單被借款人提早還款。
        // 拆成多筆、利率呈階梯分布，分散給不同借款人、在不同時間到期，降低這兩種風險。
        // Bitfinex 自動借出（auto-renew）只會把可用餘額整筆掛成一張單，所以大額時先停用它，
        // 由程式手動掛出多筆，最後再啟用 auto-renew 接手到期歸還的小額資金。
        if (!reserveHold && cfg1.splitThreshold > 0) {
          // 會被取消後重新拆分的掛單：殭屍單（利率太高）＋ 大額單（例如 auto-renew 在兩次執行之間把歸還資金整筆掛出）
          const reofferOffers = orders.filter((o: any) => o.rate > ladderTopRate * STALE_OFFER_RATIO || o.amount > cfg1.splitThreshold)
          const lendableEstimate = walletAvailable + _.sumBy(reofferOffers, 'amount') - cfg1.reserveAmount
          ymlDump('split', {
            splitThreshold: cfg1.splitThreshold,
            chunkSize: cfg1.chunkSize,
            lendableEstimate: floatFormatDecimal(lendableEstimate, 2),
            reofferOffers: reofferOffers.length,
          })
          if (lendableEstimate >= cfg1.splitThreshold) {
            // 先停用 auto-renew，否則取消掛單後 Bitfinex 會立刻把資金整筆掛出
            if (!_.isNil(prevAutoRenew)) {
              await nonceRetry(async () => await bitfinex.v2AuthWriteFundingAuto({ currency, status: 0 }))
              prevAutoRenew = null
              await scheduler.wait(1000)
            }
            for (const offer of reofferOffers) {
              await nonceRetry(async () => await rest.cancelFundingOffer({ id: offer.id }))
                .then(() => loggers.log(`Cancelled offer ${offer.id} for re-split: ${floatFormatDecimal(offer.amount, 2)} @ ${rateStringify(offer.rate)}`))
                .catch((err: any) => loggers.error([_.set(err, 'data.reofferOffer', offer)]))
              await scheduler.wait(1000)
            }
            orders = await nonceRetry(async () => await bitfinex.v2AuthReadFundingOffers({ currency }))
            const freshWallets = await nonceRetry(async () => await bitfinex.v2AuthReadWallets())
            walletAvailable = (_.find(freshWallets, { type: 'funding', currency }) as any)?.availableBalance ?? 0

            const lendable = floatFloor8(walletAvailable - cfg1.reserveAmount)
            const chunks = buildLadderChunks(lendable, ladderTiers, cfg1.chunkSize)
              .map(c => ({ ...c, period: periodFor(c.rate) }))
            if (chunks.length > 0) {
              ymlDump('splitOffers', chunks.map(c => ({ ...c, rateStr: rateStringify(c.rate) })))
              for (const chunk of chunks) {
                await nonceRetry(async () => await rest._makeAuthRequest('/auth/w/funding/offer/submit', {
                  type: 'LIMIT',
                  symbol: `f${currency}`,
                  amount: chunk.amount.toFixed(8),
                  rate: chunk.rate.toFixed(8),
                  period: chunk.period,
                  flags: 0,
                }))
                  .then(() => loggers.log(`Submitted offer ${floatFormatDecimal(chunk.amount, 2)} @ ${rateStringify(chunk.rate)} ${chunk.period}d`))
                  .catch((err: any) => loggers.error([_.set(err, 'data.chunk', chunk)]))
                await scheduler.wait(1000)
              }
              walletAvailable = 0
            }
          }
        }

        const settingsChanged = !reserveHold && !_.isMatch(prevAutoRenew ?? {}, newAutoRenew)

        if (reserveHold) {
          trace.autoRenewChanged = !_.isNil(prevAutoRenew)
          if (!_.isNil(prevAutoRenew)) {
            await nonceRetry(async () => await bitfinex.v2AuthWriteFundingAuto({ currency, status: 0 }))
            loggers.log(`Available (${floatFormatDecimal(totalAmount, 2)}) - reserve (${floatFormatDecimal(cfg1.reserveAmount, 2)}) < ${RESERVE_MIN_LENDABLE}, pausing auto-funding`)
            await scheduler.wait(1000)
          } else {
            loggers.log(`Available (${floatFormatDecimal(totalAmount, 2)}) within reserve (${floatFormatDecimal(cfg1.reserveAmount, 2)}), auto-funding stays paused`)
          }
        } else if (!settingsChanged && walletAvailable < 1) {
          trace.autoRenewChanged = false
          loggers.log('Setting of auto-renew no change.')
        } else {
          trace.autoRenewChanged = true
          if (settingsChanged) {
            // 利率/天期有變更：Bitfinex 自動掛單需先停用才能改利率，但「不」取消既有掛單。
            // 停用本身不會取消掛單，既有掛單維持原利率自然成交或到期，避免拆單空窗把全錢包閒置；
            // 重新啟用後 Bitfinex 會以新利率持續自動續借歸還與閒置資金。
            if (!_.isNil(prevAutoRenew)) await nonceRetry(async () => await bitfinex.v2AuthWriteFundingAuto({ currency, status: 0 }))
            loggers.log(`Rate changed to ${rateStringify(newAutoRenew.rate)}, updating auto-funding (offers kept)`)
          } else {
            // 設定未變，但有閒置資金（如到期歸還），直接重新觸發自動掛單讓 Bitfinex 掛出閒置資金
            loggers.log(`Available balance ${floatFormatDecimal(walletAvailable, 2)}, re-triggering auto-funding`)
          }
          await nonceRetry(async () => await bitfinex.v2AuthWriteFundingAuto({
            ...newAutoRenew,
            rate: floatFloor8(newAutoRenew.rate * 100), // API 要的是百分比
            status: 1,
          })).catch(err => { throw _.set(err, 'data.newAutoRenew', newAutoRenew) })
          await scheduler.wait(1000)
        }

        // 殭屍掛單：Bitfinex 的 auto-renew 只影響「之後新掛的單」，既有掛單會永遠保留原利率。
        // 行情下跌後那些單就卡在市場外永遠不會成交，所以主動取消，讓資金回到可用餘額重新掛出。
        if (!reserveHold) {
          const staleOffers = orders.filter((o: any) => o.rate > ladderTopRate * STALE_OFFER_RATIO)
          if (staleOffers.length > 0) {
            ymlDump('staleOffers', staleOffers.map((o: any) => ({
              id: o.id,
              amount: floatFormatDecimal(o.amount, 2),
              rate: rateStringify(o.rate),
              period: o.period,
            })))
            for (const offer of staleOffers) {
              await nonceRetry(async () => await rest.cancelFundingOffer({ id: offer.id }))
                .then(() => loggers.log(`Cancelled stale offer ${offer.id}: ${floatFormatDecimal(offer.amount, 2)} @ ${rateStringify(offer.rate)} (target ${rateStringify(finalRate)})`))
                .catch((err: any) => loggers.error([_.set(err, 'data.staleOffer', offer)]))
              await scheduler.wait(1000)
            }
            // 取消後資金回到可用餘額，重新觸發自動掛單讓它以新利率掛出。
            // 此時 auto-renew 已是啟用狀態，直接送 status:1 會被 Bitfinex 以
            // 「Auto-renew already active」(10001) 拒絕，必須先停用再啟用。
            await nonceRetry(async () => await bitfinex.v2AuthWriteFundingAuto({ currency, status: 0 }))
            await scheduler.wait(1000)
            await nonceRetry(async () => await bitfinex.v2AuthWriteFundingAuto({
              ...newAutoRenew,
              rate: floatFloor8(newAutoRenew.rate * 100),
              status: 1,
            })).catch(err => { throw _.set(err, 'data.newAutoRenew', newAutoRenew) })
            await scheduler.wait(1000)
          }
        }
      } catch (err) {
        if (!(err instanceof SkipError)) throw err
        loggers.log(err.message)
      }

      const wallet = wallets[`funding:${currency}`] ?? { balance: 0 }
      if (notifyEnabled && wallet.balance >= Number.EPSILON && !_.isNil(trace.newAutoRenew)) {
        const db1: Record<string, any> = db.notified?.[currency] ?? {}
        const autoRenew = _.pickBy(trace.newAutoRenew, _.isNumber)

        // 沿用前面計算自動借出上限時已取得的已借出／掛單資料，避免重複呼叫造成 nonce 衝突
        const creditsForCalc = trace.creditsForCalc
        const creditsAmountSum = trace.creditsAmountSum
        const creditIds = _.sortBy(_.map(creditsForCalc, 'id'))
        const ordersAmountSum = trace.ordersAmountSum
        const totalAmount = trace.totalAmount
        // 綜合 APR（基於帳戶總金額）、借出 APR（僅借出部分，不受入金稀釋）
        const weightedRateSum = _.sumBy(creditsForCalc, c => c.rate * c.amount)
        const portfolioApr = totalAmount > 0 ? weightedRateSum * 365 / totalAmount : 0
        const borrowedApr = creditsAmountSum > 0 ? weightedRateSum * 365 / creditsAmountSum : 0
        const credits = _.map(creditsForCalc, credit => ({
          ...credit,
          mtsOpening: dayjs(credit.mtsOpening).utcOffset(8).format('M/D HH:mm'),
          rate: floatFormatPercent(credit.rate, 6),
          apr: floatFormatPercent(credit.rate * 365),
        }))

        const nowts = dayjs().utcOffset(8)
        const msgText = [
          telegram.tgMdEscape(`# ${filename}: ${currency} 狀態

投資額: ${floatFormatDecimal(totalAmount, 3)}
已借出: ${floatFormatDecimal(creditsAmountSum, 3)} (${progressPercent(creditsAmountSum, totalAmount)})
掛單中: ${floatFormatDecimal(ordersAmountSum, 3)} (${progressPercent(ordersAmountSum, totalAmount)})${cfg1.reserveAmount > 0 ? `\n保留金額: ${floatFormatDecimal(cfg1.reserveAmount, 3)} (${trace.reserveHold ? '自動借出已暫停' : '借出中'})` : ''}
自動掛單設定:
    利率: ${floatFormatPercent(autoRenew.rate, 6)}
    APR: ${floatFormatPercent(autoRenew.rate * 365)}
    天數: ${autoRenew.period}
收益率:
    借出APR: ${floatFormatPercent(borrowedApr)}
    綜合APR: ${floatFormatPercent(portfolioApr)}`),
          `更新: ${telegram.tgMdEscape(nowts.format('M/D HH:mm'))}\n`,
          '**>```',
          ymlStringify({ credits }),
          '```||',
        ].join('\n')

        const sendAndSave = async () => {
          const res1 = await telegram.sendMessage({ parse_mode: 'MarkdownV2', text: msgText })
          _.set(db, `notified.${currency}`, { msgId: res1.message_id, balance: totalAmount, creditIds })
        }
        const reuseMsgId = _.isNumber(db1.msgId)
          && floatIsEqual(db1.balance, totalAmount)
          && _.isEqual(db1.creditIds, creditIds)
        if (reuseMsgId) {
          try {
            await telegram.editMessageText({ message_id: db1.msgId, parse_mode: 'MarkdownV2', text: msgText })
          } catch {
            await sendAndSave()
          }
        } else {
          if (_.isNumber(db1.msgId)) await telegram.deleteMessage({ message_id: db1.msgId }).catch(() => {})
          await sendAndSave()
        }
      }
    } catch (err) {
      _.update(err, `data.main.${currency}`, old => old ?? trace)
      loggers.error([err])
    } finally {
      loggers.log('- - -\n')
    }
  }

  ymlDump('newDb', db)
  await nonceRetry(async () => await bitfinex.v2AuthWriteSettingsSet({ [DB_KEY]: ZodDb.parse(db) as any })).catch(loggers.error)
}

export function rateToPeriod (periodMap: z.output<typeof ZodConfigPeriod>, rateTarget: number): number {
  const ctxPeriod: Record<string, number | null> = { lower: null, target: null, upper: null }
  for (const entry of _.entries(periodMap)) {
    const [period, rate] = [_.toSafeInteger(entry[0]), _.toFinite(entry[1])]
    if (rateTarget >= rate) ctxPeriod.lower = _.max([ctxPeriod.lower ?? period, period])
    if (rateTarget <= rate) ctxPeriod.upper = _.min([ctxPeriod.upper ?? period, period])
  }

  if (_.isNil(ctxPeriod.lower)) ctxPeriod.target = 2
  else if (_.isNil(ctxPeriod.upper)) ctxPeriod.target = ctxPeriod.lower
  else if (ctxPeriod.lower === ctxPeriod.upper) ctxPeriod.target = ctxPeriod.lower
  else ctxPeriod.target = Math.trunc(ctxPeriod.lower + (ctxPeriod.upper - ctxPeriod.lower) * (rateTarget - periodMap[ctxPeriod.lower]) / (periodMap[ctxPeriod.upper] - periodMap[ctxPeriod.lower]))

  return _.clamp(ctxPeriod.target, 2, 120)
}

class NotMainModuleError extends Error {}
try {
  if (!_.startsWith(import.meta.url, 'file:')) throw new NotMainModuleError()
  const modulePath = url.fileURLToPath(import.meta.url)
  if (process.argv[1] !== modulePath) throw new NotMainModuleError()
  await main()
} catch (err) {
  if (!(err instanceof NotMainModuleError)) {
    loggers.error([err])
    process.exit(1)
  }
}
