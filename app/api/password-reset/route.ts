import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { apiHandler } from '@/lib/api-handler'
import { clientIp } from '@/lib/mcp/audit'
import { requestReset, resetPassword } from '@/lib/password-reset'
import { ApiError } from '@/lib/permissions'

const email = z.string().min(3).max(200)
const schema = z.union([
  z.object({ email, code: z.string().min(1).max(40), password: z.string().min(1).max(200) }),
  z.object({ email }).strict(),
])

// Public: { email } prepares a code, { email, code, password } uses it.
export const POST = apiHandler(async function POST(request: NextRequest) {
  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) throw new ApiError(400, 'Remplissez tous les champs')
  if ('code' in parsed.data) await resetPassword(parsed.data, clientIp(request))
  else await requestReset(parsed.data.email, clientIp(request))
  return NextResponse.json({ ok: true })
})
