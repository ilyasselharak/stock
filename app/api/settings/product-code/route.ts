import { NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-handler'
import { requireAdmin } from '@/lib/permissions'
import { currentCode, replaceCode } from '@/lib/product-page-code'

export const GET = apiHandler(async function GET() {
  await requireAdmin()
  return NextResponse.json({ code: (await currentCode())?.code ?? null })
})

// Creates the code, or replaces it.
export const POST = apiHandler(async function POST() {
  await requireAdmin()
  return NextResponse.json({ code: await replaceCode() })
})
