'use client'

import { useEffect, useRef, useState } from 'react'
import { GITHUB_REPO, GITHUB_TOKEN_KEY } from '@/lib/github'

const TOKEN_KEY = GITHUB_TOKEN_KEY

type Status = 'idle' | 'step1' | 'step2' | 'success' | 'error'

async function dispatchWorkflow (workflowId: string, token: string): Promise<void> {
  const res = await fetch(
    `https://api.github.com/repos/${GITHUB_REPO}/actions/workflows/${workflowId}/dispatches`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ref: 'master' }),
    }
  )
  if (res.status !== 204) {
    const msg = await res.text().catch(() => '')
    throw new Error(`HTTP ${res.status}${msg ? ': ' + msg : ''}`)
  }
}

export default function GithubActionsPanel () {
  const [token, setToken] = useState('')
  const [showInput, setShowInput] = useState(false)
  const [draft, setDraft] = useState('')
  const [status, setStatus] = useState<Status>('idle')
  const resetTimer = useRef<ReturnType<typeof setTimeout>>()

  useEffect(() => {
    const saved = localStorage.getItem(TOKEN_KEY) ?? ''
    setToken(saved)
    setDraft(saved)
  }, [])

  const saveToken = () => {
    const t = draft.trim()
    setToken(t)
    if (t) localStorage.setItem(TOKEN_KEY, t)
    else localStorage.removeItem(TOKEN_KEY)
    setShowInput(false)
  }

  const run = async () => {
    if (!token || status === 'step1' || status === 'step2') return
    clearTimeout(resetTimer.current)
    try {
      setStatus('step1')
      await dispatchWorkflow('wtkuo-auto-renew-3.yml', token)
      setStatus('step2')
      await dispatchWorkflow('gh-pages.yml', token)
      setStatus('success')
    } catch {
      setStatus('error')
    }
    resetTimer.current = setTimeout(() => setStatus('idle'), 6000)
  }

  const isLoading = status === 'step1' || status === 'step2'
  const disabled = !token || isLoading

  const label =
    status === 'step1' ? '自動掛單中' :
    status === 'step2' ? '更新狀態中' :
    status === 'success' ? '已觸發' :
    status === 'error' ? '觸發失敗' :
    '立即執行'

  return (
    <section className="panel p-5">
      <h2 className="panel-title">手動執行</h2>
      <p className="mt-1 text-xs text-muted leading-relaxed">
        依序觸發自動掛單與狀態更新。需要 GitHub 權杖，只存在這支手機或瀏覽器。
      </p>

      <div className="mt-4 flex items-center gap-2">
        <button
          onClick={run}
          disabled={disabled}
          title={!token ? '請先設定 GitHub 權杖' : '自動掛單，再更新狀態'}
          className={`btn flex-1 ${status === 'error' ? 'btn-secondary text-neg' : 'btn-primary'}`}
        >
          {label}
        </button>
        <button
          onClick={() => setShowInput(v => !v)}
          className="btn btn-secondary shrink-0"
          aria-expanded={showInput}
        >
          {token ? '權杖' : '設定權杖'}
        </button>
      </div>

      {showInput && (
        <div className="mt-3 flex items-center gap-2">
          <input
            type="password"
            value={draft}
            onChange={e => setDraft(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && saveToken()}
            placeholder="github_pat_…"
            aria-label="GitHub 權杖"
            autoComplete="off"
            className="field num flex-1 min-w-0"
            autoFocus
          />
          <button onClick={saveToken} className="btn btn-primary shrink-0 h-9">儲存</button>
        </div>
      )}

      {status === 'success' && <p className="mt-3 text-xs text-muted">等 1 到 2 分鐘後重新整理</p>}
      {!token && !showInput && <p className="mt-3 text-xs text-warn">尚未設定權杖</p>}
    </section>
  )
}
