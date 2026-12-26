import { NextResponse, type NextRequest } from 'next/server'

// /api/stock/sync checks its own auth (admin session or CRON_SECRET) so the scheduler can reach it
// /api/public/stock-* check their own auth (STOCK_SHARE_KEY) so other apps can read stock levels
// /product needs no account; its data asks for the shop's code (exact match: /products needs a login)
// /api/mcp and /api/oauth/* check their own tokens; /oauth/authorize redirects to the login itself
// (keeping the request to come back to); /.well-known/oauth-* is public discovery metadata
// /api/password-reset is for people who cannot sign in; it needs a code read in the database
const publicPaths = ['/login', '/api/password-reset', '/api/auth', '/api/stock/sync', '/api/public/', '/api/oauth/', '/oauth/authorize', '/.well-known/oauth-']

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl
  const sessionToken = request.cookies.get('next-auth.session-token')
    || request.cookies.get('__Secure-next-auth.session-token')

  const isPublic = pathname === '/api/mcp' || pathname === '/product' || publicPaths.some((p) => pathname.startsWith(p))
  const isApi = pathname.startsWith('/api')

  // Public routes (login + auth endpoints) pass through
  if (isPublic) {
    return NextResponse.next()
  }

  // Not logged in -> redirect to login
  if (!sessionToken) {
    if (isApi) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const loginUrl = new URL('/login', request.url)
    return NextResponse.redirect(loginUrl)
  }

  return NextResponse.next()
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)'],
}
