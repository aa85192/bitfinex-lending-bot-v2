/** 小型數字卡：標籤、一個數字、一行說明。不放圖示、迷你圖表。 */
interface StatProps {
  label: string
  value: string | null
  /** 單位或對照說明，例如「vs 上月」 */
  note?: string
  /** 數字顏色：預設主文字，accent 用來標示最重要的一個數字 */
  tone?: 'default' | 'accent' | 'pos'
  title?: string
}

const TONE = { default: 'text-ink', accent: 'text-accent', pos: 'text-pos' }

export default function Stat ({ label, value, note, tone = 'default', title }: StatProps) {
  return (
    <div className="min-w-0" title={title}>
      <p className="text-xs text-muted">{label}</p>
      {value === null
        ? <div className="skeleton h-7 w-24 mt-1" />
        : <p className={`num text-xl sm:text-2xl leading-tight mt-0.5 truncate ${TONE[tone]}`}>{value}</p>}
      {note && <p className="num text-xs text-muted mt-0.5 truncate">{note}</p>}
    </div>
  )
}
