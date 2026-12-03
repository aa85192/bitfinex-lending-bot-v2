import type { Metadata, Viewport } from 'next'
import './globals.css'
import Nav from '@/components/Nav'

export const metadata: Metadata = {
  title: 'WTK的放貸管理',
  description: 'Bitfinex 放貸收益管理儀表板',
  // iOS「加入主畫面」後以全螢幕 App 方式開啟
  appleWebApp: {
    capable: true,
    title: '放貸管理',
    statusBarStyle: 'default',
  },
  formatDetection: { telephone: false },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // 讓內容延伸到瀏海／Home 條區域，再用 safe-area padding 避開
  viewportFit: 'cover',
  themeColor: '#ffffff',
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="zh-Hant">
      <body>
        <Nav />
        <main className="safe-x max-w-6xl mx-auto py-6 sm:py-8">
          {children}
        </main>
        <footer className="safe-bottom border-t border-gray-100 mt-16">
          <div className="safe-x max-w-6xl mx-auto py-6">
            <p className="text-xs text-gray-400 text-center">資料每 60 秒自動更新</p>
          </div>
        </footer>
      </body>
    </html>
  )
}
