'use client'

export const CURRENCIES = ['USD', 'UST']

interface CurrencyTabsProps {
  active: string
  onChange: (currency: string) => void
}

export default function CurrencyTabs ({ active, onChange }: CurrencyTabsProps) {
  return (
    <div role="tablist" className="inline-flex h-11 sm:h-8 p-0.5 gap-0.5 rounded-lg bg-raised border border-ink/10">
      {CURRENCIES.map(c => (
        <button
          key={c}
          role="tab"
          aria-selected={active === c}
          onClick={() => onChange(c)}
          className={`relative after:absolute after:-inset-y-1 after:inset-x-0 sm:after:hidden num px-4 sm:px-3.5 rounded-md text-sm transition-colors duration-150 ease-out ${
            active === c ? 'bg-surface text-ink shadow-[inset_0_1px_0_rgb(var(--ink)/0.08)]' : 'text-muted hover:text-ink'
          }`}
        >
          {c}
        </button>
      ))}
    </div>
  )
}
