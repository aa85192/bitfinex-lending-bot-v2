import { fmtAmount, fmtPercent } from '@/lib/format'

interface AllocationBarProps {
  total: number
  lent: number
  offered: number
  idle: number
}

/** 資金分配條：已借出／掛單中／閒置畫在同一條，一眼看出錢有沒有在工作 */
export default function AllocationBar ({ total, lent, offered, idle }: AllocationBarProps) {
  const share = (v: number) => (total > 0 ? Math.max(0, (v / total) * 100) : 0)
  const parts = [
    { key: 'lent', label: '已借出', value: lent, bar: 'bg-accent', dot: 'bg-accent' },
    { key: 'offered', label: '掛單中', value: offered, bar: 'bg-accent/40', dot: 'bg-accent/40' },
    { key: 'idle', label: '閒置', value: idle, bar: 'bg-ink/10', dot: 'bg-ink/20' },
  ]
  return (
    <div>
      <div
        className="flex h-2 rounded-full overflow-hidden bg-raised gap-px"
        role="img"
        aria-label={parts.map(p => `${p.label} ${fmtPercent(share(p.value), 1)}`).join('，')}
      >
        {parts.map(p => share(p.value) > 0 && (
          <div key={p.key} className={p.bar} style={{ width: `${share(p.value)}%` }} />
        ))}
      </div>
      <dl className="mt-4 grid grid-cols-3 gap-3">
        {parts.map(p => (
          <div key={p.key} className="min-w-0">
            <dt className="flex items-center gap-1.5 text-xs text-muted">
              <span className={`inline-block w-2 h-2 rounded-sm ${p.dot}`} />
              {p.label}
            </dt>
            <dd className="num text-sm sm:text-base text-ink mt-0.5 truncate">{fmtAmount(p.value)}</dd>
            <dd className="num text-xs text-muted">{fmtPercent(share(p.value), 1)}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
