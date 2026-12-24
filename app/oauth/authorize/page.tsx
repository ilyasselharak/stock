import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import type { SessionUser } from '@/lib/permissions'
import { AUTHORIZE_KEYS, checkAuthorizeRequest, offeredScopes, signConsent, type AuthorizeParams } from '@/lib/mcp/consent'
import { SCOPE_LABELS, SENSITIVE_SCOPES, WRITE_SCOPES } from '@/lib/mcp/scopes'

// Not 'no-referrer': browsers would then send "Origin: null" with the form, which the consent route rejects.
export const metadata = { title: 'Autoriser une application', referrer: 'same-origin' as const }

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">{children}</div>
    </div>
  )
}

function Notice({ title, message }: { title: string; message: string }) {
  return (
    <Shell>
      <h1 className="text-lg font-bold text-slate-900">{title}</h1>
      <p className="mt-2 text-sm text-slate-600">{message}</p>
    </Shell>
  )
}

export default async function AuthorizePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams
  if (AUTHORIZE_KEYS.some((k) => Array.isArray(query[k]))) return <Notice title="Demande invalide" message="Un paramètre est répété." />
  const params = Object.fromEntries(AUTHORIZE_KEYS.map((k) => [k, (query[k] as string) ?? ''])) as AuthorizeParams

  const session = await getSession()
  const user = session?.user as SessionUser | undefined
  if (!user?.id) {
    redirect(`/login?callbackUrl=${encodeURIComponent(`/oauth/authorize?${new URLSearchParams(params)}`)}`)
  }

  const check = await checkAuthorizeRequest(params)
  if (check.kind === 'page-error') return <Notice title="Connexion impossible" message={check.message} />
  if (check.kind === 'redirect') redirect(check.url)

  const access = await offeredScopes(user.id, check.requested)
  if (!access || !access.offered.length) {
    return (
      <Notice
        title="Accès non autorisé"
        message={`Le compte ${user.email} n’a pas le droit de connecter un assistant IA. Un administrateur peut l’autoriser dans « Intégrations IA ».`}
      />
    )
  }

  return (
    <Shell>
      <h1 className="text-lg font-bold text-slate-900">
        <span dir="auto">{check.client.name}</span> demande l’accès au stock
      </h1>
      <p className="mt-1 text-sm text-slate-500">
        Compte : <span className="font-medium text-slate-700" dir="ltr">{access.user.email}</span>
        <br />
        Retour vers : <span className="font-medium text-slate-700" dir="ltr">{new URL(params.redirect_uri).host}</span>
      </p>
      {check.loopback && (
        <p className="mt-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Cette application tourne sur votre ordinateur et son identité ne peut pas être vérifiée. Continuez seulement si vous venez de la lancer vous-même.
        </p>
      )}
      <form action="/api/oauth/consent" method="post" className="mt-5">
        {AUTHORIZE_KEYS.map((k) => (
          <input key={k} type="hidden" name={k} value={params[k]} />
        ))}
        <input type="hidden" name="consent" value={signConsent(user.id, params)} />
        <fieldset>
          <legend className="text-sm font-semibold text-slate-700">Cochez ce que l’assistant pourra faire</legend>
          <div className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200">
            {access.offered.map((s) => (
              <label key={s} className="flex cursor-pointer items-center gap-3 px-4 py-3 text-sm text-slate-700 hover:bg-slate-50">
                <input type="checkbox" name="scopes" value={s} defaultChecked={access.preselected.includes(s)} className="h-4 w-4 rounded border-slate-300 text-indigo-600" />
                <span className="flex-1">{SCOPE_LABELS[s].fr}</span>
                {WRITE_SCOPES.includes(s) && <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-medium text-rose-700">Modifie</span>}
                {SENSITIVE_SCOPES.includes(s) && <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-700">Sensible</span>}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="mt-6 grid grid-cols-2 gap-3">
          <button type="submit" name="decision" value="deny" className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50">
            Refuser
          </button>
          <button type="submit" name="decision" value="allow" className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-700">
            Autoriser
          </button>
        </div>
      </form>
    </Shell>
  )
}
