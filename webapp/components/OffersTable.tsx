'use client'

import { useEffect, useMemo, useState } from 'react'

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
  if (!(diff >= 0)) return '—'
  const totalMinutes = Math.floor(diff / 60000)
  const days = Math.floor(totalMinutes / 1440)
  const hours = Math.floor((totalMinutes % 1440) / 60)
  const minutes = totalMinutes % 60
  if (days > 0) return `${days} 天 ${hours} 小時`
  return hours === 0 ? `${minutes} 分` : `${hours} 小時 ${minutes} 分`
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

  const th = 'px-6 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider'

  return (
    <div className="card p-0 overflow-hidden">
      <div className="px-4 sm:px-6 py-4 border-b border-gray-100 flex items-center justify-between gap-3">
        <h2 className="text-sm font-medium text-gray-700">
          掛單中
          <span className="ml-2 text-xs font-normal text-gray-400">
            共 {offers.length} 筆 · {tiers.length} 階 · {total.toFixed(2)}
          </span>
        </h2>
        {offers.length > 0 && (
          <button
            onClick={() => setExpanded(v => !v)}
            className="text-xs text-gray-400 hover:text-emerald-600 transition-colors py-1 -my-1 shrink-0"
          >
            {expanded ? '收合明細' : '展開明細'}
          </button>
        )}
      </div>
      {/* 手機：卡片式清單 */}
      <div className="sm:hidden divide-y divide-gray-50">
        {offers.length === 0 ? (
          <p className="px-4 py-8 text-center text-gray-400 text-sm">目前無掛單</p>
        ) : (
          tiers.map(t => <TierMobile key={t.key} tier={t} total={total} now={now} expanded={expanded} />)
        )}
      </div>

      {/* 平板以上：表格 */}
      <div className="hidden sm:block overflow-x-auto">
        <table className="w-full text-sm whitespace-nowrap">
          <thead>
            <tr className="bg-gray-50">
              <th className={`${th} text-left`}>年利率</th>
              <th className={`${th} text-right`}>日利率</th>
              <th className={`${th} text-right`}>天數</th>
              <th className={`${th} text-right`}>筆數</th>
              <th className={`${th} text-right`}>金額</th>
              <th className={`${th} text-right`}>佔掛單</th>
              <th className={`${th} text-right`}>已掛時間</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {offers.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-6 py-8 text-center text-gray-400 text-sm">
                  目前無掛單
                </td>
              </tr>
            ) : (
              tiers.map(t => (
                <TierRows key={t.key} tier={t} total={total} now={now} expanded={expanded} />
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function TierMobile ({ tier, total, now, expanded }: { tier: Tier, total: number, now: Date, expanded: boolean }) {
  const share = total > 0 ? (tier.amount / total) * 100 : 0
  return (
    <div className="px-4 py-3.5">
      <div className="flex items-baseline justify-between gap-3">
        <div className="flex items-baseline gap-2">
          <span className="text-base font-semibold tabular-nums text-sky-600">{(tier.rate * 365 * 100).toFixed(2)}%</span>
          <span className="text-xs text-gray-400 tabular-nums">{tier.period} 天 · {tier.count} 筆</span>
        </div>
        <span className="text-sm font-medium tabular-nums text-gray-900">{tier.amount.toFixed(2)}</span>
      </div>
      <div className="mt-2 flex items-center gap-2 text-xs text-gray-400">
        <div className="flex-1 h-1.5 rounded-full bg-gray-100 overflow-hidden">
          <div className="h-full bg-sky-400" style={{ width: `${share}%` }} />
        </div>
        <span className="tabular-nums w-11 text-right">{share.toFixed(1)}%</span>
        <span className="tabular-nums">已掛 {fmtAge(tier.oldest, now)}</span>
      </div>
      {expanded && (
        <ul className="mt-2 space-y-1 text-xs">
          {tier.offers.map(o => (
            <li key={o.id} className="flex justify-between text-gray-400 tabular-nums">
              <span>#{o.id}</span>
              <span className="text-gray-600">{o.amount.toFixed(2)}</span>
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
      <tr className="hover:bg-gray-50 transition-colors">
        <td className="px-6 py-4 tabular-nums text-sky-600 font-medium">
          {(tier.rate * 365 * 100).toFixed(2)}%
        </td>
        <td className="px-6 py-4 text-right tabular-nums text-gray-600">
          {(tier.rate * 100).toFixed(4)}%
        </td>
        <td className="px-6 py-4 text-right tabular-nums text-gray-600">{tier.period} 天</td>
        <td className="px-6 py-4 text-right tabular-nums text-gray-600">{tier.count}</td>
        <td className="px-6 py-4 text-right tabular-nums font-medium text-gray-900">{tier.amount.toFixed(2)}</td>
        <td className="px-6 py-4 text-right tabular-nums text-gray-500">
          <div className="flex items-center justify-end gap-2">
            <div className="w-16 h-1.5 rounded-full bg-gray-100 overflow-hidden">
              <div className="h-full bg-sky-400" style={{ width: `${share}%` }} />
            </div>
            <span className="w-12 text-right">{share.toFixed(1)}%</span>
          </div>
        </td>
        <td className="px-6 py-4 text-right tabular-nums text-gray-500">
          {fmtAge(tier.oldest, now)}
        </td>
      </tr>
      {expanded && tier.offers.map(o => (
        <tr key={o.id} className="bg-gray-50/50 text-xs">
          <td className="pl-10 pr-6 py-2 text-gray-400">#{o.id}</td>
          <td className="px-6 py-2" />
          <td className="px-6 py-2" />
          <td className="px-6 py-2" />
          <td className="px-6 py-2 text-right tabular-nums text-gray-600">{o.amount.toFixed(2)}</td>
          <td className="px-6 py-2" />
          <td className="px-6 py-2 text-right tabular-nums text-gray-400">{fmtAge(o.mtsCreate, now)}</td>
        </tr>
      ))}
    </>
  )
}
