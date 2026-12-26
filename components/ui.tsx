'use client'

import { useI18n } from '@/lib/i18n'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

export function Modal({
  open,
  onClose,
  title,
  children,
  wide,
}: {
  open: boolean
  onClose: () => void
  title: string
  children: React.ReactNode
  wide?: boolean
}) {
  const panel = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  useEffect(() => { close.current = onClose })
  // Escape closes, the focus enters the window and returns where it was.
  useEffect(() => {
    if (!open) return
    const before = document.activeElement as HTMLElement | null
    if (!panel.current?.contains(before)) panel.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close.current() }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey); before?.focus() }
  }, [open])
  if (!open) return null
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div
        className="backdrop-enter absolute inset-0 bg-brand-950/50 backdrop-blur-sm"
        onClick={onClose}
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={`modal-enter relative w-full outline-none ${wide ? 'sm:max-w-3xl' : 'sm:max-w-lg'} max-h-[92vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-white shadow-2xl`}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-200 bg-white/90 px-5 py-4 backdrop-blur">
          <h3 className="text-base font-semibold text-slate-900">{title}</h3>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition"
            aria-label="Close"
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  )
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  message,
  confirmLabel,
  loading,
}: {
  open: boolean
  onClose: () => void
  onConfirm: () => void
  message: string
  confirmLabel?: string
  loading?: boolean
}) {
  const { t } = useI18n()
  if (!open) return null
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="backdrop-enter absolute inset-0 bg-brand-950/50 backdrop-blur-sm" onClick={onClose} />
      <div className="modal-enter relative w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-100">
          <svg className="h-6 w-6 text-rose-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
        </div>
        <p className="mt-4 text-center text-sm text-slate-600">{message}</p>
        <div className="mt-6 grid grid-cols-2 gap-3">
          <button
            onClick={onClose}
            className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 transition"
          >
            {t('cancel')}
          </button>
          <button
            onClick={onConfirm}
            disabled={loading}
            className="rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-rose-700 disabled:opacity-50 transition"
          >
            {loading ? '...' : confirmLabel ?? t('delete')}
          </button>
        </div>
      </div>
    </div>
  )
}

export function Spinner({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg className={`animate-spin ${className}`} viewBox="0 0 24 24" fill="none">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
    </svg>
  )
}

/** The shape of what is coming, instead of a spinner. */
export function LoadingScreen() {
  const { t } = useI18n()
  return (
    <div role="status" className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5">
      <span className="sr-only">{t('loading')}</span>
      {[92, 78, 86, 64, 72].map((w) => (
        <div key={w} className="flex items-center gap-4">
          <div className="skeleton h-10 w-10 shrink-0 rounded-xl" />
          <div className="skeleton h-4 rounded-full" style={{ width: `${w}%` }} />
        </div>
      ))}
    </div>
  )
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Counts up to the value when it appears or changes. The markup always holds the real value. */
export function CountUp({ value, format, className }: { value: number; format: (n: number) => string; className?: string }) {
  const el = useRef<HTMLSpanElement>(null)
  const shown = useRef(0)
  useLayoutEffect(() => {
    const node = el.current
    if (!node) return
    const from = shown.current
    if (from === value || reducedMotion()) { shown.current = value; node.textContent = format(value); return }
    const start = performance.now()
    const whole = Number.isInteger(value)
    let frame = 0
    const step = (now: number) => {
      const p = Math.min(1, (now - start) / 700)
      const n = from + (value - from) * (1 - (1 - p) ** 4)
      shown.current = p === 1 ? value : n
      node.textContent = format(p === 1 ? value : whole ? Math.round(n) : n)
      if (p < 1) frame = requestAnimationFrame(step)
    }
    step(start)
    frame = requestAnimationFrame(step)
    // A background tab pauses frames: the real value must still be there.
    const done = setTimeout(() => { cancelAnimationFrame(frame); shown.current = value; node.textContent = format(value) }, 900)
    return () => { cancelAnimationFrame(frame); clearTimeout(done) }
  }, [value, format])
  return <span ref={el} className={className}>{format(value)}</span>
}

/** Moves `marker` over the child of `box` that has data-active. */
export function useSlidingMarker(active: string) {
  const box = useRef<HTMLDivElement>(null)
  const marker = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const parent = box.current
    const mark = marker.current
    if (!parent || !mark) return
    const place = () => {
      const target = parent.querySelector<HTMLElement>('[data-active="true"]')
      mark.style.opacity = target?.offsetWidth ? '1' : '0'
      if (!target?.offsetWidth) return
      Object.assign(mark.style, { left: `${target.offsetLeft}px`, top: `${target.offsetTop}px`, width: `${target.offsetWidth}px`, height: `${target.offsetHeight}px` })
      // The first placement is immediate; only later moves slide.
      requestAnimationFrame(() => { mark.dataset.ready = 'true' })
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(parent)
    for (const child of parent.children) observer.observe(child)
    // Switching to Arabic mirrors the row without resizing anything.
    const direction = new MutationObserver(place)
    direction.observe(document.documentElement, { attributes: true, attributeFilter: ['dir'] })
    return () => {
      observer.disconnect()
      direction.disconnect()
    }
  }, [active])
  return { box, marker }
}

