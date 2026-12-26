'use client'

import { useEffect, useState } from 'react'
import { Logo } from '@/components/logo'
import { LoadingScreen } from '@/components/ui'
import { useI18n } from '@/lib/i18n'

type Found = { name: string; brand: string | null; sku: string; imageUrl: string | null; price: number | null; stores: number; warehouse: number }
type Result = { q: string; products: Found[]; error?: string }

export function ProductLookup() {
  const { t, lang, setLang, formatMoney, formatNumber } = useI18n()
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<Result | null>(null)
  // One letter says too little to filter on.
  const q = query.trim().length < 2 ? '' : query.trim()

  useEffect(() => {
    const abort = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/public/products?q=${encodeURIComponent(q)}`, { signal: abort.signal })
        if (!res.ok) return setResult({ q, products: [], error: res.status === 429 ? 'searchTooFast' : 'searchFailed' })
        setResult({ q, ...(await res.json()) })
      } catch {
        if (!abort.signal.aborted) setResult({ q, products: [], error: 'searchFailed' })
      }
    }, q ? 300 : 0)
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [q])

  return (
    <div className="flex-1">
      <header className="bg-brand-900 px-4 pb-14 pt-4 text-white">
        <div className="mx-auto max-w-4xl">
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

      <main className="mx-auto -mt-8 max-w-4xl px-4 pb-10">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          maxLength={80}
          aria-label={t('findProduct')}
          placeholder={t('findProductExample')}
          className="w-full rounded-2xl border border-slate-200 bg-white px-5 py-4 text-base text-slate-900 shadow-lg shadow-brand-950/10 outline-none transition placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
        />

        <p className="mt-4 px-1 text-xs text-slate-500">{t('priceNote')}</p>
        <div className="mt-2">
          {!result ? (
            <LoadingScreen />
          ) : result.error ? (
            <p role="alert" className="rounded-2xl bg-rose-50 px-5 py-4 text-sm text-rose-700">{t(result.error)}</p>
          ) : !result.products.length ? (
            <p className="py-10 text-center text-sm text-slate-500">{t('noProducts')}</p>
          ) : (
            <div className={`overflow-hidden rounded-3xl border border-slate-200 bg-white transition-opacity ${result.q === q ? '' : 'opacity-50'}`}>
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs font-medium text-slate-500">
                  <tr>
                    <th className="py-3 pe-2 ps-4 sm:ps-6">{t('productName')} ({formatNumber(result.products.length)})</th>
                    <th className="hidden px-2 py-3 sm:table-cell">{t('price')}</th>
                    <th className="px-2 py-3 text-center">{t('stores')}</th>
                    <th className="py-3 pe-3 ps-2 text-center sm:pe-6">{t('warehouse')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {result.products.map((p) => (
                    <tr key={p.sku}>
                      <td className="py-3 pe-2 ps-4 sm:ps-6">
                        <div className="flex items-center gap-3">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          {p.imageUrl && <img src={p.imageUrl} alt="" loading="lazy" className="hidden h-11 w-11 shrink-0 rounded-lg object-cover sm:block" />}
                          <div className="min-w-0 [overflow-wrap:anywhere]">
                            <p className="font-medium text-slate-900"><bdi>{p.name}</bdi></p>
                            <p className="text-xs text-slate-500"><bdi>{[p.brand, p.sku].filter(Boolean).join(' · ')}</bdi></p>
                            {/* On a phone the price goes under the name, which needs the width. */}
                            {p.price !== null && <p className="mt-1 font-semibold text-slate-900 sm:hidden"><bdi>{formatMoney(p.price)}</bdi></p>}
                          </div>
                        </div>
                      </td>
                      <td className="hidden whitespace-nowrap px-2 py-3 font-semibold text-slate-900 sm:table-cell"><bdi>{p.price === null ? '—' : formatMoney(p.price)}</bdi></td>
                      {[p.stores, p.warehouse].map((n, i) => (
                        <td key={i} className={`px-2 py-3 text-center text-base tabular-nums ${n > 0 ? 'font-semibold text-slate-900' : 'text-slate-400'}`}>{formatNumber(n)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </main>
    </div>
  )
}
