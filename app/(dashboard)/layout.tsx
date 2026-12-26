import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import type { SessionUser } from '@/lib/permissions'
import { Sidebar } from '@/components/sidebar'
import { MobileNav } from '@/components/mobile-nav'

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const session = await getSession()
  if (!session) {
    redirect('/login')
  }
  const user = session.user as SessionUser

  return (
    <div className="min-h-screen">
      {/* Desktop sidebar */}
      <aside className="no-print fixed inset-y-3 start-3 z-40 hidden w-64 overflow-hidden rounded-3xl bg-brand-900 lg:block">
        <Sidebar role={user.role} name={user.name} />
      </aside>

      {/* Mobile topbar */}
      <MobileNav role={user.role} name={user.name} />

      <main className="lg:ps-[17.5rem]">
        <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8 pb-28 lg:pb-10">
          {children}
        </div>
      </main>
    </div>
  )
}