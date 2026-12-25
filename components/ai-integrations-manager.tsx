'use client'

import { useCallback, useEffect, useState } from 'react'
import { signOut } from 'next-auth/react'
import { useI18n } from '@/lib/i18n'
import { useToast } from '@/components/toast'
import { Button, EmptyState, LoadingScreen, Modal, Pagination, Select } from '@/components/ui'
import { PageHeader } from '@/components/page-header'
import { InvoicesTab } from '@/components/ai-invoices'
import { DEFAULT_SCOPES, SCOPES, SCOPE_LABELS, SENSITIVE_SCOPES, WRITE_SCOPES, type Scope } from '@/lib/mcp/scopes'

type Settings = {
  enabled: boolean
  requireDashboardApproval: boolean
  costMethod: string
  costBasis: string
  priceAlertPercent: number
}
type AiUser = { id: string; name: string; email: string; role: 'ADMIN' | 'STAFF'; active: boolean; scopes: Scope[] | null }
type Grant = { id: string; clientName: string; clientId: string; userName: string | null; scopes: Scope[]; createdAt: string; lastUsedAt: string | null; revokedAt: string | null }
type PreviewProduct = { name: string; sku: string; quantity?: number; currentStock: number; projectedStock: number; previousPrice?: number | null; newPrice?: number; place?: string; words?: string }
type DueRow = { dueDate: string; amount: number }
type Preview = {
  id: string
  kind: string
  title: string
  userName: string | null
  documentId: string | null
  approvedAt: string | null
  expiresAt: string
  summary: { totalTTC?: number; reason?: string; note?: string; amounts?: Record<string, number>; warnings?: string[]; products?: PreviewProduct[]; fields?: Record<string, string | null>; codes?: { name: string; field: string; before: string | null; after: string | null }[]; similar?: string[]; schedule?: DueRow[]; scheduleBefore?: DueRow[] }
}
type Overview = {
  endpoint: string
  toolCount: number
  settings: Settings
  users: AiUser[]
  grants: Grant[]
  previews: Preview[]
  last24h: { calls: number; failures: number }
}
type Log = { id: string; category: string; action: string; status: 'OK' | 'DENIED' | 'ERROR'; userName: string | null; clientName: string | null; details: unknown; error: string | null; date: string }
type Check = { key: string; ok: boolean; detail?: string }

const TABS = ['aiOverview', 'aiPermissions', 'aiApps', 'aiApprovals', 'aiInvoices', 'aiJournal'] as const
const LOG_FILTERS = ['all', 'changes', 'connections', 'failures'] as const
const CARD = 'rounded-2xl border border-slate-200 bg-white p-5'
const BADGE = 'inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium'

export default function AiIntegrationsManager() {
  const { t } = useI18n()
  const { toast } = useToast()
  const [tab, setTab] = useState<(typeof TABS)[number]>('aiOverview')
  const [data, setData] = useState<Overview | null>(null)
  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/integrations/ai')
      if (res.status === 401) { signOut(); return }
      if (!res.ok) throw new Error()
      setData(await res.json())
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [])

  useEffect(() => { load() }, [load])

  // Link given by the assistant: /integrations-ia?tab=approvals
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('tab') === 'approvals') setTab('aiApprovals')
  }, [])

  /** Sends a change, says what went wrong if it failed, then refreshes the page. */
  const send = useCallback(async (path: string, method: string, body?: object) => {
    try {
      const res = await fetch(`/api/integrations/ai${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      })
      const result = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast(result.error || t('aiError'), 'error')
        return false
      }
      toast(t('aiSaved'))
      return true
    } catch {
      toast(t('aiError'), 'error')
      return false
    } finally {
      load()
    }
  }, [load, t, toast])

  return (
    <div>
      <PageHeader title={t('aiIntegrations')} subtitle={t('aiSubtitle')} />
      {!data ? (
        failed ? (
          <div className={CARD}>
            <p className="text-sm text-rose-700">{t('aiError')}</p>
            <Button variant="secondary" className="mt-3" onClick={load}>{t('aiRetry')}</Button>
          </div>
        ) : (
          <LoadingScreen />
        )
      ) : (
        <>
          <div className="mb-4 flex gap-1 overflow-x-auto border-b border-slate-200" role="tablist">
            {TABS.map((k) => (
              <button
                key={k}
                role="tab"
                aria-selected={tab === k}
                onClick={() => setTab(k)}
                className={`shrink-0 border-b-2 px-4 py-2.5 text-sm font-medium transition ${tab === k ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
              >
                {t(k)}
                {k === 'aiApprovals' && data.previews.length > 0 && <span className={`${BADGE} ms-2 bg-amber-100 text-amber-700`}>{data.previews.length}</span>}
              </button>
            ))}
          </div>
          {tab === 'aiOverview' && <OverviewTab data={data} send={send} />}
          {tab === 'aiPermissions' && <PermissionsTab users={data.users} send={send} />}
          {tab === 'aiApps' && <AppsTab grants={data.grants} send={send} />}
          {tab === 'aiApprovals' && <ApprovalsTab previews={data.previews} settings={data.settings} send={send} />}
          {tab === 'aiInvoices' && <InvoicesTab />}
          {tab === 'aiJournal' && <JournalTab />}
        </>
      )}
    </div>
  )
}

