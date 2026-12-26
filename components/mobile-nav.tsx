'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Logo } from '@/components/logo'
import { Sidebar, navItems } from '@/components/sidebar'
import { useSlidingMarker } from '@/components/ui'
import { useI18n } from '@/lib/i18n'

// Within reach of the thumb. Everything else is in the menu.
const TABS = ['dashboard', 'products', 'stock', 'sales']

export function MobileNav({ role, name }: { role: string; name: string }) {
  const { t, lang } = useI18n()
  const pathname = usePathname()
  const [open, setOpen] = useState(false)
  const { box, marker } = useSlidingMarker(pathname + lang)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  const tab = 'relative flex min-w-0 flex-1 flex-col items-center gap-1 rounded-2xl px-1 py-2 text-[11px] font-medium transition-colors'
  return (
    <div className="no-print lg:hidden">
      <div className="flex items-center gap-2.5 px-4 pt-4 text-brand-700 sm:px-6">
        <Logo className="h-8 w-8" />
        <span className="text-sm font-semibold text-slate-900">{t('appName')}</span>
      </div>

      <nav aria-label={t('appName')} className="fixed inset-x-3 bottom-3 z-40 rounded-3xl bg-brand-900 p-1.5 shadow-lg shadow-brand-950/25">
        <div ref={box} className="relative flex">
          <span ref={marker} aria-hidden="true" className="slide absolute rounded-2xl bg-white/10">
            <span className="lamp absolute inset-x-6 top-0 h-0.5 rounded-full bg-lamp" />
          </span>
          {navItems.filter((i) => TABS.includes(i.key)).map((item) => {
            const active = pathname.startsWith(item.href)
            return (
              <Link key={item.key} href={item.href} data-active={active} aria-current={active ? 'page' : undefined} className={`${tab} ${active ? 'text-white' : 'text-brand-200'}`}>
                <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d={item.icon} />
                </svg>
                <span className="max-w-full truncate">{t(item.key === 'dashboard' ? 'home' : item.key)}</span>
              </Link>
            )
          })}
          <button type="button" onClick={() => setOpen(true)} aria-expanded={open} className={`${tab} text-brand-200`}>
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 7h16M4 12h16M4 17h16" />
            </svg>
            {t('menu')}
          </button>
        </div>
      </nav>

      <div className={`fixed inset-0 z-50 transition-[visibility] duration-300 ${open ? 'visible' : 'invisible'}`} inert={!open}>
        <div className={`absolute inset-0 bg-brand-950/50 backdrop-blur-sm transition-opacity duration-300 ${open ? 'opacity-100' : 'opacity-0'}`} onClick={() => setOpen(false)} />
        <div className={`absolute inset-y-0 end-0 w-72 max-w-[85%] rounded-s-3xl bg-brand-900 transition-transform duration-300 ease-out ${open ? '' : 'ltr:translate-x-full rtl:-translate-x-full'}`}>
          <Sidebar role={role} name={name} onNavigate={() => setOpen(false)} />
        </div>
      </div>
    </div>
  )
}
