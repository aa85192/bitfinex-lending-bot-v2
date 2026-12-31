'use client'

import { useState, useMemo, useEffect } from 'react'
import {
  ComposedChart, Bar, Cell, Line,
  XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer,
} from 'recharts'
import { fmtAmount, fmtInterest, fmtPercent } from '@/lib/format'
import type { HistoryRecord } from './HistoryTable'

type Grouping = 'day' | 'week' | 'month'
type Preset = '7d' | '30d' | '90d' | '1y' | 'custom'

interface ChartPoint {
  date: string
  label: string
  interest: number
  
  // 放貸年化 (APY)
  aprHistorical: number      // 借出當下的換算（以當天本金計算）
  aprDilutedTrue: number     // 綜合換算（以目前本金計算）

  // 資金利用率 (Util)：借出當下的利用率
  utilHistorical: number
}

function toISO (d: Date) { return d.toISOString().slice(0, 10) }
function daysAgo (n: number) {
  const d = new Date()
  d.setDate(d.getDate() - n)
  return toISO(d)
}
function startOfWeek (dateStr: string) {
  const d = new Date(dateStr)
  const day = d.getDay()
  d.setDate(d.getDate() - day + (day === 0 ? -6 : 1))
  return toISO(d)
}

function aggregateRecords (records: HistoryRecord[], grouping: Grouping, currentTotalAmount: number): ChartPoint[] {
  // 避免除以 0 的保護機制
  const safeTotal = currentTotalAmount > 0 ? currentTotalAmount : 1;

  if (grouping === 'day') {
    return records.map(r => {
      // === 1. 放貸年化邏輯 ===
      const aprHistorical = r.apr1 || 0; // (1) 借出當下的換算apy(以成交當天帳戶總共可用資金計算)
      const aprDiluted = (r.interest * 365 * 100) / safeTotal; // (2) 綜合換算apy(以目前帳戶總共可用資金計算)


      return {
        date: r.date,
        label: r.date.slice(5).replace('-', '/'),
        interest: r.interest,

        aprHistorical,
        aprDilutedTrue: aprDiluted,

        utilHistorical: r.utilization || 0,
      }
    })
  }

  // 週/月分組邏輯
  type G = {
    date: string
    label: string
    interest: number
    investment: number
    lentAmount: number
    n: number
  }
  const groups: Record<string, G> = {}

  for (const r of records) {
    let key: string, label: string
    if (grouping === 'week') {
      key = startOfWeek(r.date)
      const d = new Date(key)
      label = `${d.getMonth() + 1}/${d.getDate()}`
    } else {
      key = r.date.slice(0, 7)
      label = `${parseInt(r.date.slice(5, 7))}月`
    }
    const g = (groups[key] ??= { date: key, label, interest: 0, investment: 0, lentAmount: 0, n: 0 })
    
    const histInv = r.investment || 0
    const histLentAmount = (histInv * r.utilization) / 100

    g.interest += r.interest
    g.investment += histInv
    g.lentAmount += histLentAmount
    g.n++
  }

  return Object.values(groups)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(g => {
      // 週/月分組不要直接平均百分比，改用「先加總分子/分母再換算」
      // 以避免不同本金日子被同權重平均，造成年化/利用率失真。
      const avgAprHist = g.investment > 0 ? (g.interest * 365 * 100) / g.investment : 0
      const avgAprDil = g.n > 0 ? (g.interest * 365 * 100) / (safeTotal * g.n) : 0
      const avgUtilHist = g.investment > 0 ? (g.lentAmount * 100) / g.investment : 0

      return {
        date: g.date,
        label: g.label,
        interest: g.interest,

        aprHistorical: avgAprHist,
        aprDilutedTrue: avgAprDil,

        utilHistorical: avgUtilHist,
      }
    })
}

/** 手機寬度時 X 軸刻度要少一點，否則日期標籤會擠在一起 */
function useIsMobile (): boolean {
  const [isMobile, setIsMobile] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 639px)')
    const update = () => setIsMobile(mq.matches)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])
  return isMobile
}

function tickInterval (count: number, isMobile: boolean) {
  const maxTicks = isMobile ? 6 : 14
  return count <= maxTicks ? 0 : Math.ceil(count / maxTicks) - 1
}

// ─── 圖表共用 ────────────────────────────────────────────────────────────────

// 顏色取自 globals.css 的 CSS 變數，深淺色自動切換
const C = {
  accent: 'rgb(var(--accent))',
  bar: 'rgb(var(--ink) / 0.22)',
  grid: 'rgb(var(--ink) / 0.08)',
  tick: 'rgb(var(--muted))',
  line2: 'rgb(var(--ink) / 0.35)',
}

const AXIS = { fontSize: 11, fill: C.tick, fontVariantNumeric: 'tabular-nums' }

