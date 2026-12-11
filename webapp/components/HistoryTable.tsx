import { fmtAmount, fmtPercent, isPendingDay } from '@/lib/format'

export interface HistoryRecord {
  date: string
  interest: number
  balance: number
  investment: number
  utilization: number
  dpr: number
  apr1: number
  apr7: number
  apr30: number
  apr365: number
}

interface HistoryTableProps {
  records: HistoryRecord[]
  loading: boolean
}

export default function HistoryTable ({ records, loading }: HistoryTableProps) {
  const sorted = [...records].sort((a, b) => b.date.localeCompare(a.date))

  return (
    <section className="panel overflow-hidden">
      <div className="px-4 sm:px-5 py-4 flex items-baseline justify-between gap-3">
        <h2 className="panel-title">放貸紀錄</h2>
        <span className="num text-xs text-muted">{loading ? '' : sorted.length > 0 ? `${sorted.length} 筆` : '沒有資料'}</span>
      </div>

      {loading ? (
        <div className="px-5 pb-5"><div className="skeleton h-72 w-full" /></div>
      ) : sorted.length === 0 ? (
        <p className="px-5 pb-8 pt-2 text-sm text-muted">這個區間沒有資料</p>
      ) : (
        <>
        {/* 手機：卡片清單，不用橫向捲動 */}
        <ul className="sm:hidden divide-y divide-ink/10 border-t border-ink/10 max-h-[70vh] overflow-y-auto">
          {sorted.map(r => isPendingDay(r.date) ? (
            <li key={r.date} className="px-4 py-3.5">
              <span className="num text-base text-muted">{r.date}</span>
              <p className="mt-1 text-xs text-muted">今日尚未結算，利息入帳後才會計入</p>
            </li>
          ) : (
            <li key={r.date} className="px-4 py-3.5">
              <div className="flex items-baseline justify-between gap-3">
                <span className="num text-base text-ink">{r.date}</span>
                <span className="num text-base text-accent">{fmtPercent(r.apr1)}</span>
              </div>
              <div className="num mt-1 grid grid-cols-3 gap-2 text-xs text-muted">
                <span>利息 <span className="text-ink2">{fmtAmount(r.interest, 4)}</span></span>
                <span className="text-center">7 日 <span className="text-ink2">{fmtPercent(r.apr7)}</span></span>
                <span className={`text-right ${r.utilization > 100.5 ? 'text-warn' : ''}`}>
                  利用率 <span className={r.utilization > 100.5 ? '' : 'text-ink2'}>{fmtPercent(r.utilization, 0)}</span>
                </span>
              </div>
            </li>
          ))}
        </ul>

        <div className="hidden sm:block overflow-auto border-t border-ink/10 max-h-[480px]">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-surface">
              <tr>
                <th className="th border-b border-ink/10 text-left sticky left-0 z-20 bg-surface">日期</th>
                <th className="th border-b border-ink/10 text-right">利息</th>
                <th className="th border-b border-ink/10 text-right">餘額</th>
                <th className="th border-b border-ink/10 text-right">利用率</th>
                <th className="th border-b border-ink/10 text-right">1 日年化</th>
                <th className="th border-b border-ink/10 text-right">7 日年化</th>
                <th className="th border-b border-ink/10 text-right">30 日年化</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink/10">
              {sorted.map(r => isPendingDay(r.date) ? (
                <tr key={r.date} className="group">
                  <td className="td num sticky left-0 z-10 bg-surface text-muted">{r.date}</td>
                  <td colSpan={6} className="td text-muted">今日尚未結算，利息入帳後才會計入</td>
                </tr>
              ) : (
                <tr key={r.date} className="group">
                  <td className="td num sticky left-0 z-10 bg-surface text-ink group-hover:bg-raised transition-colors duration-150 ease-out">{r.date}</td>
                  <td className="td num text-right text-ink2 group-hover:bg-raised/60">{fmtAmount(r.interest, 4)}</td>
                  <td className="td num text-right text-ink2 group-hover:bg-raised/60">{fmtAmount(r.balance)}</td>
                  <td
                    className={`td num text-right group-hover:bg-raised/60 ${r.utilization > 100.5 ? 'text-warn' : 'text-ink2'}`}
                    title={r.utilization > 100.5 ? '超過 100%：這天的借出金額可能被重複計算' : undefined}
                  >
                    {fmtPercent(r.utilization, 1)}
                  </td>
                  <td className="td num text-right text-ink group-hover:bg-raised/60">{fmtPercent(r.apr1)}</td>
                  <td className="td num text-right text-ink2 group-hover:bg-raised/60">{fmtPercent(r.apr7)}</td>
                  <td className="td num text-right text-ink2 group-hover:bg-raised/60">{fmtPercent(r.apr30)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
    </section>
  )
}
