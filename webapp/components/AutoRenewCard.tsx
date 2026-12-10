import { fmtPercent } from '@/lib/format'

interface AutoRenewInfo {
  rate: number
  period: number
  amount: number
}

interface AutoRenewCardProps {
  autoRenew: AutoRenewInfo | null
  currency: string
  updatedAt?: string
}

export default function AutoRenewCard ({ autoRenew, currency, updatedAt }: AutoRenewCardProps) {
  return (
    <section className="panel p-5">
      <h2 className="panel-title">自動掛單設定</h2>
      {autoRenew
        ? (
          <dl className="mt-4 space-y-2.5 text-sm">
            <Row label="幣種" value={currency} />
            <Row label="年利率" value={fmtPercent(autoRenew.rate * 365 * 100)} accent />
            <Row label="日利率" value={fmtPercent(autoRenew.rate * 100, 4)} />
            <Row label="出借天數" value={`${autoRenew.period} 天`} />
          </dl>
          )
        : <p className="mt-3 text-sm text-muted">目前沒有啟用自動掛單</p>}
      {updatedAt && autoRenew && (
        <p className="mt-4 text-xs text-muted">以機器人最後一次執行的設定為準</p>
      )}
    </section>
  )
}

function Row ({ label, value, accent }: { label: string, value: string, accent?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-ink2">{label}</dt>
      <dd className={`num ${accent ? 'text-accent' : 'text-ink'}`}>{value}</dd>
    </div>
  )
}
