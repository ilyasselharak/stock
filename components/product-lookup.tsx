'use client'

import { useEffect, useState } from 'react'
import { Logo } from '@/components/logo'
import { LoadingScreen } from '@/components/ui'
import { useI18n } from '@/lib/i18n'

type Found = { name: string; brand: string | null; sku: string; imageUrl: string | null; price: number | null; stores: number; warehouse: number }
type Result = { q: string; products: Found[]; more: boolean; error?: string }

function Place({ label, quantity }: { label: string; quantity: number }) {
  const { t, formatNumber } = useI18n()
  const there = quantity > 0
  return (
    <div className={`rounded-2xl px-4 py-3 ${there ? 'bg-brand-50 text-brand-900' : 'bg-slate-50 text-slate-500'}`}>
      <p className="text-sm">{label}</p>
      <p className={there ? 'text-3xl font-semibold tabular-nums' : 'pt-2 text-sm font-medium'}>{there ? formatNumber(quantity) : t('notHere')}</p>
    </div>
  )
}

export function ProductLookup() {
  const { t, lang, setLang, formatMoney } = useI18n()
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<Result | null>(null)
  const q = query.trim()

  useEffect(() => {
    if (q.length < 2) return
    const abort = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/public/products?q=${encodeURIComponent(q)}`, { signal: abort.signal })
        if (!res.ok) return setResult({ q, products: [], more: false, error: res.status === 429 ? 'searchTooFast' : 'searchFailed' })
        setResult({ q, ...(await res.json()) })
      } catch {
        if (!abort.signal.aborted) setResult({ q, products: [], more: false, error: 'searchFailed' })
      }
    }, 300)
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [q])

  return (
    <div className="flex-1">
      <header className="bg-brand-900 px-4 pb-14 pt-4 text-white">
        <div className="mx-auto max-w-2xl">
          <div className="flex items-center justify-between">
            <Logo className="h-9 w-9" />
            <button type="button" onClick={() => setLang(lang === 'fr' ? 'ar' : 'fr')} className="rounded-xl px-3 py-2 text-sm font-medium text-brand-200 transition hover:bg-white/10 hover:text-white">
              {lang === 'fr' ? 'العربية' : 'Français'}
            </button>
          </div>
          <h1 className="mt-6 text-3xl font-semibold tracking-tight">{t('findProduct')}</h1>
          <p className="mt-1 text-sm text-brand-200">{t('findProductHint')}</p>
        </div>
      </header>

      <main className="mx-auto -mt-8 max-w-2xl px-4 pb-10">
        <input
          type="search"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          maxLength={80}
          aria-label={t('findProduct')}
          placeholder={t('findProductExample')}
          className="w-full rounded-2xl border border-slate-200 bg-white px-5 py-4 text-base text-slate-900 shadow-lg shadow-brand-950/10 outline-none transition placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
        />

        <div className="mt-4" aria-live="polite">
          {q.length < 2 ? null : !result ? (
            <LoadingScreen />
          ) : result.error ? (
            <p role="alert" className="rounded-2xl bg-rose-50 px-5 py-4 text-sm text-rose-700">{t(result.error)}</p>
          ) : !result.products.length ? (
            <p className="py-10 text-center text-sm text-slate-500">{t('noProducts')}</p>
          ) : (
            <ul className={`space-y-3 transition-opacity ${result.q === q ? '' : 'opacity-50'}`}>
              {result.products.map((p) => (
                <li key={p.sku} className="list-row rounded-3xl border border-slate-200 bg-white p-4 sm:p-5">
                  <div className="flex items-start gap-4">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {p.imageUrl && <img src={p.imageUrl} alt="" className="h-16 w-16 shrink-0 rounded-xl object-cover" />}
                    <div className="min-w-0 flex-1">
                      <h2 className="font-semibold text-slate-900"><bdi>{p.name}</bdi></h2>
                      <p className="text-sm text-slate-500"><bdi>{[p.brand, p.sku].filter(Boolean).join(' · ')}</bdi></p>
                      <p className="mt-2 text-sm text-slate-500">
                        {p.price === null ? t('priceUnknown') : <>{t('lastSoldPrice')} <strong className="whitespace-nowrap text-xl font-semibold text-slate-900"><bdi>{formatMoney(p.price)}</bdi></strong></>}
                      </p>
                    </div>
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    <Place label={t('stores')} quantity={p.stores} />
                    <Place label={t('warehouse')} quantity={p.warehouse} />
                  </div>
                </li>
              ))}
              {result.more && <li className="py-2 text-center text-sm text-slate-500">{t('moreResults')}</li>}
            </ul>
          )}
        </div>
      </main>
    </div>
  )
}
