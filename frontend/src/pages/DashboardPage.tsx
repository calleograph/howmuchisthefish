import { lazy, Suspense, useMemo } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { cn } from 'cn'
import { api } from '@/lib/api'
import { useAuth } from '@/hooks/use-auth'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ChartContainer, ChartTooltipContent, Recharts } from '@/components/ui/chart'
import { ReportButton } from '@/components/ReportButton'
import { PageHeader } from '@/components/PageHeader'
import { DonutChart } from '@/components/analytics/DonutChart'
import { MethodologyDialog } from '@/components/analytics/MethodologyDialog'
import { PeriodSelector } from '@/components/analytics/PeriodSelector'
import { buildPeriodQuery, usePeriodParams } from '@/components/analytics/period'
import type { OverviewAnalytics } from '@/lib/analytics-types'
import {
  Mail,
  MailOpen,
  MousePointerClick,
  FileWarning,
  Users,
  Megaphone,
  ShieldCheck,
  KeyRound,
  Plus,
} from 'lucide-react'

const WorldMap = lazy(() => import('@/components/analytics/WorldMap'))

interface Overview {
  totalCampaigns: number
  totalEmployees: number
  totalGroups: number
  firstCampaignAt: string | null
  events: {
    sent: number
    opened: number
    clicked: number
    submitted: number
    reportedPhishing: number
    compromised: number
  }
}

interface TimelinePoint {
  date: string
  sent: number
  opened: number
  clicked: number
  submitted: number
  reportedPhishing: number
}

const TIMELINE_CONFIG = {
  sent: { label: 'Отправлено', color: 'var(--chart-1)' },
  opened: { label: 'Открыто', color: 'var(--chart-2)' },
  clicked: { label: 'Переходов', color: 'var(--chart-3)' },
  submitted: { label: 'Отправлено форм', color: 'var(--chart-4)' },
  reportedPhishing: { label: 'Сообщили о фишинге', color: 'var(--chart-5)' },
}

const SENT_CONFIG = {
  sent: { label: 'Отправлено', color: 'var(--chart-1)' },
}

const numberFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 })

function formatMinutes(minutes: number) {
  return minutes > 120 ? `${numberFormat.format(minutes / 60)} ч` : `${numberFormat.format(minutes)} мин`
}

