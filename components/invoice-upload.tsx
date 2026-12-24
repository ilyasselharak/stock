'use client'

import { useState } from 'react'
import { useI18n } from '@/lib/i18n'
import { useToast } from '@/components/toast'
import { Button } from '@/components/ui'
import { PageHeader } from '@/components/page-header'

export default function InvoiceUpload({ previewId }: { previewId: string }) {
  const { t } = useI18n()
  const { toast } = useToast()
  const [file, setFile] = useState<File | null>(null)
  const [saving, setSaving] = useState(false)
  const [done, setDone] = useState('')

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!file) return
    setSaving(true)
    try {
      const body = new FormData()
      body.set('preview', previewId)
      body.set('file', file)
      const res = await fetch('/api/integrations/ai/documents', { method: 'POST', body })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) toast(data.error || t('aiError'), 'error')
      else setDone(data.title)
    } catch {
      toast(t('aiError'), 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div>
      <PageHeader title={t('aiAttachTitle')} subtitle={t('aiAttachHint')} />
      <div className="max-w-lg rounded-2xl border border-slate-200 bg-white p-5">
        {done ? (
          <p className="text-sm text-emerald-700">{t('aiAttached')} <span className="font-medium" dir="auto">{done}</span></p>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <div>
              <label htmlFor="invoice-file" className="mb-1.5 block text-sm font-medium text-slate-700">{t('aiFile')}</label>
              <input
                id="invoice-file"
                type="file"
                accept="application/pdf,image/jpeg,image/png,image/webp,image/heic"
                required
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700"
              />
              <p className="mt-1 text-xs text-slate-400">{t('aiFileHint')}</p>
            </div>
            <Button type="submit" loading={saving} disabled={!file || !previewId}>{t('aiAttach')}</Button>
          </form>
        )}
      </div>
    </div>
  )
}
