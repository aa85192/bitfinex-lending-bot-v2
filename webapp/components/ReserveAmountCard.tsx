'use client'

import { useEffect, useState } from 'react'
import { fmtAmount } from '@/lib/format'
import { GITHUB_REPO, GITHUB_TOKEN_KEY, getRepoJsonFile, putRepoJsonFile } from '@/lib/github'

const RESERVE_PATH = 'config/reserve-amount.json'
const RAW_URL = `https://raw.githubusercontent.com/${GITHUB_REPO}/master/${RESERVE_PATH}`

type Status = 'idle' | 'saving' | 'saved' | 'error'

interface ReserveAmountCardProps {
  currency: string
}

export default function ReserveAmountCard ({ currency }: ReserveAmountCardProps) {
  const [savedValue, setSavedValue] = useState<number | null>(null)
  const [draft, setDraft] = useState('')
  const [loading, setLoading] = useState(true)
  const [status, setStatus] = useState<Status>('idle')
  const [errorMsg, setErrorMsg] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setStatus('idle')
    fetch(`${RAW_URL}?t=${Date.now()}`, { cache: 'no-store' })
      .then(res => res.ok ? res.json() : Promise.resolve({} as Record<string, number>))
      .then((json: Record<string, number>) => {
        if (cancelled) return
        const v = Number(json?.[currency] ?? 0)
        setSavedValue(v)
        setDraft(String(v))
      })
      .catch(() => {
        if (!cancelled) { setSavedValue(0); setDraft('0') }
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [currency])

  const save = async () => {
    const token = localStorage.getItem(GITHUB_TOKEN_KEY) ?? ''
    if (!token) {
      setStatus('error')
      setErrorMsg('請先在「手動執行」設定 GitHub 權杖')
      return
    }
    const value = Number(draft)
    if (!Number.isFinite(value) || value < 0) {
      setStatus('error')
      setErrorMsg('請輸入不小於 0 的數字')
      return
    }
    setStatus('saving')
    try {
      const { json, sha } = await getRepoJsonFile<Record<string, number>>(RESERVE_PATH, token)
      const next = { ...json, [currency]: value }
      await putRepoJsonFile(RESERVE_PATH, next, sha, token, `chore: set ${currency} reserveAmount to ${value}`)
      setSavedValue(value)
      setStatus('saved')
      setTimeout(() => setStatus('idle'), 4000)
    } catch (e: any) {
      setStatus('error')
      setErrorMsg(e.message ?? '儲存失敗')
    }
  }

  const dirty = !loading && savedValue !== null && draft !== '' && Number(draft) !== savedValue

  return (
    <section className="panel p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="panel-title">保留金額</h2>
        {!loading && savedValue !== null && (
          <p className="num text-xs text-muted">目前 {fmtAmount(savedValue, 0)} {currency}</p>
        )}
      </div>

      {loading ? (
        <div className="skeleton h-9 w-full mt-4" />
      ) : (
        <div className="mt-3 space-y-3">
          <p className="text-xs text-muted leading-relaxed">
            歸還或閒置的資金，扣除保留金額後才會繼續自動出借；未達門檻時暫停借出。
          </p>
          <div className="flex items-center gap-2">
            <input
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              value={draft}
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && save()}
              aria-label="保留金額"
              className="field num flex-1 min-w-0"
            />
            <button
              onClick={save}
              disabled={status === 'saving' || !dirty}
              className="btn btn-primary shrink-0 h-9"
            >
              {status === 'saving' ? '儲存中' : '儲存'}
            </button>
          </div>
          {status === 'saved' && <p className="text-xs text-pos">已儲存，下次自動掛單執行時生效</p>}
          {status === 'error' && <p className="text-xs text-neg">{errorMsg}</p>}
        </div>
      )}
    </section>
  )
}