export default function DashboardPage() {
  const { hasPermission } = useAuth()
  const canManageCampaigns = hasPermission('campaigns:manage')
  const { from, to, setPeriod } = usePeriodParams()
  const periodParams = { from: from || undefined, to: to || undefined }

  const { data, isLoading } = useQuery({
    queryKey: ['reports', 'overview', from, to],
    queryFn: () => api.get<Overview>('/reports/overview', { params: periodParams }).then((r) => r.data),
    placeholderData: keepPreviousData,
  })
  // Без периода backend сам подбирает диапазон от первой кампании, не
  // "последние 30 дней": иначе на системе с данными за прошлый месяц
  // график показал бы пустые нули вместо реальной картины.
  const { data: timeline, isLoading: timelineLoading } = useQuery({
    queryKey: ['reports', 'timeline', from, to],
    queryFn: () => api.get<TimelinePoint[]>('/reports/timeline', { params: periodParams }).then((r) => r.data),
    placeholderData: keepPreviousData,
  })
  const { data: analytics, isLoading: analyticsLoading } = useQuery({
    queryKey: ['analytics', 'overview', from, to],
    queryFn: () => api.get<OverviewAnalytics>('/analytics/overview', { params: periodParams }).then((r) => r.data),
    placeholderData: keepPreviousData,
  })

  const hasAnyCampaigns = (data?.totalCampaigns ?? 0) > 0
  const hasTimelineData = (timeline?.length ?? 0) > 0
  const sentPoints = analytics?.sentSeries?.points ?? []
  const sentTotal = sentPoints.reduce((sum, p) => sum + p.sent, 0)
  const periodQuery = buildPeriodQuery(from, to)
  const stageData = useMemo(
    () =>
      (analytics?.stages ?? []).map((s) => ({
        label: s.label,
        value: s.value,
        color:
          s.key === 'course'
            ? 'var(--success)'
            : s.key === 'submitted'
              ? 'var(--destructive)'
              : s.key === 'clicked'
                ? 'var(--chart-3)'
                : s.key === 'opened'
                  ? 'var(--chart-1)'
                  : 'var(--muted-foreground)',
      })),
    [analytics],
  )
  const mapPoints = useMemo(() => analytics?.points ?? [], [analytics])

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Обзор"
        description="Сводная статистика по кампаниям за выбранный период"
        actions={
          <>
            <MethodologyDialog />
            <ReportButton type="overview" label="Отчёт по обзору" />
            {canManageCampaigns && (
              <Button nativeButton={false} render={<Link to="/campaigns/new" />}>
                <Plus className="size-4" />
                Новая кампания
              </Button>
            )}
          </>
        }
      />

      {canManageCampaigns && !isLoading && data && data.totalCampaigns === 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">С чего начать</CardTitle>
            <CardDescription>Четыре шага до первой учебной кампании — можно идти по порядку</CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { n: 1, title: 'Сотрудники', hint: 'Добавьте или импортируйте получателей', to: '/employees' },
              { n: 2, title: 'Шаблон письма', hint: 'Текст письма и ссылки', to: '/templates' },
              { n: 3, title: 'Учебная страница', hint: 'Куда ведёт ссылка из письма', to: '/pages' },
              { n: 4, title: 'Кампания', hint: 'Соберите и запустите рассылку', to: '/campaigns/new' },
            ].map((step) => (
              <Link
                key={step.n}
                to={step.to}
                className="flex min-h-[64px] items-start gap-3 rounded-lg border p-3 transition-colors hover:border-primary/50 hover:bg-muted/40"
              >
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-semibold text-primary">
                  {step.n}
                </span>
                <span className="min-w-0">
                  <span className="block font-medium">{step.title}</span>
                  <span className="block text-xs text-muted-foreground">{step.hint}</span>
                </span>
              </Link>
            ))}
          </CardContent>
        </Card>
      )}

      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <PeriodSelector className="min-w-0 flex-1" value={{ from, to }} onChange={setPeriod} allowAll />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            className="min-h-11"
            nativeButton={false}
            render={<Link to={`/dashboard/groups${periodQuery}`} />}
          >
            Инциденты по группам
          </Button>
          <Button
            variant="outline"
            className="min-h-11"
            nativeButton={false}
            render={<Link to={`/dashboard/users${periodQuery}`} />}
          >
            Инциденты по сотрудникам
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard title="Кампании" value={data?.totalCampaigns} icon={Megaphone} loading={isLoading} to="/campaigns" />
        <StatCard title="Сотрудники" value={data?.totalEmployees} icon={Users} loading={isLoading} to="/employees" />
        <StatCard title="Группы" value={data?.totalGroups} icon={Users} loading={isLoading} to="/employees" />
      </div>

      <div className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">События кампаний</h2>
        {/* 3×2 вместо 6 в ряд: подписи не переносятся, числа во всех карточках
            стоят на одной линии, как и в верхнем ряду показателей. */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <StatCard
            title="Отправлено"
            value={data?.events.sent}
            icon={Mail}
            loading={isLoading}
            to={`/reports${periodQuery}&filter=sent`}
          />
          <StatCard
            title="Открыто"
            value={data?.events.opened}
            icon={MailOpen}
            loading={isLoading}
            to={`/reports${periodQuery}&filter=opened`}
          />
          <StatCard
            title="Переходов по ссылке"
            value={data?.events.clicked}
            icon={MousePointerClick}
            loading={isLoading}
            to={`/reports${periodQuery}&filter=clicked`}
          />
          <StatCard
            title="Отправлено форм"
            value={data?.events.submitted}
            icon={FileWarning}
            loading={isLoading}
            tone="warning"
            to={`/reports${periodQuery}&filter=submitted`}
          />
          {/* "Ввели данные" = уникальные сотрудники, введшие данные формы
              (не количество попыток) — факт ввода, не проверенная реальная
              компрометация. Отдельного фильтра на /reports нет — ближайший
              эквивалент "submitted" (ввод формы), ведёт туда же. */}
          <StatCard
            title="Ввели данные"
            hint="Уникальные получатели, введшие данные на тестовой странице"
            value={data?.events.compromised}
            icon={KeyRound}
            loading={isLoading}
            tone="danger"
            to={`/reports${periodQuery}&filter=submitted`}
          />
          {/* Положительная метрика (в отличие от остальных — чем выше, тем
              лучше): сотрудник сам распознал подозрительное письмо. */}
          <StatCard
            title="Сообщили о фишинге"
            value={data?.events.reportedPhishing}
            icon={ShieldCheck}
            loading={isLoading}
            tone="success"
            to={`/reports${periodQuery}&filter=reportedPhishing`}
          />
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Охват и реакция за период</h2>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Покрытие сотрудников</CardTitle>
              <CardDescription>Доля активных сотрудников, которым отправлено хотя бы одно письмо</CardDescription>
            </CardHeader>
            <CardContent>
              {analyticsLoading ? (
                <Skeleton className="h-[72px] w-full" />
              ) : (
                <div className="flex flex-col gap-2">
                  <div className="flex items-baseline gap-2">
                    <span className="text-3xl font-semibold tabular-nums">
                      {numberFormat.format(analytics?.coverage.percent ?? 0)}%
                    </span>
                    <span className="text-sm text-muted-foreground tabular-nums">
                      {analytics?.coverage.sentTargets ?? 0} из {analytics?.coverage.activeEmployees ?? 0} активных
                    </span>
                  </div>
                  <div
                    className="h-2.5 w-full overflow-hidden rounded-full bg-muted"
                    role="progressbar"
                    aria-label="Покрытие сотрудников"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(analytics?.coverage.percent ?? 0)}
                  >
                    <div
                      className="h-full rounded-full bg-primary transition-all"
                      style={{ width: `${Math.min(100, Math.max(0, analytics?.coverage.percent ?? 0))}%` }}
                    />
                  </div>
                  {(analytics?.coverage.activeEmployees ?? 0) === 0 && (
                    <p className="text-sm text-muted-foreground">Нет активных сотрудников за период.</p>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Время реакции</CardTitle>
              <CardDescription>Медиана минут от отправки письма до первого действия</CardDescription>
            </CardHeader>
            <CardContent>
              {analyticsLoading ? (
                <Skeleton className="h-[72px] w-full" />
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <ResponseTimeItem
                    label="Медиана до клика"
                    minutes={analytics?.responseTime.clickMedianMinutes ?? null}
                    samples={analytics?.responseTime.clickSamples ?? 0}
                  />
                  <ResponseTimeItem
                    label="Медиана до жалобы"
                    minutes={analytics?.responseTime.reportMedianMinutes ?? null}
                    samples={analytics?.responseTime.reportSamples ?? 0}
                  />
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                Отправлено писем по {analytics?.sentSeries?.granularity === 'month' ? 'месяцам' : 'неделям'}
              </CardTitle>
              <CardDescription>
                {analytics?.sentSeries?.granularity === 'month' ? 'Разбивка по месяцам' : 'Разбивка по неделям'} (UTC)
              </CardDescription>
            </CardHeader>
            <CardContent>
              {analyticsLoading ? (
                <Skeleton className="h-[250px] w-full" />
              ) : sentPoints.length === 0 || sentTotal === 0 ? (
                <EmptyTimelineState message="За выбранный период отправленных писем нет" />
              ) : (
                <ChartContainer config={SENT_CONFIG} className="h-[250px]">
                  <Recharts.BarChart data={sentPoints}>
                    <Recharts.CartesianGrid strokeDasharray="3 3" className="stroke-border" vertical={false} />
                    <Recharts.XAxis dataKey="period" tick={{ fontSize: 11 }} />
                    <Recharts.YAxis tick={{ fontSize: 12 }} allowDecimals={false} />
                    <Recharts.Tooltip content={<ChartTooltipContent />} />
                    <Recharts.Bar dataKey="sent" fill="var(--color-sent)" radius={[4, 4, 0, 0]} />
                  </Recharts.BarChart>
                </ChartContainer>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Повторные нарушители</CardTitle>
              <CardDescription>Сотрудники с инцидентами в двух и более кампаниях</CardDescription>
            </CardHeader>
            <CardContent>
              {analyticsLoading ? (
                <Skeleton className="h-[200px] w-full" />
              ) : analytics?.repeatOffenders.length ? (
                <ul className="flex flex-col divide-y">
                  {analytics.repeatOffenders.map((o) => (
                    <li key={o.employeeId} className="flex items-start justify-between gap-3 py-2 first:pt-0 last:pb-0">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium">{o.fullName}</div>
                        <div className="truncate text-xs text-muted-foreground">
                          {[o.email, o.department].filter(Boolean).join(' · ') || '—'}
                        </div>
                      </div>
                      <div className="shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                        <div className="font-medium text-foreground">{o.incidents} инцидентов</div>
                        <div>{o.campaigns} кампаний</div>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  За период нет сотрудников с инцидентами в 2+ кампаниях
                </p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">География и подразделения</h2>
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <Card className="flex flex-col">
            <CardHeader>
              <CardTitle className="text-base">Действия сотрудников</CardTitle>
              <CardDescription>Итоговая стадия по каждому получателю за выбранный период</CardDescription>
            </CardHeader>
            <CardContent className="flex-1">
              {analyticsLoading ? (
                <Skeleton className="h-[220px] w-full" />
              ) : (
                <DonutChart centerLabel="получателей" data={stageData} />
              )}
            </CardContent>
          </Card>
          <Card className="flex flex-col">
            <CardHeader>
              <CardTitle className="text-base">Топ подразделений</CardTitle>
              <CardDescription>Сколько сотрудников ввели данные на тестовой странице</CardDescription>
            </CardHeader>
            <CardContent className="flex-1">
              {analyticsLoading ? (
                <Skeleton className="h-[220px] w-full" />
              ) : analytics?.hotSpots.departments.length ? (
                <ul className="flex flex-col divide-y">
                  {analytics.hotSpots.departments.map((d) => (
                    <li key={d.department} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
                      <span className="min-w-0 truncate text-sm">{d.department}</span>
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                        {d.submitted} из {d.total} · {d.rate}%
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">Пока никто не вводил данные на тестовых страницах.</p>
              )}
            </CardContent>
          </Card>
        </div>
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Карта мира</CardTitle>
              <CardDescription>
                Откуда сотрудники открывали письма и вводили данные. Внутренние IP не геолоцируются.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {analyticsLoading ? (
                <Skeleton className="h-[260px] w-full" />
              ) : mapPoints.length > 0 ? (
                <Suspense fallback={<Skeleton className="h-[260px] w-full" />}>
                  <WorldMap points={mapPoints} />
                </Suspense>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Пока нет событий с публичных IP. Внутренние адреса помечаются как «Внутренняя сеть».
                </p>
              )}
            </CardContent>
          </Card>
          <Card className="flex flex-col">
            <CardHeader>
              <CardTitle className="text-base">Топ городов</CardTitle>
            </CardHeader>
            <CardContent className="flex-1">
              {analyticsLoading ? (
                <Skeleton className="h-[220px] w-full" />
              ) : analytics?.cities.length ? (
                <ul className="flex flex-col divide-y">
                  {analytics.cities.slice(0, 5).map((c, i) => (
                    <li key={`${c.city}:${c.country}:${i}`} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
                      <span className="min-w-0 truncate text-sm">
                        {[c.city, c.country].filter(Boolean).join(', ') || 'Неизвестно'}
                      </span>
                      <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                        <span>{c.events} соб.</span>
                        {c.compromised > 0 && <Badge variant="destructive">{c.compromised} ввели</Badge>}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Пока нет событий с публичных IP. Внутренние адреса помечаются как «Внутренняя сеть».
                </p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Динамика событий</CardTitle>
        </CardHeader>
        <CardContent>
          {timelineLoading ? (
            <Skeleton className="h-[250px] w-full" />
          ) : !hasTimelineData ? (
            // Честный empty-state вместо графика из нулей: пользователь,
            // зашедший впервые, видит понятное объяснение, а не пустую
            // сетку, которую можно принять за неисправность системы.
            <EmptyTimelineState
              message={
                from || to || hasAnyCampaigns
                  ? 'За выбранный период событий не зафиксировано'
                  : 'Ни одна кампания ещё не запускалась — график появится после первой отправки'
              }
            />
          ) : (
            <ChartContainer config={TIMELINE_CONFIG}>
              <Recharts.LineChart data={timeline}>
                <Recharts.CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                <Recharts.XAxis dataKey="date" tick={{ fontSize: 12 }} />
                <Recharts.YAxis tick={{ fontSize: 12 }} allowDecimals={false} />
                <Recharts.Tooltip content={<ChartTooltipContent />} />
                <Recharts.Legend
                  formatter={(value: string) => TIMELINE_CONFIG[value as keyof typeof TIMELINE_CONFIG]?.label ?? value}
                />
                {Object.entries(TIMELINE_CONFIG).map(([key, cfg]) => (
                  <Recharts.Line
                    key={key}
                    type="monotone"
                    dataKey={key}
                    stroke={cfg.color}
                    strokeWidth={2}
                    dot={false}
                  />
                ))}
              </Recharts.LineChart>
            </ChartContainer>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function ResponseTimeItem({
  label,
  minutes,
  samples,
}: {
  label: string
  minutes: number | null
  samples: number
}) {
  return (
    <div className="rounded-lg border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">
        {minutes === null ? '—' : formatMinutes(minutes)}
      </div>
      <div className="text-xs text-muted-foreground tabular-nums">наблюдений: {samples}</div>
    </div>
  )
}

function EmptyTimelineState({ message }: { message: string }) {
  return (
    <div className="flex h-[250px] items-center justify-center text-center text-sm text-muted-foreground">
      {message}
    </div>
  )
}

function StatCard({
  title,
  hint,
  value,
  icon: Icon,
  loading,
  tone,
  to,
}: {
  title: string
  hint?: string
  value?: number
  icon: React.ElementType
  loading: boolean
  tone?: 'warning' | 'success' | 'danger'
  /** Задание §8: каждый показатель должен открывать соответствующую детализацию. */
  to?: string
}) {
  const iconClass =
    tone === 'warning'
      ? 'size-4 text-warning'
      : tone === 'success'
        ? 'size-4 text-success'
        : tone === 'danger'
          ? 'size-4 text-destructive'
          : 'size-4 text-muted-foreground'
  const card = (
    <Card className={cn('h-full', to && 'transition-colors hover:border-primary/40')}>
      <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2">
        <CardTitle className="min-w-0 text-sm font-medium text-muted-foreground" title={hint}>
          {title}
        </CardTitle>
        <Icon className={cn('shrink-0', iconClass)} />
      </CardHeader>
      <CardContent>
        {loading ? (
          <Skeleton className="h-8 w-12" />
        ) : (
          <div className="text-3xl font-semibold tabular-nums">{value ?? 0}</div>
        )}
      </CardContent>
    </Card>
  )
  return to ? (
    <Link to={to} className="block h-full">
      {card}
    </Link>
  ) : (
    card
  )
}
