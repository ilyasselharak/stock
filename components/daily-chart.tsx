'use client'

import { useState } from 'react'
import { useI18n } from '@/lib/i18n'

type Day = { label: string; value: number }

/** The last 30 days, with 0 for the days that have no record. Days are UTC, like the server's. */
export function last30Days(data: Day[], now = new Date()): Day[] {
  const values = new Map(data.map((d) => [d.label, d.value]))
  return Array.from({ length: 30 }, (_, i) => {
    const label = new Date(now.getTime() - (29 - i) * 86_400_000).toISOString().slice(0, 10)
    return { label, value: values.get(label) ?? 0 }
  })
}

/** One bar per day. Pointing at a day, touching it or using the arrow keys shows its value. */
export function DailyChart({ data, title }: { data: Day[]; title: string }) {
  const { t, lang, formatMoney, formatDate } = useI18n()
  const [active, setActive] = useState<number | null>(null)
  const days = last30Days(data)
  const max = Math.max(...days.map((d) => Math.abs(d.value)), 1)
  const total = days.reduce((s, d) => s + d.value, 0)
  const shown = active === null ? null : days[active]

  const move = (e: React.KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    setActive((a) => Math.min(29, Math.max(0, a === null ? 29 : a + step)))
  }

  return (
    <div>
      <p className="text-3xl font-semibold tracking-tight tabular-nums sm:text-5xl"><bdi>{formatMoney(shown ? shown.value : total)}</bdi></p>
      <p className="mt-1 text-sm text-brand-200" aria-live="polite">{shown ? `${title} ${t('onDay')} ${formatDate(shown.label)}` : `${title}${lang === 'ar' ? '،' : ','} ${t('last30Days')}`}</p>

      {/* Time runs left to right in both languages, like the figures. */}
      <div dir="ltr" tabIndex={0} role="group" aria-label={`${title}, ${t('last30Days')}`} onKeyDown={move} onBlur={() => setActive(null)} onPointerLeave={() => setActive(null)} className="mt-8 flex h-44 items-end rounded-lg border-b border-white/20 sm:h-56">
        {days.map((d, i) => (
          <div key={d.label} onPointerEnter={() => setActive(i)} onPointerDown={() => setActive(i)} className="flex h-full flex-1 items-end justify-center">
            <div
              className={`bar w-[calc(100%-2px)] max-w-6 rounded-t transition-colors duration-150 ${active === i ? 'bg-lamp' : d.value < 0 ? 'bg-rose-400' : 'bg-brand-300'}`}
              style={{ height: d.value ? `max(3px, ${(Math.abs(d.value) / max) * 100}%)` : 0, animationDelay: `${i * 14}ms` }}
            />
          </div>
        ))}
      </div>
      <div dir="ltr" className="mt-2 flex justify-between text-xs text-brand-200">
        {[0, 10, 20, 29].map((i) => <span key={i}><bdi>{formatDate(days[i].label).replace(/\s*\d{4}$/, '')}</bdi></span>)}
      </div>
      <table className="sr-only">
        <caption>{title}</caption>
        <tbody>{days.filter((d) => d.value).map((d) => <tr key={d.label}><th scope="row">{formatDate(d.label)}</th><td>{formatMoney(d.value)}</td></tr>)}</tbody>
      </table>
    </div>
  )
}