type Send = (path: string, method: string, body?: object) => Promise<boolean>

function OverviewTab({ data, send }: { data: Overview; send: Send }) {
  const { t, formatNumber } = useI18n()
  const { toast } = useToast()
  const { settings } = data
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  const [checks, setChecks] = useState<Check[] | null>(null)

  async function update(patch: Partial<Settings>) {
    setBusy(true)
    await send('', 'PATCH', patch)
    setBusy(false)
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(data.endpoint)
      toast(t('aiCopied'))
    } catch {
      toast(t('aiError'), 'error')
    }
  }

  async function test() {
    setTesting(true)
    try {
      const res = await fetch('/api/integrations/ai/test', { method: 'POST' })
      if (!res.ok) throw new Error()
      setChecks((await res.json()).checks)
    } catch {
      toast(t('aiError'), 'error')
    } finally {
      setTesting(false)
    }
  }

  const connected = data.grants.filter((g) => !g.revokedAt).length
  const stats = [
    [t('aiCalls24h'), data.last24h.calls],
    [t('aiFailures24h'), data.last24h.failures],
    [t('aiConnected'), connected],
    [t('aiAuthorizedUsers'), data.users.filter((u) => u.scopes).length],
  ] as const

  return (
    <div className="space-y-4">
      <div className={`${CARD} flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between`}>
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-700">
            {t('aiServer')}
            <span className={`${BADGE} ${settings.enabled ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>{settings.enabled ? t('aiEnabled') : t('aiDisabled')}</span>
          </h2>
          <p className="mt-1 text-sm text-slate-500">{settings.enabled ? t('aiEnabledHint').replace('{n}', String(data.toolCount)) : t('aiDisabledHint')}</p>
        </div>
        <Button variant={settings.enabled ? 'danger' : 'primary'} loading={busy} onClick={() => update({ enabled: !settings.enabled })}>
          {settings.enabled ? t('aiDisable') : t('aiEnable')}
        </Button>
      </div>

      <div className={CARD}>
        <h2 className="text-sm font-semibold text-slate-700">{t('aiEndpoint')}</h2>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <code dir="ltr" className="flex-1 overflow-x-auto whitespace-nowrap rounded-xl bg-slate-50 px-3 py-2.5 text-sm text-slate-800">{data.endpoint}</code>
          <Button variant="secondary" onClick={copy}>{t('aiCopy')}</Button>
          <Button variant="secondary" onClick={test} loading={testing}>{t('aiTest')}</Button>
        </div>
        {checks && (
          <ul className="mt-4 space-y-2" aria-live="polite">
            {checks.map((c) => (
              <li key={c.key} className="flex flex-wrap items-baseline gap-2 text-sm">
                <span className={`${BADGE} ${c.ok ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}`}>{c.ok ? t('aiOk') : t('aiFailed')}</span>
                <span className="text-slate-700">{t(`aiCheck_${c.key}`)}</span>
                {c.detail && <span className="text-slate-500" dir="auto">{c.detail}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {stats.map(([label, value]) => (
          <div key={label} className={CARD}>
            <p className="text-xs text-slate-500">{label}</p>
            <p className="mt-1 text-2xl font-bold text-slate-900">{formatNumber(value)}</p>
          </div>
        ))}
      </div>

      <div className={CARD}>
        <h2 className="text-sm font-semibold text-slate-700">{t('aiRules')}</h2>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Select label={t('aiCostMethod')} value={settings.costMethod} disabled={busy} onChange={(v) => update({ costMethod: v })}>
            <option value="WEIGHTED_AVERAGE">{t('aiCost_WEIGHTED_AVERAGE')}</option>
            <option value="LAST_PRICE">{t('aiCost_LAST_PRICE')}</option>
            <option value="NONE">{t('aiCost_NONE')}</option>
          </Select>
          <Select label={t('aiCostBasis')} value={settings.costBasis} disabled={busy} onChange={(v) => update({ costBasis: v })}>
            <option value="TTC">TTC</option>
            <option value="HT">HT</option>
          </Select>
          <Select label={t('aiPriceAlert')} value={settings.priceAlertPercent} disabled={busy} onChange={(v) => update({ priceAlertPercent: Number(v) })}>
            {[...new Set([5, 10, 20, 30, 50, settings.priceAlertPercent])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n} %</option>)}
          </Select>
        </div>
        <p className={`mt-3 text-sm ${settings.costBasis === 'HT' ? 'text-amber-700' : 'text-slate-500'}`}>{t(`aiCostBasisHint_${settings.costBasis}`)}</p>
        <label className="mt-4 flex items-start gap-3 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={settings.requireDashboardApproval}
            disabled={busy}
            onChange={(e) => update({ requireDashboardApproval: e.target.checked })}
            className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600"
          />
          <span>
            {t('aiRequireApproval')}
            <span className="block text-slate-500">{t('aiRequireApprovalHint')}</span>
          </span>
        </label>
      </div>
    </div>
  )
}

function PermissionsTab({ users, send }: { users: AiUser[]; send: Send }) {
  const { t, lang } = useI18n()
  const [editing, setEditing] = useState<AiUser | null>(null)
  const [scopes, setScopes] = useState<Scope[]>([])
  const [saving, setSaving] = useState(false)

  function open(u: AiUser) {
    setEditing(u)
    setScopes(u.scopes ?? DEFAULT_SCOPES)
  }

  async function save(value: Scope[] | null) {
    if (!editing) return
    setSaving(true)
    if (await send('/access', 'PUT', { userId: editing.id, scopes: value })) setEditing(null)
    setSaving(false)
  }

  return (
    <>
      <p className="mb-3 text-sm text-slate-500">{t('aiPermissionsHint')}</p>
      <div className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
        {users.map((u) => (
          <div key={u.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center">
            <div className="min-w-0 sm:w-56">
              <p className="truncate text-sm font-medium text-slate-900">{u.name}</p>
              <p className="truncate text-xs text-slate-500" dir="ltr">{u.email}</p>
            </div>
            <div className="flex flex-1 flex-wrap gap-1">
              {!u.active && <span className={`${BADGE} bg-rose-100 text-rose-700`}>{t('inactive')}</span>}
              {u.scopes ? u.scopes.map((s) => <ScopeBadge key={s} scope={s} />) : <span className="text-sm text-slate-400">{t('aiNoAccess')}</span>}
            </div>
            <Button variant="secondary" onClick={() => open(u)}>{u.scopes ? t('edit') : t('aiAuthorize')}</Button>
          </div>
        ))}
      </div>

      <Modal open={!!editing} onClose={() => { if (!saving) setEditing(null) }} title={`${t('aiPermissions')} — ${editing?.name ?? ''}`}>
        <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
          {SCOPES.map((s) => {
            const locked = WRITE_SCOPES.includes(s) && editing?.role !== 'ADMIN'
            return (
              <label key={s} className={`flex items-center gap-3 px-4 py-3 text-sm ${locked ? 'text-slate-400' : 'cursor-pointer text-slate-700'}`}>
                <input
                  type="checkbox"
                  disabled={locked}
                  checked={!locked && scopes.includes(s)}
                  onChange={(e) => setScopes((list) => (e.target.checked ? [...list, s] : list.filter((x) => x !== s)))}
                  className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                />
                <span className="flex-1">{SCOPE_LABELS[s][lang]}{locked && ` (${t('adminOnly')})`}</span>
                {WRITE_SCOPES.includes(s) && <span className={`${BADGE} bg-rose-100 text-rose-700`}>{t('aiWrites')}</span>}
                {SENSITIVE_SCOPES.includes(s) && <span className={`${BADGE} bg-amber-100 text-amber-700`}>{t('aiSensitive')}</span>}
              </label>
            )
          })}
        </div>
        <p className="mt-3 text-xs text-slate-500">{t('aiReconnectHint')}</p>
        <div className="mt-5 flex flex-wrap justify-end gap-3">
          {editing?.scopes && <Button variant="danger" className="me-auto" disabled={saving} onClick={() => save(null)}>{t('aiRemoveAccess')}</Button>}
          <Button variant="secondary" disabled={saving} onClick={() => setEditing(null)}>{t('cancel')}</Button>
          <Button loading={saving} disabled={!scopes.length} onClick={() => save(editing?.role === 'ADMIN' ? scopes : scopes.filter((s) => !WRITE_SCOPES.includes(s)))}>{t('save')}</Button>
        </div>
      </Modal>
    </>
  )
}

function ScopeBadge({ scope }: { scope: Scope }) {
  const { lang } = useI18n()
  const color = WRITE_SCOPES.includes(scope) ? 'bg-rose-100 text-rose-700' : SENSITIVE_SCOPES.includes(scope) ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-600'
  return <span className={`${BADGE} ${color}`}>{SCOPE_LABELS[scope][lang]}</span>
}

function AppsTab({ grants, send }: { grants: Grant[]; send: Send }) {
  const { t, formatDateTime } = useI18n()
  const [revoking, setRevoking] = useState('')
  if (!grants.length) return <div className="rounded-2xl border border-slate-200 bg-white"><EmptyState message={t('aiNoApps')} /></div>
  return (
    <div className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
      {grants.map((g) => (
        <div key={g.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-slate-900">
              <span dir="auto">{g.clientName}</span> <span className="font-normal text-slate-500">· {g.userName ?? '—'}</span>
              {g.revokedAt && <span className={`${BADGE} ms-2 bg-slate-100 text-slate-600`}>{t('aiRevoked')}</span>}
            </p>
            <p className="mt-0.5 text-xs text-slate-500">
              {t('aiConnectedOn')} {formatDateTime(g.createdAt)} · {t('aiLastUsed')} {g.lastUsedAt ? formatDateTime(g.lastUsedAt) : '—'}
            </p>
            <div className="mt-2 flex flex-wrap gap-1">{g.scopes.map((s) => <ScopeBadge key={s} scope={s} />)}</div>
          </div>
          {!g.revokedAt && (
            <Button
              variant="danger"
              loading={revoking === g.id}
              onClick={async () => {
                setRevoking(g.id)
                await send(`/grants?id=${g.id}`, 'DELETE')
                setRevoking('')
              }}
            >
              {t('aiRevoke')}
            </Button>
          )}
        </div>
      ))}
    </div>
  )
}

function ApprovalsTab({ previews, settings, send }: { previews: Preview[]; settings: Settings; send: Send }) {
  const { t, formatDate, formatDateTime, formatMoney } = useI18n()
  const [busy, setBusy] = useState('')

  async function decide(id: string, action: 'approve' | 'cancel') {
    setBusy(id + action)
    await send('/previews', 'POST', { id, action })
    setBusy('')
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-500">{settings.requireDashboardApproval ? t('aiApprovalsOn') : t('aiApprovalsOff')}</p>
      {!previews.length && <div className="rounded-2xl border border-slate-200 bg-white"><EmptyState message={t('aiNoApprovals')} /></div>}
      {previews.map((p) => (
        <div key={p.id} className={CARD}>
          <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900" dir="auto">{p.title}</h2>
              <p className="text-xs text-slate-500">
                {p.userName ?? '—'} · {t('aiExpires')} {formatDateTime(p.expiresAt)}
                {p.summary.reason && <> · <span dir="auto">{p.summary.reason}</span></>}
                {p.summary.note && <> · <span dir="auto">{p.summary.note}</span></>}
              </p>
            </div>
            {p.summary.totalTTC !== undefined && <p className="text-sm font-semibold text-slate-900">{formatMoney(p.summary.totalTTC)} TTC</p>}
          </div>
          {p.summary.amounts && (
            <dl className="mt-3 grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-4 sm:grid-cols-4">
              {Object.entries(p.summary.amounts).map(([k, v]) => (
                <div key={k}>
                  <dt className="text-xs text-slate-500">{t(`aiAmount_${k}`)}</dt>
                  <dd className="text-sm font-semibold text-slate-900">{formatMoney(v)}</dd>
                </div>
              ))}
            </dl>
          )}
          {p.summary.fields && (
            <dl className="mt-3 grid grid-cols-1 gap-3 rounded-xl bg-slate-50 p-4 sm:grid-cols-2">
              {Object.entries(p.summary.fields).filter(([, v]) => v).map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <dt className="text-xs text-slate-500">{t(k)}</dt>
                  <dd className="break-words text-sm font-semibold text-slate-900"><bdi>{v}</bdi></dd>
                </div>
              ))}
            </dl>
          )}
          {([['dueDatesBefore', p.summary.scheduleBefore], ['dueDates', p.summary.schedule]] as const).map(([key, rows]) => !!rows?.length && (
            <div key={key} className="mt-3">
              <p className="text-xs text-slate-500">{t(key)} ({rows.length})</p>
              <ul className="mt-1 flex max-h-40 flex-wrap gap-2 overflow-y-auto">
                {rows.map((x) => <li key={x.dueDate} className="rounded-lg bg-slate-50 px-2.5 py-1 text-xs text-slate-700">{formatDate(x.dueDate)} · <span className="font-semibold">{formatMoney(x.amount)}</span></li>)}
              </ul>
            </div>
          ))}
          {!!p.summary.products?.length && <div className="mt-3 overflow-x-auto">
            <table className={`w-full text-sm ${p.summary.products.some((x) => x.newPrice !== undefined) ? 'min-w-[480px]' : ''}`}>
              <thead>
                <tr className="border-b border-slate-200 text-start text-xs text-slate-500">
                  <th className="py-2 text-start font-medium">{t('products')}</th>
                  <th className="py-2 ps-4 text-end font-medium">{t('stock')}</th>
                  {p.summary.products.some((x) => x.newPrice !== undefined) && <th className="py-2 ps-4 text-end font-medium">{t('basePrice')}</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {p.summary.products!.map((x) => (
                  <tr key={`${x.sku} ${x.place}`}>
                    <td className="py-2 text-slate-800" dir="auto">
                      {x.name}{x.place && <> — <span className="font-semibold">{x.place}</span></>}
                      {x.words && <p className="text-start text-xs text-slate-500">« <bdi>{x.words}</bdi> »</p>}
                    </td>
                    <td className="whitespace-nowrap py-2 ps-4 text-end text-slate-600"><span dir="ltr">{x.currentStock} → <span className="font-semibold text-slate-900">{x.projectedStock}</span></span></td>
                    {p.summary.products!.some((y) => y.newPrice !== undefined) && <td className="whitespace-nowrap py-2 ps-4 text-end text-slate-600"><span dir="ltr">
                      {x.newPrice === undefined ? '—' : x.previousPrice === x.newPrice ? formatMoney(x.newPrice) : `${x.previousPrice ? formatMoney(x.previousPrice) : '—'} → ${formatMoney(x.newPrice)}`}
                    </span></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>}
          {p.summary.codes?.map((c) => (
            <p key={c.name + c.field} className="mt-3 text-sm text-slate-700">
              {/* An edit already has the product's name as title. */}
              <span className="block text-xs text-slate-500">{p.summary.products && <><bdi>{c.name}</bdi> · </>}{t(c.field)}</span>
              {/* Always left to right, so that the arrow points to the new value in Arabic too. */}
              <span dir="ltr" className="inline-block break-words"><bdi>{c.before ?? '—'}</bdi> → <bdi className="font-semibold text-slate-900">{c.after ?? '—'}</bdi></span>
            </p>
          ))}
          {!!p.summary.similar?.length && <p className="mt-3 text-sm text-slate-700">{t('aiSimilarCustomers')} : <bdi>{p.summary.similar.join(', ')}</bdi></p>}
          {!!p.summary.warnings?.length && (
            <ul className="mt-3 list-disc space-y-1 rounded-xl bg-amber-50 py-3 pe-4 ps-8 text-sm text-amber-800">
              {p.summary.warnings.map((w) => <li key={w}>{t(`aiWarn_${w}`)}</li>)}
            </ul>
          )}
          <div className="mt-4 flex flex-wrap justify-end gap-3">
            {p.documentId && (
              <a href={`/api/integrations/ai/documents?id=${p.documentId}`} target="_blank" rel="noreferrer" className="me-auto self-center text-sm font-medium text-indigo-600 hover:underline">{t('aiOpenDocument')}</a>
            )}
            <Button variant="secondary" loading={busy === `${p.id}cancel`} disabled={!!busy} onClick={() => decide(p.id, 'cancel')}>{t('aiReject')}</Button>
            {settings.requireDashboardApproval && (
              <Button loading={busy === `${p.id}approve`} disabled={!!busy || !!p.approvedAt} onClick={() => decide(p.id, 'approve')}>{p.approvedAt ? t('aiApproved') : t('aiApprove')}</Button>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}

function JournalTab() {
  const { t, formatDateTime } = useI18n()
  const { toast } = useToast()
  const [filter, setFilter] = useState<(typeof LOG_FILTERS)[number]>('all')
  const [page, setPage] = useState(1)
  const [result, setResult] = useState<{ logs: Log[]; totalPages: number } | null>(null)
  const [detail, setDetail] = useState<Log | null>(null)

  useEffect(() => {
    let current = true
    fetch(`/api/integrations/ai/logs?filter=${filter}&page=${page}`)
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then((data) => { if (current) setResult(data) })
      .catch(() => { if (current) toast(t('aiError'), 'error') })
    return () => { current = false }
  }, [filter, page, t, toast])

  const statusStyle = { OK: 'bg-emerald-100 text-emerald-700', DENIED: 'bg-amber-100 text-amber-700', ERROR: 'bg-rose-100 text-rose-700' }

  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        {LOG_FILTERS.map((f) => (
          <button
            key={f}
            aria-pressed={filter === f}
            onClick={() => { setFilter(f); setPage(1) }}
            className={`rounded-xl border px-3 py-1.5 text-sm font-medium transition ${filter === f ? 'border-indigo-600 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}
          >
            {t(`aiLog_${f}`)}
          </button>
        ))}
      </div>
      {!result ? (
        <LoadingScreen />
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
          {!result.logs.length ? (
            <EmptyState message={t('aiNoLogs')} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                    {['date', 'aiAction', 'user', 'aiApplication', 'status'].map((k) => <th key={k} className="px-4 py-3 text-start">{t(k)}</th>)}
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {result.logs.map((l) => (
                    <tr key={l.id} className="transition hover:bg-slate-50">
                      <td className="whitespace-nowrap px-4 py-3 text-slate-500">{formatDateTime(l.date)}</td>
                      <td className="px-4 py-3 text-slate-900" dir="ltr">
                        <span className="block text-start font-medium">{l.action}</span>
                        {l.error && <span className="line-clamp-2 block text-start text-xs text-slate-500">{l.error}</span>}
                      </td>
                      <td className="px-4 py-3 text-slate-600">{l.userName ?? '—'}</td>
                      <td className="px-4 py-3 text-slate-600">{l.clientName ?? '—'}</td>
                      <td className="px-4 py-3"><span className={`${BADGE} ${statusStyle[l.status]}`}>{t(`aiStatus_${l.status}`)}</span></td>
                      <td className="px-4 py-3 text-end">
                        {l.details !== null && <button onClick={() => setDetail(l)} className="text-sm font-medium text-indigo-600 hover:underline">{t('aiDetails')}</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pagination page={page} totalPages={result.totalPages} onPage={setPage} />
        </div>
      )}
      <Modal open={!!detail} onClose={() => setDetail(null)} title={detail?.action ?? ''} wide>
        <pre dir="ltr" className="overflow-x-auto whitespace-pre-wrap break-words rounded-xl bg-slate-50 p-4 text-xs text-slate-700">{JSON.stringify(detail?.details, null, 2)}</pre>
      </Modal>
    </>
  )
}