export function Segmented<T extends string>({ options, value, onChange, dark }: { options: { value: T; label: string }[]; value: T; onChange: (v: T) => void; dark?: boolean }) {
  const { box, marker } = useSlidingMarker(value + options.map((o) => o.label).join())
  return (
    <div ref={box} className={`relative inline-flex max-w-full overflow-x-auto rounded-2xl p-1 ${dark ? 'bg-white/10' : 'border border-slate-200 bg-white'}`}>
      <span ref={marker} aria-hidden="true" className={`slide absolute rounded-xl ${dark ? 'bg-white' : 'bg-brand-600'}`} />
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          data-active={value === o.value}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`relative shrink-0 whitespace-nowrap rounded-xl px-4 py-2 text-sm font-medium transition-colors duration-200 ${
            value === o.value ? (dark ? 'text-brand-900' : 'text-white') : dark ? 'text-brand-100 hover:text-white' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Units in stock, with a lamp: green, orange when few are left, red when none. */
export function StockLevel({ quantity }: { quantity: number }) {
  const lamp = quantity <= 0 ? 'bg-rose-500' : quantity <= 5 ? 'bg-amber-500' : 'bg-emerald-500'
  return (
    <span className="inline-flex items-center gap-2 text-sm font-semibold tabular-nums text-slate-900">
      <span aria-hidden="true" className={`h-2 w-2 rounded-full ${lamp}`} />
      {quantity}
    </span>
  )
}

export function EmptyState({ message }: { message: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-slate-400">
      <svg className="h-12 w-12 mb-3 text-slate-300" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" />
      </svg>
      <p className="text-sm">{message}</p>
    </div>
  )
}

export function StatusBadge({ status, t }: { status: string; t: (k: string) => string }) {
  const styles: Record<string, string> = {
    PAID: 'bg-emerald-100 text-emerald-700',
    PARTIALLY_PAID: 'bg-amber-100 text-amber-700',
    UNPAID: 'bg-rose-100 text-rose-700',
    COMPLETED: 'bg-brand-100 text-brand-700',
  }
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${styles[status] || 'bg-slate-100 text-slate-600'}`}>
      {t({ PAID: 'paid', PARTIALLY_PAID: 'partiallyPaid', UNPAID: 'unpaid' }[status] ?? status)}
    </span>
  )
}

export function Pagination({
  page,
  totalPages,
  onPage,
}: {
  page: number
  totalPages: number
  onPage: (p: number) => void
}) {
  const { t } = useI18n()
  if (totalPages <= 1) return null
  return (
    <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3">
      <button
        onClick={() => onPage(page - 1)}
        disabled={page <= 1}
        className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-40 transition"
      >
        {t('previous')}
      </button>
      <span className="text-sm text-slate-500">
        {t('page')} {page} / {totalPages}
      </span>
      <button
        onClick={() => onPage(page + 1)}
        disabled={page >= totalPages}
        className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-40 transition"
      >
        {t('next')}
      </button>
    </div>
  )
}

export function SearchInput({
  value,
  onChange,
  placeholder,
}: {
  value: string
  onChange: (v: string) => void
  placeholder: string
}) {
  return (
    <div className="relative flex-1 min-w-[180px]">
      <svg className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 10a7 7 0 11-14 0 7 7 0 0114 0z" />
      </svg>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full rounded-xl border border-slate-200 bg-white py-2.5 ps-9 pe-3 text-sm text-slate-700 placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-100 outline-none transition"
      />
    </div>
  )
}

