import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { apiHandler } from '@/lib/api-handler'
import { clientIp } from '@/lib/mcp/audit'
import { ApiError } from '@/lib/permissions'
import { ACCESS_COOKIE, ACCESS_SECONDS, openWithCode } from '@/lib/product-page-code'

const schema = z.object({ code: z.string().min(1).max(20) })

// Opens the /product page on this device: POST { code }
export const POST = apiHandler(async function POST(request: NextRequest) {
  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) throw new ApiError(400, 'Code required')
  const token = await openWithCode(parsed.data.code, clientIp(request))
  const res = NextResponse.json({ ok: true })
  res.cookies.set(ACCESS_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: request.nextUrl.protocol === 'https:', path: '/api/public/products', maxAge: ACCESS_SECONDS })
  return res
})
