'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useI18n } from '@/lib/i18n'
import { signOut } from 'next-auth/react'
import { Logo } from '@/components/logo'
import { useSlidingMarker } from '@/components/ui'

export const navItems = [
  { key: 'dashboard', href: '/dashboard', icon: 'M3 12l9-9 9 9M5 10v10a1 1 0 001 1h3a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1h3a1 1 0 001-1V10' },
  { key: 'products', href: '/products', icon: 'M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4' },
  { key: 'stock', href: '/stock', icon: 'M8 7h8m-8 5h8m-8 5h5M5 3h14a2 2 0 012 2v14a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2z' },
  { key: 'inventory', href: '/inventory', icon: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01' },
  { key: 'sales', href: '/sales', icon: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4' },
  { key: 'creditCustomers', href: '/customers', icon: 'M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z' },
  { key: 'payments', href: '/payments', icon: 'M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z' },
  { key: 'reports', href: '/reports', icon: 'M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z' },
  { key: 'users', href: '/users', icon: 'M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z' },
  { key: 'aiIntegrations', href: '/integrations-ia', icon: 'M13 10V3L4 14h7v7l9-11h-7z' },
  { key: 'settings', href: '/settings', icon: 'M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z' },
]

export function Sidebar({
  role,
  name,
  onNavigate,
}: {
  role: string
  name: string
  onNavigate?: () => void
}) {
  const { t, lang, setLang } = useI18n()
  const pathname = usePathname()
  const isAdmin = role === 'ADMIN'
  const { box, marker } = useSlidingMarker(pathname + lang)

  const items = navItems.filter(
    (item) => (item.key !== 'users' && item.key !== 'aiIntegrations') || isAdmin
  )

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 px-5 py-6 text-white">
        <Logo className="h-9 w-9 shrink-0" />
        <div className="min-w-0">
          <p className="text-sm font-semibold">{t('appName')}</p>
          <p className="truncate text-xs text-brand-200">{t('tagline')}</p>
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 pb-4">
        <div ref={box} className="relative space-y-1">
          {/* The lamp slides to the page that is open. */}
          <span ref={marker} aria-hidden="true" className="slide absolute rounded-xl bg-white/10">
            <span className="lamp absolute inset-y-2.5 start-0 w-1 rounded-full bg-lamp" />
          </span>
          {items.map((item) => {
            const active = pathname.startsWith(item.href)
            return (
              <Link
                key={item.key}
                href={item.href}
                onClick={onNavigate}
                data-active={active}
                aria-current={active ? 'page' : undefined}
                className={`group relative flex items-center gap-3 rounded-xl px-4 py-2.5 text-sm font-medium transition-colors ${active ? 'text-white' : 'text-brand-200 hover:text-white'}`}
              >
                <svg className="h-5 w-5 shrink-0 transition-transform duration-300 group-hover:scale-110" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d={item.icon} />
                </svg>
                {t(item.key)}
              </Link>
            )
          })}
        </div>
      </nav>

      <div className="border-t border-white/10 p-3">
        <div className="flex items-center gap-3 px-3 py-2">
          <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-600 text-sm font-semibold text-white">{name.trim().charAt(0).toUpperCase()}</span>
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium text-white" dir="auto">{name}</span>
            <span className="block text-xs text-brand-200">{isAdmin ? 'Admin' : 'Staff'}</span>
          </span>
        </div>
        <div className="mt-1 grid grid-cols-2 gap-1">
          <button onClick={() => setLang(lang === 'fr' ? 'ar' : 'fr')} className="rounded-xl px-2 py-2 text-sm font-medium text-brand-200 transition hover:bg-white/10 hover:text-white">
            {lang === 'fr' ? 'العربية' : 'Français'}
          </button>
          <button onClick={() => signOut({ callbackUrl: '/login' })} className="rounded-xl px-2 py-2 text-sm font-medium text-brand-200 transition hover:bg-white/10 hover:text-white">
            {t('logout')}
          </button>
        </div>
      </div>
    </div>
  )
}
