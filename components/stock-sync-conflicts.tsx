'use client'

import { useCallback, useEffect, useState } from 'react'
import { useI18n } from '@/lib/i18n'
import { useToast } from '@/components/toast'
import { Button } from '@/components/ui'

type Conflict = { productId: string; name: string; sku: string; localQuantity: number; externalQuantity: number }

/** Products the external synchronization left alone because of a purchase invoice. */
export function StockSyncConflicts({ version, onChange }: { version: number; onChange: () => void }) {
  const { t } = useI18n()
  const { toast } = useToast()
  const [conflicts, setConflicts] = useState<Conflict[]>([])
  const [busy, setBusy] = useState('')

  const load = useCallback(async () => {
    const res = await fetch('/api/stock/sync/conflicts')
    if (res.ok) setConflicts((await res.json()).conflicts)
  }, [])

  useEffect(() => { load() }, [load, version])

  async function accept({ productId, externalQuantity, localQuantity }: Conflict) {
    setBusy(productId)
    const res = await fetch('/api/stock/sync/conflicts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId, externalQuantity, localQuantity }),
    })
    if (res.ok) onChange()
    else toast((await res.json().catch(() => ({}))).error || t('aiError'), 'error')
    await load()
    setBusy('')
  }

  if (!conflicts.length) return null
  return (
    <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 p-5">
      <h2 className="text-sm font-semibold text-amber-900">{t('syncHeldTitle')} ({conflicts.length})</h2>
      <p className="mt-1 text-sm text-amber-800">{t('syncHeldHint')}</p>
      <ul className="mt-3 divide-y divide-amber-200">
        {conflicts.map((c) => (
          <li key={c.productId} className="flex flex-col gap-2 py-2 text-sm sm:flex-row sm:items-center">
            <span className="flex-1 font-medium text-slate-900" dir="auto">{c.name}</span>
            <span className="text-slate-700">{t('syncHere')} : {c.localQuantity} · {t('syncExternal')} : {c.externalQuantity}</span>
            <Button variant="secondary" loading={busy === c.productId} disabled={!!busy} onClick={() => accept(c)}>{t('syncAccept')} ({c.externalQuantity})</Button>
          </li>
        ))}
      </ul>
    </div>
  )
}
