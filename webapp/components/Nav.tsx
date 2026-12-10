'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

const LINKS = [
  { href: '/', label: '即時狀態' },
  { href: '/history', label: '歷史紀錄' },
]

export default function Nav () {
  const pathname = usePathname().replace(/\/$/, '') || '/'

  return (
    <header className="safe-top sticky top-0 z-10 bg-bg/85 backdrop-blur border-b border-ink/10">
      <div className="safe-x max-w-6xl mx-auto flex items-center justify-between h-14">
        <span className="text-[15px] font-medium text-ink">WTK 放貸管理</span>
        <nav className="flex items-center gap-1">
          {LINKS.map(link => {
            const active = pathname === link.href
            return (
              <Link
                key={link.href}
                href={link.href}
                aria-current={active ? 'page' : undefined}
                className={`h-8 px-3 inline-flex items-center rounded-lg text-sm transition-colors duration-150 ease-out ${
                  active ? 'bg-raised text-ink shadow-[inset_0_1px_0_rgb(var(--ink)/0.08)]' : 'text-muted hover:text-ink'
                }`}
              >
                {link.label}
              </Link>
            )
          })}
        </nav>
      </div>
    </header>
  )
}
