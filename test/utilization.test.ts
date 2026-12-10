import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { dailyLentAmount, effectiveIntervals } from '../lib/utilization.ts'

const D = (s: string): Date => new Date(`${s}Z`)
const base = { rate: 0.0003, period: 120, side: 1 }

describe('effectiveIntervals', () => {
  it('部分還款：剩餘那段從上一段結束才開始，不重複計算', () => {
    const credits = [
      { ...base, id: 1, amount: 10000, mtsOpening: D('2026-08-04T00:00:00'), mtsUpdate: D('2026-08-10T00:00:00') },
      { ...base, id: 2, amount: 4000, mtsOpening: D('2026-08-04T00:00:00'), mtsUpdate: D('2026-08-20T00:00:00') },
    ]
    assert.deepEqual(effectiveIntervals(credits), [
      { id: 1, amount: 10000, start: +D('2026-08-04T00:00:00'), end: +D('2026-08-10T00:00:00') },
      { id: 2, amount: 4000, start: +D('2026-08-10T00:00:00'), end: +D('2026-08-20T00:00:00') },
    ])
  })

  it('同時成交的等額拆單分別計算', () => {
    const credits = [1, 2, 3].map(id => ({ ...base, id, amount: 2000, mtsOpening: D('2026-08-04T00:00:00'), mtsUpdate: D('2026-08-05T00:00:00') }))
    assert.equal(effectiveIntervals(credits).length, 3)
  })

  it('同一個 id 只算一次、忽略借入方', () => {
    const c = { ...base, id: 1, amount: 1000, mtsOpening: D('2026-08-04T00:00:00'), mtsUpdate: D('2026-08-05T00:00:00') }
    assert.equal(effectiveIntervals([c, c, { ...c, id: 9, side: -1 }]).length, 1)
  })
})

describe('dailyLentAmount', () => {
  it('依當天借出時間比例分攤', () => {
    const credits = [{ ...base, id: 1, amount: 1000, mtsOpening: D('2026-08-04T12:00:00'), mtsUpdate: D('2026-08-05T06:00:00') }]
    const tz = new Date(0).getTimezoneOffset() === 0
    if (tz) assert.deepEqual(dailyLentAmount(credits), { '2026-08-04': 500, '2026-08-05': 250 })
  })
})
