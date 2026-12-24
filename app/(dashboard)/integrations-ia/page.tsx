import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import type { SessionUser } from '@/lib/permissions'
import AiIntegrationsManager from '@/components/ai-integrations-manager'

export const metadata = { title: 'Intégrations IA' }

export default async function AiIntegrationsPage() {
  const user = (await getSession())?.user as SessionUser | undefined
  if (user?.role !== 'ADMIN') redirect('/dashboard')
  return <AiIntegrationsManager />
}
