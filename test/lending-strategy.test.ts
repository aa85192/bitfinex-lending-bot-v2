import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  autoRenewAmount,
  buildLadderChunks,
  conservativePercentile,
  isStaleOffer,
  periodFor,
  selectReofferOffers,
  stepDownOffers,
  timeWeight,
  weightedClosePercentile,
} from '../lib/lending-strategy.ts'

const NOW = Date.UTC(2026, 11, 3)
const HOUR = 3_600_000
const candle = (close: number, volume: number, hoursAgo = 0): { mts: Date, close: number, volume: number } =>
  ({ mts: new Date(NOW - hoursAgo * HOUR), close, volume })

describe('timeWeight', () => {
  it('最新 1.0，24h 前 0.85，超出範圍夾住', () => {
    assert.equal(timeWeight(NOW, NOW), 1)
    assert.equal(timeWeight(NOW - 24 * HOUR, NOW), 0.85)
    assert.equal(timeWeight(NOW - 100 * HOUR, NOW), 0.85)
    assert.equal(timeWeight(NOW + HOUR, NOW), 1)
  })
})

describe('weightedClosePercentile', () => {
  it('沒有有效成交回傳 null', () => {
    assert.equal(weightedClosePercentile([], NOW, 0.5), null)
    assert.equal(weightedClosePercentile([candle(0.0003, 0)], NOW, 0.5), null)
  })

  it('依成交量加權取百分位', () => {
    const cs = [candle(0.0001, 100), candle(0.0002, 100), candle(0.0003, 100), candle(0.0004, 100)]
    assert.equal(weightedClosePercentile(cs, NOW, 0.5), 0.0002)
    assert.equal(weightedClosePercentile(cs, NOW, 0.75), 0.0003)
    assert.equal(weightedClosePercentile(cs, NOW, 1), 0.0004)
  })

  it('單根巨量 K 線被限制在中位數 10 倍，無法主導分布', () => {
    const cs = [
      ...Array.from({ length: 9 }, (_, i) => candle(0.0003 + i * 0.000001, 100)),
      candle(0.0005, 1_000_000), // 沒有上限時佔 99.9% 權重
    ]
    // 上限後巨量單權重 1000，其他合計 900 → p40 仍落在一般成交區
    assert.ok(weightedClosePercentile(cs, NOW, 0.4)! < 0.0004)
  })

  it('較舊的成交權重較低', () => {
    const cs = [candle(0.0001, 100, 23.9), candle(0.0002, 100, 0)]
    // 舊的權重 0.85、新的 1.0 → 第 46% 百分位落在新成交
    assert.equal(weightedClosePercentile(cs, NOW, 0.47), 0.0002)
  })
})

describe('periodFor', () => {
  const cfg = { longMinRate: 0.000219, shortPeriod: 30 }
  it('利率夠高借 120 天，否則短天期', () => {
    assert.equal(periodFor(0.000219, cfg), 120)
    assert.equal(periodFor(0.0002, cfg), 30)
  })
})

describe('buildLadderChunks', () => {
  const tiers = [{ rate: 0.0004, weight: 0.3 }, { rate: 0.00039, weight: 0.3 }, { rate: 0.000315, weight: 0.4 }]

  it('依比例分配、每筆不超過 chunkSize、總額不超過可借出', () => {
    const chunks = buildLadderChunks(40162.04, tiers, 2000)
    assert.deepEqual(chunks.map(c => c.rate), [...Array(9).fill(0.000315), ...Array(7).fill(0.00039), ...Array(7).fill(0.0004)])
    assert.ok(chunks.every(c => c.amount <= 2000 && c.amount >= 150))
    const total = chunks.reduce((s, c) => s + c.amount, 0)
    assert.ok(total <= 40162.04 && total > 40162.04 - 0.001)
  })

  it('不足最低金額的階併入最低利率階', () => {
    assert.deepEqual(buildLadderChunks(400, tiers, 2000), [{ amount: 400, rate: 0.000315 }])
  })

  it('低於最低金額或沒有階梯時不掛單', () => {
    assert.deepEqual(buildLadderChunks(100, tiers, 2000), [])
    assert.deepEqual(buildLadderChunks(5000, [], 2000), [])
  })
})

describe('掛單篩選', () => {
  const offers = [
    { id: 1, amount: 2000, rate: 0.0004 },
    { id: 2, amount: 2000, rate: 0.00043 }, // > 0.0004 × 1.05
    { id: 3, amount: 30000, rate: 0.0003 }, // 大額
  ]
  it('殭屍單：利率高於階梯最高 5% 以上', () => {
    assert.deepEqual(offers.filter(o => isStaleOffer(o, 0.0004)).map(o => o.id), [2])
  })
  it('重新拆分：殭屍單＋大額單', () => {
    assert.deepEqual(selectReofferOffers(offers, 0.0004, 10000).map(o => o.id), [2, 3])
  })
})

describe('autoRenewAmount', () => {
  it('沒有保留金額時沿用設定', () => {
    assert.equal(autoRenewAmount(10000, 0, 0, 50), 0)
    assert.equal(autoRenewAmount(10000, 0, 3000, 50), 3000)
  })
  it('扣除保留金額後的上限', () => {
    assert.equal(autoRenewAmount(10000, 4000, 0, 50), 6000)
    assert.equal(autoRenewAmount(10000, 4000, 3000, 50), 3000)
  })
  it('剩餘低於最低可借出時暫停', () => {
    assert.equal(autoRenewAmount(10000, 9980, 0, 50), null)
  })
})

describe('stepDownOffers', () => {
  const tiers = [0.0002, 0.0004, 0.0005]
  const offer = (rate: number, minutesAgo: number, amount = 1000) =>
    ({ id: 1, amount, rate, mtsCreate: new Date(NOW - minutesAgo * 60_000) })
  const run = (o: ReturnType<typeof offer>) => stepDownOffers([o], tiers, NOW, 90 * 60_000).map(x => x.rate)

  it('超過時間只降一階', () => {
    assert.deepEqual(run(offer(0.0005, 90)), [0.0004])
    assert.deepEqual(run(offer(0.0004, 120)), [0.0002])
  })

  it('未到時間、已在最低階、低於最低掛單金額都不動', () => {
    assert.deepEqual(run(offer(0.0005, 89)), [])
    assert.deepEqual(run(offer(0.0002, 500)), [])
    assert.deepEqual(run(offer(0.0005, 500, 100)), [])
  })

  it('尾數差異視為同一階', () => {
    assert.deepEqual(run(offer(0.000400001, 90)), [0.0002])
  })

  it('maxAgeMs 為 0 代表停用', () => {
    assert.deepEqual(stepDownOffers([offer(0.0005, 500)], tiers, NOW, 0), [])
  })
})

describe('conservativePercentile', () => {
  const low = [candle(0.0002, 100)]
  const high = [candle(0.0005, 100)]
  it('取兩個視窗較低者，缺一邊時用另一邊', () => {
    assert.equal(conservativePercentile(high, low, NOW, 0.5), 0.0002)
    assert.equal(conservativePercentile(low, high, NOW, 0.5), 0.0002)
    assert.equal(conservativePercentile(high, null, NOW, 0.5), 0.0005)
    assert.equal(conservativePercentile([], high, NOW, 0.5), 0.0005)
    assert.equal(conservativePercentile([], null, NOW, 0.5), null)
  })
})
