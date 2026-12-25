import { NextAuthOptions } from 'next-auth'
import { getServerSession } from 'next-auth/next'
import CredentialsProvider from 'next-auth/providers/credentials'
import { LoginBlocked, checkLogin } from '@/lib/login'

export const authOptions: NextAuthOptions = {
  providers: [
    CredentialsProvider({
      name: 'Credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials, req) {
        const forwarded = req?.headers?.['x-forwarded-for']
        const ip = typeof forwarded === 'string' ? forwarded.split(',')[0].trim().slice(0, 60) : null
        try {
          return await checkLogin(credentials?.email, credentials?.password, ip)
        } catch (err) {
          if (err instanceof LoginBlocked) throw err
          // Otherwise the database error would be shown in the address, or look like a wrong password.
          console.error('[auth]', err)
          throw new LoginBlocked('UNAVAILABLE')
        }
      },
    }),
  ],
  session: { strategy: 'jwt', maxAge: 60 * 60 * 24 * 7 },
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        const u = user as unknown as { id: string; role: string; name: string }
        token.id = u.id
        token.role = u.role
        token.name = u.name
      }
      return token
    },
    async session({ session, token }) {
      if (session.user) {
        ;(session.user as unknown as { id: string; role: string }).id = token.id as string
        ;(session.user as unknown as { id: string; role: string }).role = token.role as string
      }
      return session
    },
  },
  pages: {
    signIn: '/login',
  },
}

export function getSession() {
  return getServerSession(authOptions)
}
