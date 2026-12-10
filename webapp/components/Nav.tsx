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
    <>
      <header className="safe-top sticky top-0 z-10 bg-bg/85 backdrop-blur border-b border-ink/10">
        <div className="safe-x max-w-6xl mx-auto flex items-center justify-between h-12 sm:h-14">
          <span className="text-[15px] font-medium text-ink">WTK 放貸管理</span>
          <nav className="hidden sm:flex items-center gap-1">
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

      {/* 手機：底部分頁列 */}
      <nav className="tabbar" aria-label="主要分頁">
        <div className="grid grid-cols-2 max-w-md mx-auto">
          {LINKS.map(link => {
            const active = pathname === link.href
            return (
              <Link
                key={link.href}
                href={link.href}
                aria-current={active ? 'page' : undefined}
                className={`relative h-12 flex items-center justify-center text-sm transition-colors duration-150 ease-out ${
                  active ? 'text-ink font-medium' : 'text-muted'
                }`}
              >
                {active && <span className="absolute top-0 h-0.5 w-8 rounded-full bg-accent" />}
                {link.label}
              </Link>
            )
          })}
        </div>
      </nav>
    </>
  )
}
