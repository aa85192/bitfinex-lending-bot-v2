/*
INPUT_CURRENCYS=USD,UST yarn tsx ./bin/funding-stop.ts

停止放貸：
1. 關閉自動借出（auto-renew），到期歸還的資金不會再被自動掛出
2. 取消所有未成交的放貸掛單
已借出（成交中）的單不受影響，會照原本天期到期後歸還到錢包。
*/

// import first before other imports
import { getenv } from '../lib/dotenv.mjs'

import { Bitfinex } from '@taichunmin/bitfinex'
import _ from 'lodash'
import { scheduler } from 'node:timers/promises'
import { rest, withNonceRetry } from '../lib/bitfinex.mjs'
import { createLoggersByUrl } from '../lib/logger.mjs'

const loggers = createLoggersByUrl(import.meta.url)
const bitfinex = new Bitfinex({
  apiKey: getenv('BITFINEX_API_KEY'),
  apiSecret: getenv('BITFINEX_API_SECRET'),
})
const retry = async <T>(fn: () => Promise<T>): Promise<T> => await withNonceRetry(fn, { label: 'funding-stop' })

const currencys = _.filter(_.map(getenv('INPUT_CURRENCYS', 'USD,UST').split(','), c => c.trim().toUpperCase()))
let failed = false

for (const currency of currencys) {
  try {
    const prev = await retry(async () => await bitfinex.v2AuthReadFundingAutoStatus({ currency }))
    if (_.isNil(prev)) loggers.log(`[${currency}] auto-renew already off`)
    else {
      await retry(async () => await bitfinex.v2AuthWriteFundingAuto({ currency, status: 0 }))
      loggers.log(`[${currency}] auto-renew turned off (was rate=${prev.rate} period=${prev.period})`)
    }
    await scheduler.wait(1000)

    const offers = await retry(async () => await bitfinex.v2AuthReadFundingOffers({ currency }))
    for (const offer of offers) {
      await retry(async () => await rest.cancelFundingOffer({ id: offer.id }))
      loggers.log(`[${currency}] cancelled offer ${offer.id}: ${offer.amount} @ ${offer.rate} ${offer.period}d`)
      await scheduler.wait(1000)
    }

    // 驗證
    await scheduler.wait(2000)
    const after = await retry(async () => await bitfinex.v2AuthReadFundingAutoStatus({ currency }))
    const offersAfter = await retry(async () => await bitfinex.v2AuthReadFundingOffers({ currency }))
    const credits = await retry(async () => await bitfinex.v2AuthReadFundingCredits({ currency }))
    loggers.log({
      [currency]: {
        autoRenewOff: _.isNil(after),
        openOffers: offersAfter.length,
        activeCredits: credits.filter(c => c.side === 1).map(c => ({ id: c.id, amount: c.amount, rate: c.rate, period: c.period, mtsOpening: c.mtsOpening })),
      },
    })
    if (!_.isNil(after) || offersAfter.length > 0) {
      failed = true
      loggers.error(`[${currency}] stop NOT complete`)
    }
  } catch (err) {
    failed = true
    loggers.error([err])
  }
}

if (failed) process.exit(1)
