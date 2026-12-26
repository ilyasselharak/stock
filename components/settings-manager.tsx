'use client'

import { useEffect, useState } from 'react'
import { useToast } from '@/components/toast'
import { Button, ConfirmDialog } from '@/components/ui'
import { useI18n } from '@/lib/i18n'
import { PageHeader } from '@/components/page-header'

/** The code that opens the /product page on a phone without an account. */
function ProductCode() {
  const { t } = useI18n()
  const { toast } = useToast()
  const [code, setCode] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  const [confirming, setConfirming] = useState(false)

  const call = async (method: 'GET' | 'POST') => {
    try {
      const res = await fetch('/api/settings/product-code', { method })
      if (!res.ok) throw new Error()
      setCode((await res.json()).code)
      if (method === 'POST') toast(t('productCodeCreated'), 'success')
    } catch {
      toast(t('searchFailed'), 'error')
    }
    setBusy(false)
    setConfirming(false)
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { call('GET') }, [])
  const replace = () => { setBusy(true); call('POST') }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 lg:col-span-2">
      <h3 className="text-sm font-semibold text-slate-700">{t('productCodeTitle')}</h3>
      <p className="mt-1 max-w-prose text-sm text-slate-500">{t('productCodeHelp')}</p>
      <div className="mt-4 flex flex-wrap items-center gap-4">
        {code && <p dir="ltr" className="rounded-xl bg-slate-50 px-5 py-3 text-2xl font-semibold tracking-[.3em] text-slate-900">{code}</p>}
        <Button variant={code ? 'secondary' : 'primary'} loading={busy} onClick={() => (code ? setConfirming(true) : replace())}>{t(code ? 'productCodeChange' : 'productCodeCreate')}</Button>
        <a href="/product" target="_blank" className="text-sm font-medium text-brand-700 hover:underline">{t('productCodeOpen')}</a>
      </div>
      <ConfirmDialog open={confirming} onClose={() => setConfirming(false)} onConfirm={replace} loading={busy} message={t('productCodeConfirm')} confirmLabel={t('productCodeChange')} />
    </div>
  )
}

export default function SettingsManager({ isAdmin }: { isAdmin: boolean }) {
  const { t, lang, setLang, formatMoney } = useI18n()

  return (
    <div className="space-y-6">
      <PageHeader title={t('settingsTitle')} subtitle={t('settingsDescription')} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-700">{t('languagePref')}</h3>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <button
              onClick={() => setLang('fr')}
              className={`rounded-xl border-2 px-4 py-3 text-sm font-medium transition ${lang === 'fr' ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600 hover:border-slate-300'}`}
            >
              Français
            </button>
            <button
              onClick={() => setLang('ar')}
              className={`rounded-xl border-2 px-4 py-3 text-sm font-medium transition ${lang === 'ar' ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600 hover:border-slate-300'}`}
            >
              العربية
            </button>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-700">{t('currency')}</h3>
          <div className="mt-4 rounded-xl bg-slate-50 p-4">
            <p className="text-sm text-slate-600">{t('currency')}: <span className="font-semibold text-slate-900">MAD / DH</span></p>
            <p className="mt-2 text-sm text-slate-500">{t('mad')} — {formatMoney(1234.5)}</p>
          </div>
        </div>

        {isAdmin && <ProductCode />}
      </div>
    </div>
  )
}
