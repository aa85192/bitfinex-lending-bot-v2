'use client'

import { useEffect, useState, useCallback, useMemo } from 'react'
import CurrencyTabs from '@/components/CurrencyTabs'
import AllocationBar from '@/components/AllocationBar'
import Stat from '@/components/Stat'
import AutoRenewCard from '@/components/AutoRenewCard'
import ReserveAmountCard from '@/components/ReserveAmountCard'
import CreditsTable from '@/components/CreditsTable'
import OffersTable from '@/components/OffersTable'
import LendingCharts from '@/components/LendingCharts'
import GithubActionsPanel from '@/components/GithubActionsPanel'
import type { HistoryRecord } from '@/components/HistoryTable'
import { estimateEarnings, fmtAmount, fmtInterest, fmtPercent, fmtTwd, isPendingDay, monthKey } from '@/lib/format'

const STATUS_BASE = 'https://aa85192.github.io/bitfinex-lending-bot-v2/current-status'
const HISTORY_BASE = 'https://aa85192.github.io/bitfinex-lending-bot-v2/funding-statistics-1'

export interface StatusData {
  wallet: { balance: number; availableBalance?: number }
  credits: Array<{ id: number; amount: number; rate: number; period: number; mtsOpening: string; mtsLastPayout: string | null }>
  offers: Array<{ id: number; amount: number; rate: number; period: number; mtsCreate?: string | null }>
  autoRenew: { rate: number; period: number; amount: number } | null
  /** 美元兌台幣匯率，由匯出腳本抓取；來源不可用時為 null（舊資料則沒有此欄位） */
  twdRate?: { rate: number; source: string; fetchedAt: string } | null
  updatedAt: string
}

