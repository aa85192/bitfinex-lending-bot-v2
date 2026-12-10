'use client'

import { useEffect, useState } from 'react'
import { fmtAmount, fmtApr, fmtDuration, fmtPercent } from '@/lib/format'

interface CreditInfo {
  id: number
  amount: number
  rate: number
  period: number
  mtsOpening: string
  mtsLastPayout: string | null
}

const COLLAPSED_ROWS = 8
const DAY_MS = 24 * 60 * 60 * 1000

function fmtDate (iso: string) {
  return iso.slice(0, 10)
}

function getDeadline (mtsOpening: string, period: number): Date {
  return new Date(new Date(mtsOpening).getTime() + period * DAY_MS)
}

function fmtDeadline (deadline: Date): string {
  return deadline.toLocaleString('zh-Hant', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

const RETURNING = '歸還中'

function fmtRemaining (deadline: Date, now: Date): string {
  const diff = deadline.getTime() - now.getTime()
  return diff <= 0 ? RETURNING : fmtDuration(diff)
}

export default function CreditsTable ({ credits }: { credits: CreditInfo[] }) {
  const [now, setNow] = useState(() => new Date())
  const [showAll, setShowAll] = useState(false)

  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(interval)
  }, [])

  // 依歸還期限由近到遠：最快回來的資金排最上面
  const rows = [...credits]
    .map(c => ({ c, deadline: getDeadline(c.mtsOpening, c.period) }))
    .sort((a, b) => a.deadline.getTime() - b.deadline.getTime())
  const total = credits.reduce((s, c) => s + c.amount, 0)
  const visible = showAll ? rows : rows.slice(0, COLLAPSED_ROWS)

  return (
    <section className="panel overflow-hidden">
      <div className="px-4 sm:px-5 py-4">
        <h2 className="panel-title">
          出借明細
          <span className="num ml-2 text-xs font-normal text-muted">
            {credits.length} 筆 · {fmtAmount(total)}
          </span>
        </h2>
      </div>

      {credits.length === 0 ? (
        <p className="px-5 pb-8 pt-2 text-sm text-muted">目前沒有出借中的訂單</p>
      ) : (
        <>
          {/* 手機：卡片式清單 */}
          <div className="sm:hidden divide-y divide-ink/10 border-t border-ink/10">
            {visible.map(({ c, deadline }) => {
              const remaining = fmtRemaining(deadline, now)
              return (
                <div key={c.id} className="px-4 py-3.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="num text-base text-ink">{fmtAmount(c.amount)}</span>
                    <span className="num text-base text-accent">{fmtApr(c.rate)}</span>
                  </div>
                  <div className="num mt-0.5 flex justify-between gap-3 text-xs text-muted">
                    <span>{fmtDate(c.mtsOpening)} 起 · {c.period} 天</span>
                    <span>日 {fmtPercent(c.rate * 100, 4)}</span>
                  </div>
                  <div className="num mt-0.5 flex justify-between gap-3 text-xs">
                    <span className="text-muted">到期 {fmtDeadline(deadline)}</span>
                    <span className={remaining === RETURNING ? 'text-warn' : 'text-ink2'}>{remaining}</span>
                  </div>
                </div>
              )
            })}
          </div>

          {/* 平板以上：表格 */}
          <div className="hidden sm:block overflow-x-auto border-t border-ink/10">
            <table className="w-full text-sm">
              <thead>
                <tr>
                  <th className="th text-right">金額</th>
                  <th className="th text-right">年利率</th>
                  <th className="th text-right hidden 2xl:table-cell">日利率</th>
                  <th className="th text-right">天數</th>
                  <th className="th text-right">開始日期</th>
                  <th className="th text-right">歸還期限</th>
                  <th className="th text-right">剩餘時間</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink/10">
                {visible.map(({ c, deadline }) => {
                  const remaining = fmtRemaining(deadline, now)
                  return (
                    <tr key={c.id} className="hover:bg-raised/60 transition-colors duration-150 ease-out">
                      <td className="td num text-right text-ink">{fmtAmount(c.amount)}</td>
                      <td className="td num text-right text-accent">{fmtApr(c.rate)}</td>
                      <td className="td num text-right text-muted hidden 2xl:table-cell">{fmtPercent(c.rate * 100, 4)}</td>
                      <td className="td num text-right text-ink2">{c.period} 天</td>
                      <td className="td num text-right text-muted">{fmtDate(c.mtsOpening)}</td>
                      <td className="td num text-right text-ink2">{fmtDeadline(deadline)}</td>
                      <td className={`td num text-right ${remaining === RETURNING ? 'text-warn' : 'text-ink2'}`}>{remaining}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {rows.length > COLLAPSED_ROWS && (
            <button
              onClick={() => setShowAll(v => !v)}
              aria-expanded={showAll}
              className="w-full border-t border-ink/10 py-3.5 text-sm text-muted hover:text-ink transition-colors duration-150 ease-out"
            >
              {showAll ? '收合' : `顯示全部 ${rows.length} 筆`}
            </button>
          )}
        </>
      )}
    </section>
  )
}
