'use client'

import { useCallback, useEffect, useState } from 'react'
import { useI18n } from '@/lib/i18n'
import { useToast } from '@/components/toast'
import { Button, EmptyState, Input, LoadingScreen, Modal, Pagination } from '@/components/ui'

type Invoice = {
  id: string
  invoiceNumber: string
  invoiceDate: string
  supplier: string
  totalTTC: number
  status: 'CONFIRMED' | 'REVERSED'
  reversalReason: string | null
  documentId: string | null
  items: { productName: string; quantity: number }[]
}
type Plan = {
  previewId: string | null
  canConfirm: boolean
  products: { productId: string; name: string; currentStock: number; projectedStock: number; purchasePriceBefore: number; purchasePriceAfter: number; purchasePriceChange: string; removedQuantity: number; availableThere: number }[]
}

export function InvoicesTab() {
  const { t, formatDate, formatMoney } = useI18n()
  const { toast } = useToast()
  const [page, setPage] = useState(1)
  const [data, setData] = useState<{ invoices: Invoice[]; totalPages: number } | null>(null)
  const [target, setTarget] = useState<Invoice | null>(null)
  const [reason, setReason] = useState('')
  const [plan, setPlan] = useState<Plan | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(`/api/integrations/ai/invoices?page=${page}`)
    if (res.ok) setData(await res.json())
    else toast(t('aiError'), 'error')
  }, [page, t, toast])

  useEffect(() => { load() }, [load])

  function open(invoice: Invoice) {
    setTarget(invoice)
    setReason('')
    setPlan(null)
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!target) return
    setBusy(true)
    try {
      const res = await fetch('/api/integrations/ai/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(plan?.previewId ? { previewId: plan.previewId } : { invoiceId: target.id, reason }),
      })
      const result = await res.json()
      if (!res.ok) {
        toast(result.error || t('aiError'), 'error')
      } else if (plan) {
        toast(t('aiInvoiceReversed'))
        setTarget(null)
        load()
      } else setPlan(result)
    } catch {
      toast(t('aiError'), 'error')
    } finally {
      setBusy(false)
    }
  }

  if (!data) return <LoadingScreen />
  return (
    <>
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
        {!data.invoices.length ? (
          <EmptyState message={t('aiNoInvoices')} />
        ) : (
          <div className="divide-y divide-slate-100">
            {data.invoices.map((x) => (
              <div key={x.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-slate-900">
                    <span dir="auto">{x.invoiceNumber} — {x.supplier}</span>
                    {x.status === 'REVERSED' && <span className="ms-2 inline-flex rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">{t('reversed')}</span>}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500" dir="auto">{formatDate(x.invoiceDate)} · {x.items.map((i) => `${i.quantity} × ${i.productName}`).join(', ')}</p>
                  {x.reversalReason && <p className="mt-0.5 text-xs text-slate-500" dir="auto">{x.reversalReason}</p>}
                </div>
                <p className={`text-sm font-semibold ${x.status === 'REVERSED' ? 'text-slate-400 line-through' : 'text-slate-900'}`}>{formatMoney(x.totalTTC)}</p>
                {x.documentId && <a href={`/api/integrations/ai/documents?id=${x.documentId}`} target="_blank" rel="noreferrer" className="text-sm font-medium text-indigo-600 hover:underline">{t('aiOpenDocument')}</a>}
                {x.status === 'CONFIRMED' && <Button variant="secondary" onClick={() => open(x)}>{t('aiReverseInvoice')}</Button>}
              </div>
            ))}
          </div>
        )}
        <Pagination page={page} totalPages={data.totalPages} onPage={setPage} />
      </div>

      <Modal open={!!target} onClose={() => { if (!busy) setTarget(null) }} title={`${t('aiReverseInvoice')} — ${target?.invoiceNumber ?? ''}`}>
        <form onSubmit={submit} className="space-y-4">
          <p className="text-sm text-slate-600">{t('aiReverseHint')}</p>
          {!plan ? (
            <Input label={t('reason')} value={reason} onChange={setReason} required />
          ) : (
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 text-sm">
              {plan.products.map((p) => (
                <li key={p.productId} className="px-4 py-3">
                  <p className="font-medium text-slate-900" dir="auto">{p.name}</p>
                  <p className="text-slate-600">{t('stock')} : <span dir="ltr">{p.currentStock} → {p.projectedStock}</span></p>
                  <p className="text-slate-600">{t('basePrice')} : <span dir="ltr">{formatMoney(p.purchasePriceBefore)} → {formatMoney(p.purchasePriceAfter)}</span></p>
                  {p.purchasePriceChange === 'KEPT' && <p className="text-amber-700">{t('aiWarn_PRICE_NOT_RESTORED')}</p>}
                  {p.availableThere < p.removedQuantity && <p className="text-rose-700">{t('aiReverseMissing')} <span dir="ltr">{p.availableThere}/{p.removedQuantity}</span></p>}
                </li>
              ))}
            </ul>
          )}
          <div className="flex justify-end gap-3">
            <Button variant="secondary" disabled={busy} onClick={() => setTarget(null)}>{t('close')}</Button>
            <Button type="submit" variant={plan ? 'danger' : 'primary'} loading={busy} disabled={plan ? !plan.canConfirm : reason.trim().length < 3}>{plan ? t('aiReverseConfirm') : t('aiContinue')}</Button>
          </div>
        </form>
      </Modal>
    </>
  )
}
