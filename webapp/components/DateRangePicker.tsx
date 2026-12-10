'use client'

import { fmtInterest, fmtPercent } from '@/lib/format'
import Stat from './Stat'

interface DateRangePickerProps {
  startDate: string
  endDate: string
  periodApy: number | null
  periodInterest: number | null
  currency: string
  onStartChange: (v: string) => void
  onEndChange: (v: string) => void
}

export default function DateRangePicker ({
  startDate, endDate, periodApy, periodInterest, currency, onStartChange, onEndChange,
}: DateRangePickerProps) {
  return (
    <section className="panel p-5 sm:p-6">
      <h2 className="panel-title">自訂區間</h2>
      <div className="mt-4 flex flex-col lg:flex-row lg:items-end gap-5 lg:gap-8">
        <div className="flex flex-col sm:flex-row sm:items-end gap-3 flex-1 min-w-0">
          <label className="flex-1 min-w-0">
            <span className="block text-xs text-muted mb-1.5">開始日期</span>
            <input
              type="date"
              value={startDate}
              max={endDate}
              onChange={e => onStartChange(e.target.value)}
              className="field num"
            />
          </label>
          <label className="flex-1 min-w-0">
            <span className="block text-xs text-muted mb-1.5">結束日期</span>
            <input
              type="date"
              value={endDate}
              min={startDate}
              max={new Date().toISOString().slice(0, 10)}
              onChange={e => onEndChange(e.target.value)}
              className="field num"
            />
          </label>
        </div>

        <div className="grid grid-cols-2 gap-6 lg:w-96 lg:pl-8 lg:border-l border-ink/10">
          <Stat label="區間年化" value={periodApy === null ? null : fmtPercent(periodApy)} tone="accent" />
          <Stat label={`區間利息 · ${currency}`} value={periodInterest === null ? null : fmtInterest(periodInterest)} />
        </div>
      </div>
    </section>
  )
}