export default function StatusPage () {
  const [currency, setCurrency] = useState('USD')
  const [data, setData] = useState<StatusData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [history, setHistory] = useState<HistoryRecord[]>([])
  const [historyLoading, setHistoryLoading] = useState(true)

  const loadStatus = useCallback(async (cur: string) => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`${STATUS_BASE}/${cur}.json`, { cache: 'no-store' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      setData(await res.json())
    } catch (e: any) {
      setError(e.message ?? '取得資料失敗')
    } finally {
      setLoading(false)
    }
  }, [])

  const loadHistory = useCallback(async (cur: string) => {
    setHistoryLoading(true)
    setHistory([])
    try {
      const res = await fetch(`${HISTORY_BASE}/${cur}.json`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      setHistory(await res.json())
    } catch {
      // silently ignore
    } finally {
      setHistoryLoading(false)
    }
  }, [])

  useEffect(() => {
    loadStatus(currency)
    loadHistory(currency)
    const refreshInterval = setInterval(() => { loadStatus(currency) }, 60_000)
    return () => clearInterval(refreshInterval)
  }, [currency, loadStatus, loadHistory])

  const handleCurrencyChange = (c: string) => {
    setCurrency(c)
    setData(null)
  }

  const totalAmount = data?.wallet.balance ?? 0
  const creditsSum = data?.credits.reduce((s, c) => s + c.amount, 0) ?? 0
  const estimate = useMemo(() => estimateEarnings(data?.credits ?? []), [data])
  const offersSum = data?.offers.reduce((s, o) => s + o.amount, 0) ?? 0
  // 優先用 export 輸出的 Bitfinex 真實可用餘額（availableBalance），舊資料則回退為總額相減
  const availableBalance = data?.wallet.availableBalance
    ?? Math.max(0, totalAmount - creditsSum - offersSum)

  // 上月／本月利息收入：以 history 每日利息依月份加總
  const { lastMonth, thisMonth } = useMemo(() => {
    const now = new Date()
    const thisKey = monthKey(now.getFullYear(), now.getMonth())
    const lastKey = monthKey(now.getFullYear(), now.getMonth() - 1)
    const sumOf = (key: string) => history
      .filter(r => r.date.startsWith(key))
      .reduce((s, r) => s + r.interest, 0)
    return {
      lastMonth: { month: Number(lastKey.slice(5)), interest: sumOf(lastKey) },
      thisMonth: { month: Number(thisKey.slice(5)), interest: sumOf(thisKey) },
    }
  }, [history])

  const latest = useMemo(
    () => history.filter(r => !isPendingDay(r.date)).reduce<HistoryRecord | null>((m, r) => (m == null || r.date > m.date ? r : m), null),
    [history],
  )

  // 圖表只畫已結算的日子，當天（尚未結算）的部分數字會讓最新一根變成 0
  const chartRecords = useMemo(() => history.filter(r => !isPendingDay(r.date)), [history])

  // USD 與 UST 都是美元計價，共用同一組美元兌台幣匯率
  const twdRate = data?.twdRate ?? null
  const toTwd = (usd: number) => twdRate == null ? undefined : `≈ ${fmtTwd(usd * twdRate.rate)}`
  const twdTitle = twdRate == null
    ? undefined
    : `${twdRate.source === 'bot' ? '臺灣銀行即期買入' : '參考匯率'} 1 ${currency} = ${twdRate.rate} TWD`
      + `（${new Date(twdRate.fetchedAt).toLocaleString('zh-Hant')} 更新）`

  const updatedAt = data?.updatedAt
    ? new Date(data.updatedAt).toLocaleString('zh-Hant', {
        month: 'numeric', day: 'numeric',
        hour: '2-digit', minute: '2-digit',
      })
    : null

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-2xl font-medium text-ink">即時狀態</h1>
          <CurrencyTabs active={currency} onChange={handleCurrencyChange} />
        </div>
        <p className="text-sm text-muted mt-1">
          {updatedAt && !loading ? `更新於 ${updatedAt}` : '讀取中'}
          <button
            onClick={() => loadStatus(currency)}
            disabled={loading}
            className="ml-3 -my-3 py-3 px-1 text-accent disabled:opacity-40"
          >
            重新整理
          </button>
        </p>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-neg/30 bg-neg/10 px-4 py-3 text-sm text-neg">
          {error}
          {error.includes('404') && <span className="ml-1 opacity-80">（資料尚未產生，請等待 GitHub Actions 執行後再重試）</span>}
        </div>
      )}

      {/* 資金：總額與分配 + 收益摘要 */}
      <section className="panel grid lg:grid-cols-[3fr_2fr]">
        <div className="p-5 sm:p-6">
          <p className="text-sm text-muted">投資總額 · {currency}</p>
          {loading
            ? <div className="skeleton h-10 w-48 mt-2 mb-1" />
            : <p className="num text-4xl sm:text-5xl text-ink mt-1 leading-tight">{fmtAmount(totalAmount)}</p>}
          <p className="num text-sm text-muted h-5 mt-0.5" title={twdTitle}>{loading ? '' : toTwd(totalAmount)}</p>
          <div className="mt-6">
            {loading
              ? <div className="skeleton h-24 w-full" />
              : <AllocationBar total={totalAmount} lent={creditsSum} offered={offersSum} idle={availableBalance} />}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-x-6 gap-y-6 p-5 sm:p-6 border-t lg:border-t-0 lg:border-l border-ink/10 content-start">
          <Stat
            label="預估每日利息"
            value={loading ? null : fmtInterest(estimate.daily)}
            note={loading ? undefined : `已扣手續費 ${toTwd(estimate.daily) ?? ''}`.trim()}
            tone="accent"
            title={twdTitle}
          />
          <Stat
            label="目前借出年化"
            value={loading ? null : fmtPercent(estimate.apr)}
            note="依借出中部位加權"
          />
          <Stat
            label={`本月利息 · ${thisMonth.month} 月`}
            value={historyLoading ? null : fmtInterest(thisMonth.interest)}
            note={toTwd(thisMonth.interest)}
            title={twdTitle}
          />
          <Stat
            label={`上月利息 · ${lastMonth.month} 月`}
            value={historyLoading ? null : fmtInterest(lastMonth.interest)}
            note={toTwd(lastMonth.interest)}
            title={twdTitle}
          />
          <Stat label="7 日年化" value={historyLoading ? null : fmtPercent(latest?.apr7 ?? 0)} />
          <Stat label="30 日年化" value={historyLoading ? null : fmtPercent(latest?.apr30 ?? 0)} />
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-6 items-start">
        <div className="space-y-6 min-w-0">
          {loading ? (
            <div className="panel p-5 space-y-3">
              <div className="skeleton h-4 w-20" />
              {[1, 2, 3].map(i => <div key={i} className="skeleton h-9 w-full" />)}
            </div>
          ) : (
            <>
              <OffersTable offers={data?.offers ?? []} />
              <CreditsTable credits={data?.credits ?? []} />
            </>
          )}
        </div>
        <aside className="space-y-6">
          {loading ? (
            <div className="panel p-5 space-y-3">
              <div className="skeleton h-4 w-24" />
              {[1, 2, 3, 4].map(i => <div key={i} className="skeleton h-4 w-full" />)}
            </div>
          ) : (
            <>
              <AutoRenewCard autoRenew={data?.autoRenew ?? null} currency={currency} updatedAt={data?.updatedAt} />
              <ReserveAmountCard currency={currency} />
              <GithubActionsPanel />
            </>
          )}
        </aside>
      </div>

      <section>
        <h2 className="text-lg font-medium text-ink mb-4">收益圖表</h2>
        <LendingCharts
          records={chartRecords}
          loading={historyLoading}
          currency={currency}
          currentTotalAmount={totalAmount}
        />
      </section>
    </div>
  )
}
