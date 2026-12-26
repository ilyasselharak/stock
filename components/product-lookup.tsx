'use client'

import { useEffect, useState } from 'react'
import { Logo } from '@/components/logo'
import { Button, LoadingScreen } from '@/components/ui'
import { useI18n } from '@/lib/i18n'

type Found = { name: string; brand: string | null; sku: string; imageUrl: string | null; purchasePrice: number | null; price: number | null; stores: number; warehouse: number }
type Result = { q: string; products: Found[]; error?: string }

function CodeForm({ onOpen }: { onOpen: () => void }) {
  const { t } = useI18n()
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/public/product-access', { method: 'POST', body: JSON.stringify({ code }) })
      if (res.ok) return onOpen()
      setError(res.status === 429 ? 'codeTooMany' : res.status === 403 ? 'codeWrong' : 'searchFailed')
    } catch {
      setError('searchFailed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="page-enter mx-auto max-w-sm rounded-3xl border border-slate-200 bg-white p-6 shadow-lg shadow-brand-950/10">
      <label htmlFor="shop-code" className="font-semibold text-slate-900">{t('codeLabel')}</label>
      <p className="mt-1 text-sm text-slate-500">{t('codeHint')}</p>
      <input
        id="shop-code"
        dir="ltr"
        inputMode="numeric"
        autoComplete="off"
        autoFocus
        required
        maxLength={10}
        value={code}
        onChange={(e) => setCode(e.target.value)}
        className="mt-4 w-full rounded-xl border border-slate-200 bg-white px-3 py-3 text-center text-2xl font-semibold tracking-[.3em] text-slate-900 outline-none transition focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
      />
      {error && <p role="alert" className="shake mt-3 rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{t(error)}</p>}
      <Button type="submit" loading={busy} className="mt-4 w-full">{t('codeOpen')}</Button>
    </form>
  )
}

export function ProductLookup() {
  const { t, lang, setLang, formatMoney, formatNumber } = useI18n()
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<Result | null>(null)
  const [locked, setLocked] = useState(false)
  // One letter says too little to filter on.
  const q = query.trim().length < 2 ? '' : query.trim()

  useEffect(() => {
    if (locked) return
    const abort = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/public/products?q=${encodeURIComponent(q)}`, { signal: abort.signal })
        if (res.status === 401) {
          setResult(null)
          return setLocked(true)
        }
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
  }, [q, locked])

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
        {locked ? <CodeForm onOpen={() => setLocked(false)} /> : <>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          maxLength={80}
          aria-label={t('findProduct')}
          placeholder={t('findProductExample')}
          className="w-full rounded-2xl border border-slate-200 bg-white px-5 py-4 text-base text-slate-900 shadow-lg shadow-brand-950/10 outline-none transition placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
        />

        <div className="mt-4">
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
                    <th className="hidden px-2 py-3 sm:table-cell">{t('basePrice')}</th>
                    <th className="hidden px-2 py-3 sm:table-cell">{t('lastSoldPrice')}</th>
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
                            {/* On a phone the prices go under the name, which needs the width. */}
                            <dl className="mt-1.5 text-xs text-slate-500 sm:hidden">
                              {([['basePrice', p.purchasePrice], ['lastSoldPrice', p.price]] as const).map(([label, value]) => value !== null && (
                                <div key={label} className="flex flex-wrap items-baseline gap-x-1.5">
                                  <dt>{t(label)}</dt>
                                  <dd className="text-sm font-semibold text-slate-900"><bdi>{formatMoney(value)}</bdi></dd>
                                </div>
                              ))}
                            </dl>
                          </div>
                        </div>
                      </td>
                      {[p.purchasePrice, p.price].map((n, i) => (
                        <td key={i} className="hidden whitespace-nowrap px-2 py-3 font-semibold text-slate-900 sm:table-cell"><bdi>{n === null ? '—' : formatMoney(n)}</bdi></td>
                      ))}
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
        </>}
      </main>
    </div>
  )
}
