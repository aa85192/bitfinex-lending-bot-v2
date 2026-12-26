/*
yarn tsx ./bin/funding-auto-renew-3.ts

放貸機器人主程式（策略 v4）。決策邏輯（純函式）在 lib/lending-strategy.ts，這裡只負責呼叫 API。

每個幣別的流程（processCurrency）：
1. 定價：抓最近 24 小時 p91~p120 天期的 1 分鐘 K 線，取「收盤利率 × 成交量（有上限）× 時間權重」
   分布的第 rank 百分位當目標利率；沒有 120 天成交時退回 FRR。夾在 rateMin ~ rateMax 之間。
   24 小時的 K 線少於 minCandles 根時，另算最近 72 小時，兩者取較低，避免少數高價成交拉高利率。
   不用 funding ticker 的 24h 最高（所有天期混在一起，短天期常暴衝），也不用 Funding Book（只有沒人借的掛單）。
2. 天期：利率 ≥ longMinRate 借 120 天；否則借 shortPeriod 天，讓資金早點回來重新定價。
3. 保留金額：帳戶總額 - reserveAmount 低於 RESERVE_MIN_LENDABLE 時暫停自動借出。
4. 大額分批：可借出 ≥ splitThreshold 時，停用 auto-renew、依 ladder 各階利率與比例拆成多筆手動掛單，
   之後再啟用 auto-renew 接手到期歸還的小額資金。
5. 更新 auto-renew（Bitfinex 規定：改利率要先停用再啟用；停用不會取消既有掛單）。
6. 取消殭屍掛單（利率 > 階梯最高 × 1.05），讓資金以新利率重掛。
   掛超過 maxOfferAgeMinutes 仍未成交的單，降一階重掛。
7. 發 Telegram 狀態通知（同一組借出狀態沿用同一則訊息）。

設定來源：workflow 的 INPUT_AUTO_RENEW_3（YAML）＋ config/reserve-amount.json（webapp 寫入的保留金額）。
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
import {
  autoRenewAmount,
  buildLadderChunks,
  conservativePercentile,
  isStaleOffer,
  LONG_PERIOD,
  OFFER_MIN_AMOUNT,
  periodFor,
  selectReofferOffers,
  stepDownOffers,
  weightedClosePercentile,
  type Candle,
} from '../lib/lending-strategy.ts'
import { createLoggersByUrl, ymlStringify } from '../lib/logger.mjs'
import * as telegram from '../lib/telegram.mjs'

const loggers = createLoggersByUrl(import.meta.url)
const filename = new URL(import.meta.url).pathname.replace(/^.*?([^/\\]+)\.[^.]+$/, '$1')
const DB_KEY = `api:wtkuo_${filename}`
const RATE_MIN = 0.0001 // APR 3.65%
const RESERVE_MIN_LENDABLE = 50 // Bitfinex 自動借出最小金額（USD 或等值），低於此視為保留金額已全數保留
const WINDOW_MS = 24 * 60 * 60 * 1000
const FALLBACK_WINDOW_MS = 3 * WINDOW_MS
// 定價用的 K 線天期區間：對齊實際借出的 120 天（長短天期行情差很多，2~30 天中位數約 7%、91~120 天約 11%）
const CANDLE_PERIOD = { start: 91, end: 120 }
// 連續寫入 API 之間的間隔，避免 Bitfinex 限流
const API_GAP_MS = 1000
const DIAGNOSTIC_PERCENTILES = [0.1, 0.25, 0.5, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 0.99]

const bitfinex = new Bitfinex({
  apiKey: getenv('BITFINEX_API_KEY'),
  apiSecret: getenv('BITFINEX_API_SECRET'),
  affCode: getenv('BITFINEX_AFF_CODE'),
})

// workflow 會在同一次觸發內重跑多輪（補回被 GitHub 節流丟掉的排程），只有最後一輪才發 Telegram。
const notifyEnabled = getenv('INPUT_NOTIFY', '1') !== '0'

// ===== 設定 =====

const ZodConfigCurrency = z.object({
  // auto-renew 最多借出金額，0 = 不限制
  amount: z.coerce.number().min(0).default(0),
  // 保留不借出的金額（會被 config/reserve-amount.json 覆寫）
  reserveAmount: z.coerce.number().min(0).default(0),
  // 目標利率 = 120 天市場最近 24h 加權收盤利率分布的第 rank 百分位
  rank: z.coerce.number().min(0).max(1).default(0.65),
  // 24h 的 K 線少於此根數時，取 24h 與 72h 定價的較低者（0 = 固定 24h）
  minCandles: z.coerce.number().int().min(0).default(0),
  // 掛單超過此分鐘數仍未成交就降一階（0 = 停用）
  maxOfferAgeMinutes: z.coerce.number().min(0).default(0),
  // 利率 ≥ longMinRate 借 120 天，低於則借 shortPeriod 天
  longMinRate: z.coerce.number().min(0).default(0.000219),
  shortPeriod: z.coerce.number().int().min(2).max(120).default(30),
  rateMax: z.coerce.number().min(RATE_MIN).default(0.01),
  rateMin: z.coerce.number().min(RATE_MIN).default(0.0002),
  // 大額分批出借：可借出金額 ≥ splitThreshold 時，拆成每筆最多 chunkSize 的多筆掛單（0 = 不拆）
  splitThreshold: z.coerce.number().min(0).default(0),
  chunkSize: z.coerce.number().min(OFFER_MIN_AMOUNT).default(2000),
  // 利率階梯：每階 = 分布的第 rank 百分位，weight = 該階佔分批金額的比例（會自動正規化）
  // 未設定時只有一階，即主目標利率 rank
  ladder: z.array(z.object({
    rank: z.coerce.number().min(0).max(1),
    weight: z.coerce.number().positive(),
  })).default([]),
})
type ConfigCurrency = z.output<typeof ZodConfigCurrency>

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

// 存在 Bitfinex user settings 的小型狀態：上次 Telegram 訊息，用來判斷要編輯舊訊息還是發新訊息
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
type Db = z.output<typeof ZodDb>

class SkipError extends Error {}

// ===== API 小工具 =====

function ymlDump (key: string, val: any): void {
  loggers.log({ [key]: val })
}

// 與 gh-pages 共用同一把 API key，兩個 workflow 同時啟動時 auth 呼叫會撞 nonce，
// 所以每個 auth 呼叫都包一層重試（詳見 lib/bitfinex.mjs 的 withNonceRetry）
const nonceRetry = async <T>(fn: () => Promise<T>): Promise<T> =>
  await withNonceRetryRaw(fn, { label: filename })

interface AutoRenewSetting { amount: number, currency: string, period: number, rate: number }

async function disableAutoRenew (currency: string): Promise<void> {
  await nonceRetry(async () => await bitfinex.v2AuthWriteFundingAuto({ currency, status: 0 }))
  await scheduler.wait(API_GAP_MS)
}

// 已啟用時再送 status:1 會被拒絕（10001 Auto-renew already active），呼叫前必須確定已停用
async function enableAutoRenew (setting: AutoRenewSetting): Promise<void> {
  await nonceRetry(async () => await bitfinex.v2AuthWriteFundingAuto({
    ...setting,
    rate: floatFloor8(setting.rate * 100), // API 要的是百分比
    status: 1,
  })).catch(err => { throw _.set(err, 'data.newAutoRenew', setting) })
  await scheduler.wait(API_GAP_MS)
}

interface Offer { id: number, amount: number, rate: number, period: number, mtsCreate: Date }

// 個別取消失敗只記錄、不中斷（掛單可能剛好被借走）；回傳成功取消的單
async function cancelOffers (offers: Offer[], reason: string): Promise<Offer[]> {
  const cancelled: Offer[] = []
  for (const offer of offers) {
    await nonceRetry(async () => await rest.cancelFundingOffer({ id: offer.id }))
      .then(() => {
        cancelled.push(offer)
        loggers.log(`Cancelled ${reason} offer ${offer.id}: ${floatFormatDecimal(offer.amount, 2)} @ ${rateStringify(offer.rate)}`)
      })
      .catch((err: any) => loggers.error([_.set(err, 'data.offer', offer)]))
    await scheduler.wait(API_GAP_MS)
  }
  return cancelled
}

async function submitOffer (currency: string, offer: { amount: number, rate: number, period: number }): Promise<void> {
  await nonceRetry(async () => await rest._makeAuthRequest('/auth/w/funding/offer/submit', {
    type: 'LIMIT',
    symbol: `f${currency}`,
    amount: offer.amount.toFixed(8),
    rate: offer.rate.toFixed(8),
    period: offer.period,
    flags: 0,
  }))
    .then(() => loggers.log(`Submitted offer ${floatFormatDecimal(offer.amount, 2)} @ ${rateStringify(offer.rate)} ${offer.period}d`))
    .catch((err: any) => loggers.error([_.set(err, 'data.offer', offer)]))
  await scheduler.wait(API_GAP_MS)
}

async function readFundingAvailable (currency: string): Promise<number> {
  const wallets = await nonceRetry(async () => await bitfinex.v2AuthReadWallets())
  return (_.find(wallets, { type: 'funding', currency }) as any)?.availableBalance ?? 0
}

// ===== 市場資料 =====

interface Market { frr: number, candles: Candle[], longCandles: Candle[] | null, now: number }

async function fetchMarket (currency: string, minCandles: number): Promise<Market> {
  // 即時 FRR 用 funding ticker（與 Bitfinex 網頁顯示一致）；funding stats hist 是歷史快照會落後
  const ticker = await getFundingTicker({ currency })
  const frr = ticker?.frr ?? 0
  ymlDump('fundingTicker', {
    frr: rateStringify(frr),
    high24h: rateStringify(ticker?.high ?? 0),
    low24h: rateStringify(ticker?.low ?? 0),
    last: rateStringify(ticker?.last ?? 0),
    frrAmountAvailable: floatFormatDecimal(ticker?.frrAmountAvailable ?? 0, 2),
  })

  // 明確鎖定最近 24 小時視窗，避免 limit 跨越超過 24h
  const now = Date.now()
  const fetchCandles = async (windowMs: number) => await Bitfinex.v2CandlesHist({
    aggregation: 30,
    currency,
    limit: 10000,
    periodStart: CANDLE_PERIOD.start,
    periodEnd: CANDLE_PERIOD.end,
    sort: BitfinexSort.DESC,
    start: new Date(now - windowMs),
    end: new Date(now),
    timeframe: '1m',
  })
  const isValid = (c: { volume: number, high: number }): boolean => c.volume > 0 && c.high > 0
  const list = await fetchCandles(WINDOW_MS)
  const candles = list.filter(isValid)
  const longCandles = candles.length < minCandles ? (await fetchCandles(FALLBACK_WINDOW_MS)).filter(isValid) : null
  const fmtTs = (c?: Candle): string | null => c != null ? dayjs(c.mts).utcOffset(8).format('M/D HH:mm') : null

  // 診斷 log：定價所用分布的各百分位，用來對照目標利率落在 120 天市場的哪個位置
  ymlDump('market', {
    candlePeriod: `p${CANDLE_PERIOD.start}~p${CANDLE_PERIOD.end}`,
    candles: `${candles.length} valid / ${list.length} raw`,
    longWindowCandles: longCandles?.length ?? null,
    newest: fmtTs(candles[0]),
    oldest: fmtTs(candles.at(-1)),
    totalVolume: floatFormatDecimal(_.sumBy(candles, 'volume'), 2),
    distribution: Object.fromEntries(DIAGNOSTIC_PERCENTILES.map(p => {
      const rate = weightedClosePercentile(candles, now, p)
      return [`p${_.round(p * 100)}`, rate != null ? rateStringify(rate) : null]
    })),
  })
  return { frr, candles, longCandles, now }
}

// ===== 每個幣別的處理 =====

interface CurrencyResult {
  newAutoRenew: AutoRenewSetting
  credits: Array<{ id: number, amount: number, rate: number, period: number, mtsOpening: Date }>
  creditsAmountSum: number
  ordersAmountSum: number
  totalAmount: number
  reserveHold: boolean
}

async function processCurrency (currency: string, cfg1: ConfigCurrency, walletAvailableAtStart: number): Promise<CurrencyResult> {
  const prevAutoRenew = await nonceRetry(async () => await bitfinex.v2AuthReadFundingAutoStatus({ currency }))
  let autoRenewActive = !_.isNil(prevAutoRenew)
  ymlDump('prevAutoRenew', autoRenewActive ? { ...prevAutoRenew, rateStr: rateStringify(prevAutoRenew!.rate) } : { status: false })

  // --- 1. 定價 ---
  const { frr, candles, longCandles, now } = await fetchMarket(currency, cfg1.minCandles)
  const marketRate = conservativePercentile(candles, longCandles, now, cfg1.rank)
  if (_.isNil(marketRate) && !(frr > 0)) throw new SkipError(`[${currency}] no 120-day trades and no FRR, skip.`)
  const clampRate = (r: number): number => _.clamp(r, cfg1.rateMin, cfg1.rateMax)
  const finalRate = clampRate(marketRate ?? frr)
  const finalPeriod = periodFor(finalRate, cfg1)

  // 利率階梯；殭屍掛單判斷以最上層利率為準，避免把剛掛的高階單當成殭屍單取消
  const ladderTiers = (cfg1.ladder.length > 0 ? cfg1.ladder : [{ rank: cfg1.rank, weight: 1 }])
    .map(t => ({ ...t, rate: floatFloor8(clampRate(conservativePercentile(candles, longCandles, now, t.rank) ?? frr)) }))
  const ladderTopRate = _.max([finalRate, ..._.map(ladderTiers, 'rate')])!

  ymlDump('pricing', {
    rank: cfg1.rank,
    marketRate: marketRate != null ? rateStringify(marketRate) : null,
    source: marketRate != null ? 'p120 weighted close percentile' : 'FRR fallback (no 120-day trades)',
    frr: rateStringify(frr),
    finalRate: rateStringify(finalRate),
    finalPeriod,
    periodSource: finalPeriod === LONG_PERIOD ? `rate ≥ longMinRate ${rateStringify(cfg1.longMinRate)}` : `rate < longMinRate → ${cfg1.shortPeriod}d`,
    ladderTiers: ladderTiers.map(t => ({ rank: t.rank, weight: t.weight, rate: rateStringify(t.rate) })),
  })

  // --- 2. 帳戶狀態與保留金額 ---
  // 循序呼叫避免 nonce 衝突
  const creditsRaw = await nonceRetry(async () => await bitfinex.v2AuthReadFundingCredits({ currency }))
  let orders: Offer[] = await nonceRetry(async () => await bitfinex.v2AuthReadFundingOffers({ currency }))
  const credits = creditsRaw
    .filter(({ side }) => side === 1)
    .map(c => _.pick(c, ['id', 'amount', 'rate', 'period', 'mtsOpening']))
  const creditsAmountSum = _.sumBy(credits, 'amount')
  const ordersAmountSum = _.sumBy(orders, 'amount')
  let walletAvailable = walletAvailableAtStart
  // 帳戶總金額 = 可用 + 已借出 + 掛單中（避免入金後利用率失真）
  const totalAmount = walletAvailable + creditsAmountSum + ordersAmountSum

  const amount = autoRenewAmount(totalAmount, cfg1.reserveAmount, cfg1.amount, RESERVE_MIN_LENDABLE)
  const reserveHold = amount === null
  const newAutoRenew: AutoRenewSetting = { amount: amount ?? cfg1.amount, currency, period: finalPeriod, rate: finalRate }
  ymlDump('newAutoRenew', { ...newAutoRenew, rateStr: rateStringify(newAutoRenew.rate) })
  ymlDump('reserve', { reserveAmount: cfg1.reserveAmount, totalAmount: floatFormatDecimal(totalAmount, 3), reserveHold })

  const result: CurrencyResult = { newAutoRenew, credits, creditsAmountSum, ordersAmountSum, totalAmount, reserveHold }

  if (reserveHold) {
    if (autoRenewActive) {
      await disableAutoRenew(currency)
      loggers.log(`Total (${floatFormatDecimal(totalAmount, 2)}) - reserve (${floatFormatDecimal(cfg1.reserveAmount, 2)}) < ${RESERVE_MIN_LENDABLE}, pausing auto-funding`)
    } else {
      loggers.log(`Total (${floatFormatDecimal(totalAmount, 2)}) within reserve (${floatFormatDecimal(cfg1.reserveAmount, 2)}), auto-funding stays paused`)
    }
    return result
  }

  // --- 3. 大額分批出借 ---
  // 整筆借出容易整筆鎖在當下的低利率，或好利率的大單被提早還款；拆成多筆、利率呈階梯分布來分散風險。
  // auto-renew 只會把可用餘額整筆掛成一張單，所以先停用它，由程式手動掛出多筆，最後再啟用接手小額資金。
  if (cfg1.splitThreshold > 0) {
    const reofferOffers = selectReofferOffers(orders, ladderTopRate, cfg1.splitThreshold)
    // = 總額 - 保留 - 已借出 - 不重掛的掛單
    const lendableEstimate = walletAvailable + _.sumBy(reofferOffers, 'amount') - cfg1.reserveAmount
    ymlDump('split', {
      splitThreshold: cfg1.splitThreshold,
      chunkSize: cfg1.chunkSize,
      lendableEstimate: floatFormatDecimal(lendableEstimate, 2),
      reofferOffers: reofferOffers.length,
    })
    if (lendableEstimate >= cfg1.splitThreshold) {
      // 先停用 auto-renew，否則取消掛單後 Bitfinex 會立刻把資金整筆掛出
      if (autoRenewActive) {
        await disableAutoRenew(currency)
        autoRenewActive = false
      }
      await cancelOffers(reofferOffers, 're-split')
      orders = await nonceRetry(async () => await bitfinex.v2AuthReadFundingOffers({ currency }))
      walletAvailable = await readFundingAvailable(currency)

      const chunks = buildLadderChunks(floatFloor8(walletAvailable - cfg1.reserveAmount), ladderTiers, cfg1.chunkSize)
        .map(c => ({ ...c, period: periodFor(c.rate, cfg1) }))
      if (chunks.length > 0) {
        ymlDump('splitOffers', chunks.map(c => ({ ...c, rateStr: rateStringify(c.rate) })))
        for (const chunk of chunks) await submitOffer(currency, chunk)
        walletAvailable = 0
      }
    }
  }

  // --- 4. 更新 auto-renew ---
  // 停用 auto-renew 不會取消既有掛單：既有掛單維持原利率自然成交，重新啟用後新利率只套用到之後的資金。
  const settingsChanged = !autoRenewActive || !_.isMatch(prevAutoRenew ?? {}, newAutoRenew)
  if (settingsChanged) {
    if (autoRenewActive) await disableAutoRenew(currency)
    loggers.log(`Auto-renew → ${rateStringify(newAutoRenew.rate)} ${newAutoRenew.period}d (offers kept)`)
    await enableAutoRenew(newAutoRenew)
  } else if (walletAvailable >= 1) {
    // 設定未變但有閒置資金（如到期歸還）：重新啟用讓 Bitfinex 掛出閒置資金
    loggers.log(`Available balance ${floatFormatDecimal(walletAvailable, 2)}, re-triggering auto-funding`)
    await disableAutoRenew(currency)
    await enableAutoRenew(newAutoRenew)
  } else {
    loggers.log('Setting of auto-renew no change.')
  }

  // --- 5. 殭屍掛單 ---
  // auto-renew 只影響之後新掛的單，既有掛單永遠保留原利率；行情下跌後就卡在市場外，主動取消讓資金重掛。
  const staleOffers = orders.filter(o => isStaleOffer(o, ladderTopRate))
  if (staleOffers.length > 0) {
    ymlDump('staleOffers', staleOffers.map(o => ({ ..._.pick(o, ['id', 'period']), amount: floatFormatDecimal(o.amount, 2), rate: rateStringify(o.rate) })))
  }

  // --- 6. 久掛降價 ---
  const aged = stepDownOffers(_.difference(orders, staleOffers), _.map(ladderTiers, 'rate'), Date.now(), cfg1.maxOfferAgeMinutes * 60_000)
  if (aged.length > 0) {
    ymlDump('agedOffers', aged.map(({ offer, rate }) => ({ id: offer.id, amount: floatFormatDecimal(offer.amount, 2), from: rateStringify(offer.rate), to: rateStringify(rate) })))
  }

  if (staleOffers.length > 0 || aged.length > 0) {
    // auto-renew 啟用中，取消後資金會立刻被整筆掛出，必須先停用，處理完再啟用
    await disableAutoRenew(currency)
    await cancelOffers(staleOffers, `stale (target ${rateStringify(finalRate)})`)
    const cancelled = await cancelOffers(aged.map(a => a.offer), 'aged')
    for (const { offer, rate } of aged) {
      if (!cancelled.includes(offer)) continue
      await submitOffer(currency, { amount: offer.amount, rate, period: periodFor(rate, cfg1) })
    }
    await enableAutoRenew(newAutoRenew)
  }

  return result
}

// ===== Telegram 通知 =====

async function notify (currency: string, cfg1: ConfigCurrency, res: CurrencyResult, db: Db): Promise<void> {
  const { newAutoRenew, credits, creditsAmountSum, ordersAmountSum, totalAmount } = res
  const creditIds = _.sortBy(_.map(credits, 'id'))
  // 綜合 APR（基於帳戶總金額）、借出 APR（僅借出部分，不受入金稀釋）
  const weightedRateSum = _.sumBy(credits, c => c.rate * c.amount)
  const portfolioApr = totalAmount > 0 ? weightedRateSum * 365 / totalAmount : 0
  const borrowedApr = creditsAmountSum > 0 ? weightedRateSum * 365 / creditsAmountSum : 0
  const creditsView = credits.map(c => ({
    ...c,
    mtsOpening: dayjs(c.mtsOpening).utcOffset(8).format('M/D HH:mm'),
    rate: floatFormatPercent(c.rate, 6),
    apr: floatFormatPercent(c.rate * 365),
  }))
  const reserveLine = cfg1.reserveAmount > 0
    ? `\n保留金額: ${floatFormatDecimal(cfg1.reserveAmount, 3)} (${res.reserveHold ? '自動借出已暫停' : '借出中'})`
    : ''

  const msgText = [
    telegram.tgMdEscape(`# ${filename}: ${currency} 狀態

投資額: ${floatFormatDecimal(totalAmount, 3)}
已借出: ${floatFormatDecimal(creditsAmountSum, 3)} (${progressPercent(creditsAmountSum, totalAmount)})
掛單中: ${floatFormatDecimal(ordersAmountSum, 3)} (${progressPercent(ordersAmountSum, totalAmount)})${reserveLine}
自動掛單設定:
    利率: ${floatFormatPercent(newAutoRenew.rate, 6)}
    APR: ${floatFormatPercent(newAutoRenew.rate * 365)}
    天數: ${newAutoRenew.period}
收益率:
    借出APR: ${floatFormatPercent(borrowedApr)}
    綜合APR: ${floatFormatPercent(portfolioApr)}`),
    `更新: ${telegram.tgMdEscape(dayjs().utcOffset(8).format('M/D HH:mm'))}\n`,
    '**>```',
    ymlStringify({ credits: creditsView }),
    '```||',
  ].join('\n')

  const prev = db.notified?.[currency]
  const sendAndSave = async (): Promise<void> => {
    const sent = await telegram.sendMessage({ parse_mode: 'MarkdownV2', text: msgText })
    _.set(db, `notified.${currency}`, { msgId: sent.message_id, balance: totalAmount, creditIds })
  }
  // 總額與借出明細都沒變：編輯舊訊息，避免洗版；有變化：刪舊發新，讓手機跳通知
  if (prev != null && floatIsEqual(prev.balance, totalAmount) && _.isEqual(prev.creditIds, creditIds)) {
    await telegram.editMessageText({ message_id: prev.msgId, parse_mode: 'MarkdownV2', text: msgText })
      .catch(sendAndSave)
  } else {
    if (prev != null) await telegram.deleteMessage({ message_id: prev.msgId }).catch(() => {})
    await sendAndSave()
  }
}

// ===== main =====

// 資安檢查：放貸機器人只需要讀取與放貸權限。API key 若有「提領」權限，一旦外洩就能把資金提走，
// 所以每次執行都檢查並警告。
async function checkKeyPermissions (): Promise<void> {
  const perms: Record<string, { read?: boolean, write?: boolean }> | null = await nonceRetry(async () => await keyPermissions()).catch(() => null)
  ymlDump('keyPermissions', perms)
  if (perms?.withdraw?.write === true) {
    const msg = '⚠️ Bitfinex API key 開啟了「提領（Withdraw）」權限，放貸機器人不需要此權限，請到 Bitfinex API 設定關閉'
    loggers.error(msg)
    if (notifyEnabled) await telegram.sendMessage({ text: msg }).catch(err => loggers.error([err]))
  }
}

function loadConfig (): Record<string, ConfigCurrency> {
  const cfg = ZodConfig.parse(parseYaml(getenv('INPUT_AUTO_RENEW_3', '')))
  const reserveAmountFile = readReserveAmountFile()
  ymlDump('reserveAmountFile', reserveAmountFile)
  for (const [currency, cfg1] of _.entries(cfg)) {
    if (currency in reserveAmountFile) cfg1.reserveAmount = reserveAmountFile[currency]
  }
  return cfg
}

export async function main (): Promise<void> {
  if ((await Bitfinex.v2PlatformStatus()).status === PlatformStatus.MAINTENANCE) {
    loggers.error('Bitfinex API is in maintenance mode')
    return
  }
  ymlDump('runtime', { script: import.meta.url, githubSha: process.env.GITHUB_SHA ?? null, node: process.version })

  await checkKeyPermissions()
  const cfg = loadConfig()

  const settings: Record<string, unknown> = await nonceRetry(async () => await bitfinex.v2AuthReadSettings([DB_KEY])).catch(() => ({}))
  const db = ZodDb.parse(settings[DB_KEY.slice(4)])
  ymlDump('db', db)

  const wallets = _.mapKeys(await nonceRetry(async () => await bitfinex.v2AuthReadWallets()), ({ type, currency }) => `${type}:${currency}`)
  ymlDump('wallets', wallets)

  for (const [currency, cfg1] of _.entries(cfg)) {
    try {
      ymlDump(`cfg.${currency}`, { ...cfg1, rateMinStr: rateStringify(cfg1.rateMin), rateMaxStr: rateStringify(cfg1.rateMax) })
      const wallet: any = wallets[`funding:${currency}`]
      let res: CurrencyResult | null = null
      try {
        res = await processCurrency(currency, cfg1, wallet?.availableBalance ?? 0)
      } catch (err) {
        if (!(err instanceof SkipError)) throw err
        loggers.log(err.message)
      }
      if (notifyEnabled && res != null && (wallet?.balance ?? 0) >= Number.EPSILON) await notify(currency, cfg1, res, db)
    } catch (err) {
      _.update(err, `data.main.${currency}`, old => old ?? { currency, cfg1 })
      loggers.error([err])
    } finally {
      loggers.log('- - -\n')
    }
  }

  ymlDump('newDb', db)
  await nonceRetry(async () => await bitfinex.v2AuthWriteSettingsSet({ [DB_KEY]: ZodDb.parse(db) as any })).catch(loggers.error)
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
