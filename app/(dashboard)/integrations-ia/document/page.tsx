import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import type { SessionUser } from '@/lib/permissions'
import InvoiceUpload from '@/components/invoice-upload'

export const metadata = { title: 'Joindre une facture' }

export default async function InvoiceDocumentPage({ searchParams }: { searchParams: Promise<{ preview?: string | string[] }> }) {
  const user = (await getSession())?.user as SessionUser | undefined
  if (user?.role !== 'ADMIN') redirect('/dashboard')
  const { preview } = await searchParams
  return <InvoiceUpload previewId={typeof preview === 'string' ? preview : ''} />
}
