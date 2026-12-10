'use client'

import { useEffect, useMemo, useState } from 'react'
import { fmtAmount, fmtApr, fmtDuration, fmtPercent } from '@/lib/format'

interface OfferInfo {
  id: number
  amount: number
  rate: number
  period: number
  /** 掛單建立時間；舊資料沒有此欄位 */
  mtsCreate?: string | null
}

interface OffersTableProps {
  offers: OfferInfo[]
}

function fmtAge (iso: string | null | undefined, now: Date): string {
  if (!iso) return '—'
  const diff = now.getTime() - new Date(iso).getTime()
  return diff >= 0 ? fmtDuration(diff) : '—'
}

/** 依「利率 + 天數」分組：機器人分批出借時同一階的掛單利率相同，合併後就是一階 */
interface Tier {
  key: string
  rate: number
  period: number
  count: number
  amount: number
  oldest: string | null
  offers: OfferInfo[]
}

export default function OffersTable ({ offers }: OffersTableProps) {
  const [now, setNow] = useState(() => new Date())
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(interval)
  }, [])

  const total = useMemo(() => offers.reduce((s, o) => s + o.amount, 0), [offers])

  const tiers = useMemo<Tier[]>(() => {
    const map = new Map<string, Tier>()
    for (const o of offers) {
      const key = `${o.rate}|${o.period}`
      const t = map.get(key) ?? { key, rate: o.rate, period: o.period, count: 0, amount: 0, oldest: null, offers: [] }
      t.count++
      t.amount += o.amount
      t.offers.push(o)
      if (o.mtsCreate && (t.oldest == null || o.mtsCreate < t.oldest)) t.oldest = o.mtsCreate
      map.set(key, t)
    }
    // 利率由高到低，與分批出借的「高 / 中 / 低」階順序一致
    return [...map.values()].sort((a, b) => b.rate - a.rate || b.period - a.period)
  }, [offers])

  return (
    <section className="panel overflow-hidden">
      <div className="px-4 sm:px-5 py-4 flex items-baseline justify-between gap-3">
        <h2 className="panel-title">
          掛單中
          <span className="num ml-2 text-xs font-normal text-muted">
            {offers.length} 筆 · {tiers.length} 階 · {fmtAmount(total)}
          </span>
        </h2>
        {offers.length > 0 && (
          <button
            onClick={() => setExpanded(v => !v)}
            aria-expanded={expanded}
            className="text-xs text-muted hover:text-ink transition-colors duration-150 ease-out py-3 -my-3 pl-3 shrink-0"
          >
            {expanded ? '收合明細' : '展開明細'}
          </button>
        )}
      </div>

      {offers.length === 0 ? (
        <p className="px-5 pb-8 pt-2 text-sm text-muted">目前沒有掛單</p>
      ) : (
        <>
          {/* 手機：卡片式清單 */}
          <div className="sm:hidden divide-y divide-ink/10 border-t border-ink/10">
            {tiers.map(t => <TierMobile key={t.key} tier={t} total={total} now={now} expanded={expanded} />)}
          </div>

          {/* 平板以上：表格 */}
          <div className="hidden sm:block overflow-x-auto border-t border-ink/10">
            <table className="w-full text-sm">
              <thead>
                <tr>
                  <th className="th text-left">年利率</th>
                  <th className="th text-right">日利率</th>
                  <th className="th text-right">天數</th>
                  <th className="th text-right">筆數</th>
                  <th className="th text-right">金額</th>
                  <th className="th text-right">佔掛單</th>
                  <th className="th text-right">已掛時間</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink/10">
                {tiers.map(t => <TierRows key={t.key} tier={t} total={total} now={now} expanded={expanded} />)}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}

function ShareBar ({ share, className = '' }: { share: number, className?: string }) {
  return (
    <div className={`h-1.5 rounded-full bg-ink/10 overflow-hidden ${className}`}>
      <div className="h-full bg-accent/60" style={{ width: `${share}%` }} />
    </div>
  )
}

function TierMobile ({ tier, total, now, expanded }: { tier: Tier, total: number, now: Date, expanded: boolean }) {
  const share = total > 0 ? (tier.amount / total) * 100 : 0
  return (
    <div className="px-4 py-3.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="num text-base text-accent">{fmtApr(tier.rate)}</span>
        <span className="num text-base text-ink">{fmtAmount(tier.amount)}</span>
      </div>
      <p className="num mt-0.5 text-xs text-muted">{tier.period} 天 · {tier.count} 筆 · 已掛 {fmtAge(tier.oldest, now)}</p>
      <div className="mt-2 flex items-center gap-2">
        <ShareBar share={share} className="flex-1" />
        <span className="num text-xs text-muted w-12 text-right">{fmtPercent(share, 1)}</span>
      </div>
      {expanded && (
        <ul className="mt-3 space-y-1 text-xs">
          {tier.offers.map(o => (
            <li key={o.id} className="num flex justify-between gap-2 text-muted">
              <span>#{o.id}</span>
              <span className="text-ink2">{fmtAmount(o.amount)}</span>
              <span>{fmtAge(o.mtsCreate, now)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function TierRows ({ tier, total, now, expanded }: { tier: Tier, total: number, now: Date, expanded: boolean }) {
  const share = total > 0 ? (tier.amount / total) * 100 : 0
  return (
    <>
      <tr className="hover:bg-raised/60 transition-colors duration-150 ease-out">
        <td className="td num text-accent">{fmtApr(tier.rate)}</td>
        <td className="td num text-right text-muted">{fmtPercent(tier.rate * 100, 4)}</td>
        <td className="td num text-right text-ink2">{tier.period} 天</td>
        <td className="td num text-right text-ink2">{tier.count}</td>
        <td className="td num text-right text-ink">{fmtAmount(tier.amount)}</td>
        <td className="td">
          <div className="flex items-center justify-end gap-2">
            <ShareBar share={share} className="w-16" />
            <span className="num w-12 text-right text-muted">{fmtPercent(share, 1)}</span>
          </div>
        </td>
        <td className="td num text-right text-muted">{fmtAge(tier.oldest, now)}</td>
      </tr>
      {expanded && tier.offers.map(o => (
        <tr key={o.id} className="bg-raised/40 text-xs">
          <td className="td num py-2 pl-8 text-muted">#{o.id}</td>
          <td className="td py-2" />
          <td className="td py-2" />
          <td className="td py-2" />
          <td className="td num py-2 text-right text-ink2">{fmtAmount(o.amount)}</td>
          <td className="td py-2" />
          <td className="td num py-2 text-right text-muted">{fmtAge(o.mtsCreate, now)}</td>
        </tr>
      ))}
    </>
  )
}
