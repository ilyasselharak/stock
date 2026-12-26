import SettingsManager from '@/components/settings-manager'

import { getSession } from '@/lib/auth'

export const metadata = { title: 'Settings' }

export default async function SettingsPage() {
  const session = await getSession()
  const role = (session?.user as { role?: string } | undefined)?.role
  return <SettingsManager isAdmin={role === 'ADMIN'} />
}