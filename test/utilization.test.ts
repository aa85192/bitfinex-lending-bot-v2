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

  it('換 id：id 差距大、開始時間金額相同的紀錄接續計算（實際資料 463177524 → 470162278）', () => {
    const credits = [
      { ...base, id: 463177524, amount: 40162.04, mtsOpening: D('2026-08-04T16:43:00'), mtsUpdate: D('2026-11-30T21:27:00') },
      { ...base, id: 470162278, amount: 40162.04, mtsOpening: D('2026-08-04T16:43:00'), mtsUpdate: D('2026-12-02T09:11:00') },
    ]
    const iv = effectiveIntervals(credits)
    assert.equal(iv.length, 2)
    const total = iv.reduce((s, i) => s + (i.end - i.start), 0)
    assert.equal(total, +D('2026-12-02T09:11:00') - +D('2026-08-04T16:43:00')) // 整段只算一次，沒有重疊
  })

  it('同時成交的連號等額拆單不會被當成重複', () => {
    const credits = [470235739, 470235740, 470235741].map((id, i) => ({
      ...base, id, amount: 1611.62, mtsOpening: D('2026-12-03T08:50:33'), mtsUpdate: D(`2026-12-0${5 + i}T00:00:00`),
    }))
    const iv = effectiveIntervals(credits)
    assert.equal(iv.length, 3)
    assert.ok(iv.every(i => i.start === +D('2026-12-03T08:50:33')))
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
