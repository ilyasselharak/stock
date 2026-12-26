'use client'

import { useState } from 'react'
import { signIn } from 'next-auth/react'
import { useRouter } from 'next/navigation'
import { Logo } from '@/components/logo'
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

const INPUT = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-100 outline-none transition'
const BUTTON = 'flex w-full items-center justify-center gap-2 rounded-xl bg-brand-600 px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-brand-700 disabled:opacity-60 transition'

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
    <form onSubmit={handleSubmit} className="rounded-3xl border border-slate-200 bg-white p-6 sm:p-8">
      <h2 className="mb-4 text-base font-semibold text-slate-900">Mot de passe oublié</h2>
      {error && <div role="alert" className="mb-4 rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>}
      <div className="space-y-4">
        {asked ? (
          <>
            <p className="rounded-xl bg-brand-50 px-4 py-3 text-sm text-brand-900">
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
        <button type="button" onClick={onBack} className="w-full text-center text-sm font-medium text-brand-600 hover:underline">Retour à la connexion</button>
      </div>
    </form>
  )
}

/** Boxes on the warehouse shelves; one goes to the shop, again and again. */
function StockScene() {
  const shelf = (x: number, full: number[]) => (
    <g>
      {[0, 1, 2].map((r) => <path key={r} d={`M${x} ${132 + r * 64}h150`} stroke="var(--color-brand-500)" strokeWidth="4" strokeLinecap="round" />)}
      {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => full.includes(i) && (
        <rect key={i} x={x + 6 + (i % 3) * 48} y={88 + Math.floor(i / 3) * 64} width="42" height="42" rx="8" fill={i % 2 ? 'var(--color-brand-600)' : 'var(--color-brand-500)'} />
      ))}
    </g>
  )
  return (
    <svg viewBox="0 0 520 300" className="w-full max-w-2xl self-center" role="img" aria-label="Un carton passe de l’entrepôt au magasin">
      {shelf(20, [0, 1, 3, 4, 5, 6, 7, 8])}
      {shelf(350, [3, 6, 7, 8])}
      <rect className="travel" style={{ '--far': '282px', '--down': '64px' } as React.CSSProperties} x="122" y="88" width="42" height="42" rx="8" fill="var(--color-lamp)" />
      <text x="20" y="292" fill="var(--color-brand-200)" fontSize="15">Entrepôt</text>
      <text x="350" y="292" fill="var(--color-brand-200)" fontSize="15">Magasins</text>
    </svg>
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
    <div dir="ltr" className="grid min-h-screen flex-1 lg:grid-cols-[1.1fr_1fr]">
      <div className="hidden flex-col justify-between bg-brand-900 p-12 text-white lg:flex">
        <div className="flex items-center gap-3"><Logo className="h-9 w-9" /><span className="font-semibold">Gestion de Stock</span></div>
        <StockScene />
        <p className="max-w-md text-2xl font-medium leading-snug">Vos magasins, votre entrepôt et vos crédits au même endroit.</p>
      </div>
      <div className="flex items-center justify-center p-4 py-10">
      <div className="page-enter w-full max-w-md">
        <div className="mb-8">
          <Logo className="h-12 w-12 text-brand-700 lg:hidden" />
          <h1 className="mt-4 text-3xl font-semibold tracking-tight text-slate-900">Connexion</h1>
          <p className="mt-1 text-sm text-slate-500">Gestion de stock et crédit client</p>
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
        <form onSubmit={handleSubmit} className="rounded-3xl border border-slate-200 bg-white p-6 sm:p-8">
          {notice && <div role="status" className="mb-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</div>}
          {error && (
            <div role="alert" className="shake mb-4 rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">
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
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-100 outline-none transition"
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
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-100 outline-none transition"
                placeholder="••••••••"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-brand-600 px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-brand-700 disabled:opacity-60 transition"
            >
              {loading && <Spinner className="h-4 w-4" />}
              Se connecter
            </button>
            <button type="button" onClick={() => setResetting(true)} className="w-full text-center text-sm font-medium text-brand-600 hover:underline">Mot de passe oublié ?</button>
          </div>
        </form>
        )}

      </div>
      </div>
    </div>
  )
}
