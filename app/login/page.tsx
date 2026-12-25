'use client'

import { useState } from 'react'
import { signIn } from 'next-auth/react'
import { useRouter } from 'next/navigation'
import { Spinner } from '@/components/ui'

// Where to go after the login. Only pages of this site: anything else goes to the dashboard.
function destination() {
  const url = new URLSearchParams(window.location.search).get('callbackUrl')
  if (!url || !URL.canParse(url, window.location.origin)) return '/dashboard'
  const target = new URL(url, window.location.origin)
  return target.origin === window.location.origin ? target.href : '/dashboard'
}

const ERRORS: Record<string, string> = {
  TOO_MANY_ATTEMPTS: 'Trop de tentatives. Réessayez dans quelques minutes.',
  UNAVAILABLE: 'L’application n’arrive pas à joindre la base de données. Votre mot de passe n’est pas en cause.',
  PASSWORD_PUBLISHED: 'Ce mot de passe n’est plus accepté car il a été rendu public. Utilisez « Mot de passe oublié » pour le changer.',
}

const INPUT = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 outline-none transition'
const BUTTON = 'flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-60 transition'

function ResetForm({ initialEmail, onDone, onBack }: { initialEmail: string; onDone: (email: string) => void; onBack: () => void }) {
  const [email, setEmail] = useState(initialEmail)
  const [asked, setAsked] = useState(false)
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    if (asked && password !== again) return setError('Les deux mots de passe sont différents')
    setLoading(true)
    const res = await fetch('/api/password-reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(asked ? { email, code, password } : { email }),
    }).catch(() => null)
    const data = await res?.json().catch(() => null)
    setLoading(false)
    if (!res?.ok) return setError(res && res.status < 500 && data?.error ? data.error : ERRORS.UNAVAILABLE)
    if (asked) onDone(email)
    else setAsked(true)
  }

  return (
    <form onSubmit={handleSubmit} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <h2 className="mb-4 text-base font-semibold text-slate-900">Mot de passe oublié</h2>
      {error && <div role="alert" className="mb-4 rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>}
      <div className="space-y-4">
        {asked ? (
          <>
            <p className="rounded-xl bg-indigo-50 px-4 py-3 text-sm text-indigo-900">
              Si ce compte existe, son code est dans la base de données : collection <strong>PasswordReset</strong>, champ <strong>code</strong>. Il n’est pas envoyé par email et reste valable 30 minutes.
            </p>
            <label className="block text-sm font-medium text-slate-700">
              Code
              <input value={code} onChange={(e) => setCode(e.target.value)} required autoFocus autoComplete="one-time-code" placeholder="XXXX-XXXX-XXXX" className={`mt-1.5 ${INPUT}`} />
            </label>
            <label className="block text-sm font-medium text-slate-700">
              Nouveau mot de passe (10 caractères minimum)
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" className={`mt-1.5 ${INPUT}`} />
            </label>
            <label className="block text-sm font-medium text-slate-700">
              Répétez le mot de passe
              <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} required autoComplete="new-password" className={`mt-1.5 ${INPUT}`} />
            </label>
          </>
        ) : (
          <label className="block text-sm font-medium text-slate-700">
            Email
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus className={`mt-1.5 ${INPUT}`} />
          </label>
        )}
        <button type="submit" disabled={loading} className={BUTTON}>
          {loading && <Spinner className="h-4 w-4" />}
          {asked ? 'Changer le mot de passe' : 'Créer un code'}
        </button>
        <button type="button" onClick={onBack} className="w-full text-center text-sm font-medium text-indigo-600 hover:underline">Retour à la connexion</button>
      </div>
    </form>
  )
}

export default function LoginPage() {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [notice, setNotice] = useState('')

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setNotice('')
    setLoading(true)
    const res = await signIn('credentials', {
      email,
      password,
      redirect: false,
    })
    setLoading(false)
    if (res?.error) {
      setError(ERRORS[res.error] ?? 'Email ou mot de passe invalide')
      return
    }
    router.push(destination())
    router.refresh()
  }

  return (
    <div dir="ltr" className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-600 text-white shadow-lg shadow-indigo-200">
            <svg className="h-7 w-7" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
            </svg>
          </div>
          <h1 className="mt-4 text-2xl font-bold text-slate-900">Gestion de Stock</h1>
          <p className="mt-1 text-sm text-slate-500">Stock &amp; credit management system</p>
        </div>

        {resetting ? (
          <ResetForm
            initialEmail={email}
            onBack={() => setResetting(false)}
            onDone={(changed) => {
              setEmail(changed)
              setPassword('')
              setError('')
              setNotice('Mot de passe changé. Connectez-vous avec le nouveau.')
              setResetting(false)
            }}
          />
        ) : (
        <form onSubmit={handleSubmit} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          {notice && <div role="status" className="mb-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</div>}
          {error && (
            <div className="mb-4 rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">
              {error}
            </div>
          )}
          <div className="space-y-4">
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-700">Email</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoFocus
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 outline-none transition"
                placeholder="admin@example.com"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-700">Mot de passe</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 outline-none transition"
                placeholder="••••••••"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-60 transition"
            >
              {loading && <Spinner className="h-4 w-4" />}
              Se connecter
            </button>
            <button type="button" onClick={() => setResetting(true)} className="w-full text-center text-sm font-medium text-indigo-600 hover:underline">Mot de passe oublié ?</button>
          </div>
        </form>
        )}

        <p className="mt-6 text-center text-xs text-slate-400">
          Stock Management System &copy; {new Date().getFullYear()}
        </p>
      </div>
    </div>
  )
}
