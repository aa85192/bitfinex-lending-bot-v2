/*
bitfinex-api-node（RESTv2）的薄包裝。大部分 API 改用型別完整的 @taichunmin/bitfinex；
這裡只保留它沒有或不好用的部分：掛單送出／取消（rest）、API key 權限、funding ticker、nonce 重試。
*/
import _ from 'lodash'
import { getenv } from './dotenv.mjs'
import { RESTv2 } from 'bitfinex-api-node'
import JSON5 from 'json5'

RESTv2.prototype._apiError = function (resp, rawBody) {
  try {
    const [, code, message] = JSON5.parse(rawBody)
    return _.merge(new Error(`(${code}) ${message}`), { code, ..._.pick(resp, ['status', 'statusText']) })
  } catch (err) {
    return _.merge(new Error(rawBody), _.pick(resp, ['status', 'statusText']))
  }
}

export const rest = new RESTv2(_.omitBy({
  apiKey: getenv('BITFINEX_API_KEY'),
  apiSecret: getenv('BITFINEX_API_SECRET'),
  transform: true,
  affCode: getenv('BITFINEX_AFF_CODE'),
}, _.isNil))

// Bitfinex 要求同一把 API key 的 nonce 嚴格遞增，兩個 process 同時呼叫 auth API，
// 後到的那個會被拒（error 10114 "nonce: small"）。本 repo 的 auto-renew 與 gh-pages
// 共用同一把 key，排程被 GitHub 節流後兩者常在數十秒內同時啟動，所以 auth 呼叫都要能重試。
// 只針對 nonce 錯誤重試是安全的：nonce 被拒代表請求根本沒被執行，寫入不會重複套用。
export async function withNonceRetry (fn, { maxRetries = 3, label = 'bitfinex' } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn()
    } catch (err) {
      const msg = String(err?.message ?? '')
      const isNonce = msg.includes('10114') || msg.toLowerCase().includes('nonce')
      if (!isNonce || attempt >= maxRetries - 1) throw err
      const delay = (attempt + 1) * 4000 + Math.random() * 2000
      console.warn(`[${label}] nonce conflict, retrying in ${Math.round(delay / 1000)}s (attempt ${attempt + 2}/${maxRetries})`)
      await new Promise(resolve => setTimeout(resolve, delay))
    }
  }
}

export async function keyPermissions () {
  const perms = await rest.keyPermissions()
  return _.chain(perms)
    .map(perm => [perm.key, _.pick(perm, ['read', 'write'])])
    .fromPairs()
    .value()
}

export async function getFundingTicker ({ currency }) {
  // resp1 = await bitfinex.getFundingTicker({ currency: 'USD' })
  // https://docs.bitfinex.com/reference/rest-public-ticker
  // Funding ticker: [FRR, BID, BID_PERIOD, BID_SIZE, ASK, ASK_PERIOD, ASK_SIZE, DAILY_CHANGE, DAILY_CHANGE_PERC, LAST_PRICE, VOLUME, HIGH, LOW, -, -, FRR_AMOUNT_AVAILABLE]
  const transformer = data => {
    if (!_.isArray(data)) return data
    return {
      symbol: `f${currency}`,
      frr: data[0], // 即時 FRR（日利率，rate x 365 = APR），即 Bitfinex 網頁顯示的 FRR
      last: data[9], // 最近一筆成交利率
      high: data[11], // 24 小時最高成交利率，即 Bitfinex 網頁顯示的 24h 最高
      low: data[12], // 24 小時最低成交利率
      frrAmountAvailable: data[15],
    }
  }
  return await rest._makePublicRequest(`/ticker/f${currency}`, null, transformer)
}
