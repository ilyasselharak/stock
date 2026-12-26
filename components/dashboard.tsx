'use client'

import { useCallback, useEffect, useState } from 'react'
import { useI18n } from '@/lib/i18n'
import { CountUp, LoadingScreen, Segmented } from '@/components/ui'
import { DailyChart } from '@/components/daily-chart'
import { PageHeader } from '@/components/page-header'
import Link from 'next/link'
import { signOut } from 'next-auth/react'

type DashboardData = {
  stats: {
    productCount: number
    stockValue: number
    todaySales: number
    todayProfit: number
    totalSales: number
    totalProfit: number
    creditOutstanding: number
    unpaidCreditCustomers: number
  }
  recentSales: {
    id: string
    total: number
    createdAt: string
    user: { name: string } | null
    items: { id: string; product: { name: string } | null; quantity: number }[]
  }[]
  recentPayments: {
    id: string
    amount: number
    date: string
    user: { name: string } | null
    creditSale: { customer: { fullName: string } }
  }[]
  charts: {
    sales30: { label: string; value: number }[]
    profit30: { label: string; value: number }[]
    payments30: { label: string; value: number }[]
  }
}

type Metric = 'sales30' | 'profit30' | 'payments30'
const TITLES: Record<Metric, string> = { sales30: 'sales', profit30: 'profit', payments30: 'payments' }

function Today({ label, value, format }: { label: string; value: number; format: (n: number) => string }) {
  return (
    <div>
      <p className="text-sm text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold tracking-tight text-slate-900"><bdi><CountUp value={value} format={format} /></bdi></p>
    </div>
  )
}

function Row({ href, label, value, format, lamp }: { href: string; label: string; value: number; format: (n: number) => string; lamp?: boolean }) {
  return (
    <Link href={href} className="group flex items-baseline justify-between gap-4 rounded-xl px-3 py-3 transition-colors hover:bg-slate-50">
      <span className="flex items-center gap-2 text-sm text-slate-600 group-hover:text-slate-900">
        {lamp && <span aria-hidden="true" className="h-2 w-2 rounded-full bg-lamp" />}
        {label}
      </span>
      <span className="whitespace-nowrap font-semibold text-slate-900"><bdi><CountUp value={value} format={format} /></bdi></span>
    </Link>
  )
}

export default function DashboardPage() {
  const { t, formatMoney, formatDate, formatDateTime, formatNumber } = useI18n()
  const [metric, setMetric] = useState<Metric>('sales30')
  const [data, setData] = useState<DashboardData | null>(null)

  const fetchData = useCallback(async () => {
    try {
      const res = await fetch('/api/dashboard')
      if (res.status === 401) { signOut(); return }
      const body = await res.json()
      if (!res.ok || !body?.stats || !body?.charts) {
        console.error('Failed to load dashboard', res.status, body)
        return
      }
      setData(body)
    } catch (e) {
      console.error(e)
    }
  }, [])

  useEffect(() => {
    fetchData()
  }, [])

  if (!data) return <LoadingScreen />

  const s = data.stats

  return (
    <div className="space-y-4">
      <PageHeader title={t('dashboard')} subtitle={formatDate(new Date())} />

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <section className="rounded-3xl bg-brand-900 p-5 text-white sm:p-8">
          <div className="mb-6">
            <Segmented dark value={metric} onChange={setMetric} options={(['sales30', 'profit30', 'payments30'] as const).map((m) => ({ value: m, label: t(TITLES[m]) }))} />
          </div>
          <DailyChart key={metric} data={data.charts[metric]} title={t(TITLES[metric])} />
        </section>

        <section className="flex flex-col rounded-3xl border border-slate-200 bg-white p-5">
          <div className="grid gap-5 px-3 pb-5 pt-2 sm:grid-cols-2 xl:grid-cols-1">
            <Today label={t('todaysSales')} value={s.todaySales} format={formatMoney} />
            <Today label={t('todaysProfit')} value={s.todayProfit} format={formatMoney} />
          </div>
          <div className="border-t border-slate-200 pt-2">
            <Row href="/payments" label={t('totalCreditOutstanding')} value={s.creditOutstanding} format={formatMoney} lamp={s.creditOutstanding > 0} />
            <Row href="/payments" label={t('customersWithUnpaidCredit')} value={s.unpaidCreditCustomers} format={formatNumber} />
            <Row href="/products" label={t('totalProducts')} value={s.productCount} format={formatNumber} />
            <Row href="/products" label={t('totalStockValue')} value={s.stockValue} format={formatMoney} />
            <Row href="/sales" label={t('totalSales')} value={s.totalSales} format={formatMoney} />
            <Row href="/reports" label={t('totalProfit')} value={s.totalProfit} format={formatMoney} />
          </div>
        </section>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-3xl border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
            <h3 className="text-sm font-semibold text-slate-700">{t('recentSales')}</h3>
          </div>
          <div className="divide-y divide-slate-100">
            {data.recentSales.length === 0 ? (
              <p className="px-5 py-8 text-center text-sm text-slate-400">{t('noSales')}</p>
            ) : (
              data.recentSales.map((sale) => (
                <div key={sale.id} className="list-row flex items-center justify-between gap-4 px-5 py-3 transition-colors hover:bg-slate-50">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-slate-800">
                      {sale.items.map((i) => i.product?.name ?? '—').join(', ') || t('sale')}
                    </p>
                    <p className="text-xs text-slate-400">{sale.user?.name ?? '—'} · {formatDateTime(sale.createdAt)}</p>
                  </div>
                  <span className="shrink-0 text-sm font-semibold text-slate-900" dir="ltr">{formatMoney(sale.total)}</span>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="rounded-3xl border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
            <h3 className="text-sm font-semibold text-slate-700">{t('recentPayments')}</h3>
          </div>
          <div className="divide-y divide-slate-100">
            {data.recentPayments.length === 0 ? (
              <p className="px-5 py-8 text-center text-sm text-slate-400">{t('noPayments')}</p>
            ) : (
              data.recentPayments.map((p) => (
                <div key={p.id} className="list-row flex items-center justify-between gap-4 px-5 py-3 transition-colors hover:bg-slate-50">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-slate-800">{p.creditSale.customer.fullName}</p>
                    <p className="text-xs text-slate-400">{p.user?.name ?? '—'} · {formatDateTime(p.date)}</p>
                  </div>
                  <span className="shrink-0 text-sm font-semibold text-emerald-700" dir="ltr">{formatMoney(p.amount)}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