function TooltipBox ({ label, rows }: { label: string, rows: Array<{ name: string, value: string, color?: string }> }) {
  return (
    <div className="rounded-lg border border-ink/10 bg-surface px-3 py-2 text-xs shadow-[0_8px_24px_rgb(0_0_0/0.12)]">
      <p className="num text-muted mb-1.5">{label}</p>
      <div className="space-y-1">
        {rows.map(r => (
          <div key={r.name} className="flex items-center justify-between gap-6">
            <span className="flex items-center gap-1.5 text-ink2">
              {r.color && <span className="inline-block w-2 h-2 rounded-sm" style={{ background: r.color }} />}
              {r.name}
            </span>
            <span className="num text-ink">{r.value}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function InterestTooltip ({ active, payload, label, currency }: any) {
  if (!active || !payload?.length) return null
  return <TooltipBox label={label} rows={[{ name: `利息 ${currency}`, value: fmtInterest(payload[0].value as number) }]} />
}

function AprTooltip ({ active, payload, label }: any) {
  if (!active || !payload?.length) return null
  const d = payload[0].payload as ChartPoint
  return (
    <TooltipBox
      label={label}
      rows={[
        { name: '借出當下（當天本金）', value: fmtPercent(d.aprHistorical), color: C.accent },
        { name: '以目前總額換算', value: fmtPercent(d.aprDilutedTrue), color: C.line2 },
      ]}
    />
  )
}

function UtilTooltip ({ active, payload, label }: any) {
  if (!active || !payload?.length) return null
  const d = payload[0].payload as ChartPoint
  return <TooltipBox label={label} rows={[{ name: '資金利用率', value: fmtPercent(d.utilHistorical, 1) }]} />
}

// ─── controls ────────────────────────────────────────────────────────────────

const PRESETS: Array<{ label: string, value: Preset, days?: number }> = [
  { label: '7 天', value: '7d', days: 7 },
  { label: '30 天', value: '30d', days: 30 },
  { label: '90 天', value: '90d', days: 90 },
  { label: '1 年', value: '1y', days: 365 },
  { label: '自訂', value: 'custom' },
]

const GROUPINGS: Array<{ label: string, value: Grouping }> = [
  { label: '日', value: 'day' },
  { label: '週', value: 'week' },
  { label: '月', value: 'month' },
]

function Segmented<T extends string> ({ value, options, onChange, label }: {
  value: T
  options: Array<{ label: string, value: T }>
  onChange: (v: T) => void
  label: string
}) {
  return (
    <div role="tablist" aria-label={label} className="inline-flex h-11 sm:h-8 p-0.5 gap-0.5 rounded-lg bg-raised border border-ink/10">
      {options.map(o => (
        <button
          key={o.value}
          role="tab"
          aria-selected={value === o.value}
          onClick={() => onChange(o.value)}
          className={`relative after:absolute after:-inset-y-1 after:inset-x-0 sm:after:hidden px-3.5 sm:px-3 rounded-md text-sm transition-colors duration-150 ease-out ${
            value === o.value ? 'bg-surface text-ink shadow-[inset_0_1px_0_rgb(var(--ink)/0.08)]' : 'text-muted hover:text-ink'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** 圖表卡：標題下先放這張圖要回答的那個數字（結論），再放圖；說明文字用圖中線條的顏色直接標示 */
function ChartCard ({ title, figure, figureTone = 'text-ink', note, children }: {
  title: string
  figure?: string
  figureTone?: string
  note?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className="panel overflow-hidden">
      <div className="px-4 sm:px-5 pt-4 pb-3">
        <h3 className="text-xs text-muted">{title}</h3>
        {figure && <p className={`num text-3xl leading-tight mt-1 ${figureTone}`}>{figure}</p>}
        {note && <p className="num text-xs text-muted mt-1">{note}</p>}
      </div>
      <div className="pb-3 pr-3">{children}</div>
    </section>
  )
}

function ChartSkeleton ({ height }: { height: number }) {
  return (
    <div className="panel p-5">
      <div className="skeleton h-4 w-32 mb-4" />
      <div className="skeleton w-full" style={{ height }} />
    </div>
  )
}

interface LendingChartsProps {
  records: HistoryRecord[]
  loading: boolean
  currency: string
  currentTotalAmount: number
}

export default function LendingCharts ({ records, loading, currency, currentTotalAmount }: LendingChartsProps) {
  const [grouping, setGrouping] = useState<Grouping>('day')
  const [preset, setPreset] = useState<Preset>('30d')
  const [startDate, setStartDate] = useState(daysAgo(30))
  const [endDate, setEndDate] = useState(toISO(new Date()))

  const handlePreset = (p: Preset) => {
    setPreset(p)
    if (p !== 'custom') {
      const days = PRESETS.find(x => x.value === p)?.days ?? 30
      setStartDate(daysAgo(days))
      setEndDate(toISO(new Date()))
    }
  }

  const filtered = useMemo(() => {
    return records
      .filter(r => r.date >= startDate && r.date <= endDate)
      .sort((a, b) => a.date.localeCompare(b.date))
  }, [records, startDate, endDate])

  const data = useMemo(() => aggregateRecords(filtered, grouping, currentTotalAmount), [filtered, grouping, currentTotalAmount])
  const isMobile = useIsMobile()
  const interval = useMemo(() => tickInterval(data.length, isMobile), [data.length, isMobile])
  const total = useMemo(() => data.reduce((s, d) => s + d.interest, 0), [data])
  const unit = GROUPINGS.find(g => g.value === grouping)?.label ?? '日'
  const best = useMemo(() => data.reduce<ChartPoint | null>((m, d) => (m == null || d.interest > m.interest ? d : m), null), [data])
  const last = data.length > 0 ? data[data.length - 1] : null

  if (loading) {
    return <div className="space-y-6"><ChartSkeleton height={300} /><div className="grid md:grid-cols-2 gap-6"><ChartSkeleton height={200} /><ChartSkeleton height={200} /></div></div>
  }

  if (records.length === 0) {
    return <div className="panel py-10 text-center text-sm text-muted">歷史資料尚未載入</div>
  }

  const xAxis = <XAxis dataKey="label" tick={AXIS} interval={interval} axisLine={false} tickLine={false} />
  const grid = <CartesianGrid vertical={false} stroke={C.grid} />

  return (
    <div className="space-y-6">
      {/* ── controls ── */}
      <div className="flex flex-col sm:flex-row gap-3 sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="區間" value={preset} options={PRESETS} onChange={handlePreset} />
          {preset === 'custom' && (
            <div className="flex items-center gap-2">
              <input type="date" aria-label="開始日期" value={startDate} max={endDate} onChange={e => setStartDate(e.target.value)} className="field num w-auto" />
              <span className="text-muted">到</span>
              <input type="date" aria-label="結束日期" value={endDate} min={startDate} max={toISO(new Date())} onChange={e => setEndDate(e.target.value)} className="field num w-auto" />
            </div>
          )}
        </div>
        <Segmented label="彙整單位" value={grouping} options={GROUPINGS} onChange={setGrouping} />
      </div>

      {/* ── 主圖：放貸利息（整個畫面最大的圖，只有最新一根用 accent） ── */}
      <ChartCard
        title={`${currency} 放貸利息 · 區間合計`}
        figure={fmtInterest(total)}
        figureTone="text-accent"
        note={data.length > 0 && best
          ? `每${unit}平均 ${fmtInterest(total / data.length)} · 最高 ${fmtInterest(best.interest)}（${best.label}）· 亮色為最新一${unit}`
          : undefined}
      >
        <ResponsiveContainer width="100%" height={isMobile ? 240 : 320}>
          <ComposedChart data={data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
            {grid}
            {xAxis}
            <YAxis tick={AXIS} axisLine={false} tickLine={false} tickFormatter={v => (v === 0 ? '0' : fmtAmount(v, v < 1 ? 3 : 0))} width={isMobile ? 40 : 52} />
            <Tooltip content={<InterestTooltip currency={currency} />} cursor={{ fill: 'rgb(var(--ink) / 0.05)' }} />
            <Bar dataKey="interest" radius={[3, 3, 0, 0]} maxBarSize={28} isAnimationActive={false}>
              {data.map((d, i) => <Cell key={d.date} fill={i === data.length - 1 ? C.accent : C.bar} />)}
            </Bar>
          </ComposedChart>
        </ResponsiveContainer>
      </ChartCard>

      {/* ── 次要圖：年化、利用率，改用折線，尺寸較小 ── */}
      <div className="grid md:grid-cols-2 gap-6">
        <ChartCard
          title={`${currency} 放貸年化 · 最新`}
          figure={last ? fmtPercent(last.aprHistorical) : undefined}
          figureTone="text-accent"
          note={<><span className="text-accent">實線</span> 借出當下本金　<span>虛線</span> 以目前總額換算</>}
        >
          <ResponsiveContainer width="100%" height={200}>
            <ComposedChart data={data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
              {grid}
              {xAxis}
              <YAxis tick={AXIS} axisLine={false} tickLine={false} tickFormatter={v => `${v.toFixed(0)}%`} width={40} domain={[0, 'auto']} />
              <Tooltip content={<AprTooltip />} cursor={{ stroke: C.grid }} />
              <Line type="monotone" dataKey="aprDilutedTrue" stroke={C.line2} strokeWidth={1.5} strokeDasharray="4 3" dot={false} isAnimationActive={false} />
              <Line type="monotone" dataKey="aprHistorical" stroke={C.accent} strokeWidth={2} dot={false} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title={`${currency} 資金利用率 · 最新`}
          figure={last ? fmtPercent(last.utilHistorical, 1) : undefined}
          note="借出金額 ÷ 當天總本金；接近 100% 代表幾乎沒有閒置"
        >
          <ResponsiveContainer width="100%" height={200}>
            <ComposedChart data={data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
              {grid}
              {xAxis}
              <YAxis tick={AXIS} axisLine={false} tickLine={false} tickFormatter={v => `${v}%`} width={40} domain={[0, 'auto']} />
              <Tooltip content={<UtilTooltip />} cursor={{ stroke: C.grid }} />
              <Line type="stepAfter" dataKey="utilHistorical" stroke={C.accent} strokeWidth={2} dot={false} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </ChartCard>
      </div>
    </div>
  )
}