export function Input({
  label,
  type = 'text',
  value,
  onChange,
  placeholder,
  step,
  min,
  max,
  required,
  disabled,
  hint,
  dir,
}: {
  label?: string
  type?: string
  value?: string | number
  onChange?: (v: string) => void
  placeholder?: string
  step?: string
  min?: string
  max?: number
  required?: boolean
  disabled?: boolean
  hint?: string
  dir?: string
}) {
  return (
    <div>
      {label && (
        <label className="mb-1.5 block text-sm font-medium text-slate-700">{label}</label>
      )}
      <input
        type={type}
        value={value}
        step={step}
        min={min}
        max={max}
        required={required}
        disabled={disabled}
        dir={dir}
        placeholder={placeholder}
        onChange={(e) => onChange?.(e.target.value)}
        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-100 outline-none disabled:bg-slate-50 disabled:text-slate-500 transition"
      />
      {hint && <p className="mt-1 text-xs text-slate-400">{hint}</p>}
    </div>
  )
}

export function Select({
  label,
  value,
  onChange,
  children,
  disabled,
}: {
  label?: string
  value: string | number
  onChange: (v: string) => void
  children: React.ReactNode
  disabled?: boolean
}) {
  return (
    <div>
      {label && (
        <label className="mb-1.5 block text-sm font-medium text-slate-700">{label}</label>
      )}
      <select
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 focus:border-brand-500 focus:ring-2 focus:ring-brand-100 outline-none disabled:bg-slate-50 transition"
      >
        {children}
      </select>
    </div>
  )
}

export type PickerProduct = {
  id: string
  name: string
  sku: string
  brand?: string | null
  quantity?: number
  warehouseQuantity?: number
}

export function ProductPicker({
  products,
  value,
  onSelect,
  label,
}: {
  products: PickerProduct[]
  value: string
  onSelect: (id: string) => void
  label: string
}) {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const selected = products.find((p) => p.id === value)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = q
      ? products.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            p.sku.toLowerCase().includes(q) ||
            (p.brand || '').toLowerCase().includes(q)
        )
      : products
    return list.slice(0, 30)
  }, [products, query])

  return (
    <div className="relative">
      <label className="mb-1.5 block text-sm font-medium text-slate-700">{label}</label>
      <input
        value={selected && !query ? `${selected.name} (${selected.sku})` : query}
        onChange={(e) => {
          setQuery(e.target.value)
          if (value) onSelect('')
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder={t('searchByNameSku')}
        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-100 outline-none transition"
      />
      {open && (
        <div className="absolute z-20 mt-1 max-h-56 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
          {filtered.length === 0 ? (
            <p className="px-3 py-2 text-sm text-slate-400">{t('noProducts')}</p>
          ) : (
            filtered.map((p) => (
              <button
                key={p.id}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault()
                  onSelect(p.id)
                  setQuery('')
                  setOpen(false)
                }}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-start text-sm transition hover:bg-slate-50"
              >
                <span className="min-w-0 truncate text-slate-800">
                  {p.name}
                  <span className="text-slate-400"> ({p.sku})</span>
                </span>
                {typeof p.quantity === 'number' && (
                  <span className="shrink-0 text-xs text-slate-500">
                    {typeof p.warehouseQuantity === 'number'
                      ? `${t('stores')}: ${p.quantity} · ${t('warehouse')}: ${p.warehouseQuantity}`
                      : `${t('currentStock')}: ${p.quantity}`}
                  </span>
                )}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  )
}

export function Button({
  children,
  onClick,
  variant = 'primary',
  type = 'button',
  disabled,
  className = '',
  loading,
}: {
  children: React.ReactNode
  onClick?: () => void
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost'
  type?: 'button' | 'submit'
  disabled?: boolean
  className?: string
  loading?: boolean
}) {
  const styles = {
    primary: 'bg-brand-600 text-white hover:bg-brand-700 shadow-sm',
    secondary: 'border border-slate-200 text-slate-700 hover:bg-slate-50 bg-white',
    danger: 'bg-rose-600 text-white hover:bg-rose-700 shadow-sm',
    ghost: 'text-slate-600 hover:bg-slate-100',
  }
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition duration-150 active:scale-[.97] disabled:opacity-50 disabled:active:scale-100 ${styles[variant]} ${className}`}
    >
      {loading && <Spinner className="h-4 w-4" />}
      {children}
    </button>
  )
}
