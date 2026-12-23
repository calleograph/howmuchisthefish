import { lazy, Suspense, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { cn } from 'cn'
import { api, errorMessage } from '@/lib/api'
import { useAuth } from '@/hooks/use-auth'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ChartContainer, ChartTooltipContent, Recharts } from '@/components/ui/chart'
import { ReportButton } from '@/components/ReportButton'
import { PageHeader } from '@/components/PageHeader'
import { DonutChart, STAGE_COLORS } from '@/components/analytics/DonutChart'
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
  RefreshCw,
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
    submittedEmployees?: number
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

// Ключи стадий, для которых в срезе по сотрудникам есть фильтр.
const STAGE_FILTERS: Record<string, string> = {
  submitted: 'submitted',
  reported: 'reportedPhishing',
  clicked: 'clicked',
  opened: 'opened',
}

const numberFormat = new Intl.NumberFormat('ru-RU', {
  maximumFractionDigits: 1,
})
const countFormat = new Intl.NumberFormat('ru-RU', {
  maximumFractionDigits: 0,
})
const WHOLE_DAYS = 5

function pluralRu(n: number, forms: [string, string, string]) {
  const abs = Math.abs(n)
  const mod100 = abs % 100
  const mod10 = abs % 10
  if (mod100 > 10 && mod100 < 20) return forms[2]
  if (mod10 > 1 && mod10 < 5) return forms[1]
  if (mod10 === 1) return forms[0]
  return forms[2]
}

function formatMinutes(minutes: number) {
  return minutes > 120 ? `${numberFormat.format(minutes / 60)} ч` : `${numberFormat.format(minutes)} мин`
}

/** YYYY-MM-DD → DD.MM.YYYY без пересчёта часового пояса. */
function formatIsoDate(iso: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`
}

export default function DashboardPage() {
  const { hasPermission } = useAuth()
  const canManageCampaigns = hasPermission('campaigns:manage')
  const { from, to, setPeriod } = usePeriodParams()
  const periodParams = { from: from || undefined, to: to || undefined }
  const periodKey = `${from}|${to}`
  const [uiState, setUiState] = useState({
    key: periodKey,
    offenderLimit: WHOLE_DAYS,
    showAllDepartments: false,
    cityLimit: WHOLE_DAYS,
  })
  const currentUi =
    uiState.key === periodKey
      ? uiState
      : {
          key: periodKey,
          offenderLimit: WHOLE_DAYS,
          showAllDepartments: false,
          cityLimit: WHOLE_DAYS,
        }
  const { offenderLimit, showAllDepartments, cityLimit } = currentUi
  const updateUi = (patch: Partial<typeof currentUi>) => setUiState({ ...currentUi, ...patch })

  const {
    data,
    isLoading,
    isError: overviewIsError,
    error: overviewError,
    refetch: refetchOverview,
  } = useQuery({
    queryKey: ['reports', 'overview', from, to],
    queryFn: () => api.get<Overview>('/reports/overview', { params: periodParams }).then((r) => r.data),
    placeholderData: keepPreviousData,
  })
  // Без периода backend сам подбирает диапазон от первой кампании, не
  // "последние 30 дней": иначе на системе с данными за прошлый месяц
  // график показал бы пустые нули вместо реальной картины.
  const {
    data: timeline,
    isLoading: timelineLoading,
    isError: timelineIsError,
    error: timelineError,
    refetch: refetchTimeline,
  } = useQuery({
    queryKey: ['reports', 'timeline', from, to],
    queryFn: () =>
      api.get<TimelinePoint[]>('/reports/timeline', { params: periodParams }).then((r) => r.data),
    placeholderData: keepPreviousData,
  })
  const {
    data: analytics,
    isLoading: analyticsLoading,
    isError: analyticsIsError,
    error: analyticsError,
    refetch: refetchAnalytics,
  } = useQuery({
    queryKey: ['analytics', 'overview', from, to],
    queryFn: () =>
      api.get<OverviewAnalytics>('/analytics/overview', { params: periodParams }).then((r) => r.data),
    placeholderData: keepPreviousData,
  })

  const hasError = overviewIsError || analyticsIsError || timelineIsError
  const firstError = overviewError ?? analyticsError ?? timelineError
  const retryFailed = () => {
    if (overviewIsError) void refetchOverview()
    if (timelineIsError) void refetchTimeline()
    if (analyticsIsError) void refetchAnalytics()
  }

  const hasAnyCampaigns = (data?.totalCampaigns ?? 0) > 0
  const sentPoints = analytics?.sentSeries?.points ?? []
  const sentTotal = sentPoints.reduce((sum, p) => sum + p.sent, 0)
  const periodQuery = buildPeriodQuery(from, to)

  const stageData = useMemo(
    () =>
      (analytics?.stages ?? []).map((s) => ({
        key: s.key,
        label: s.label,
        value: s.value,
        color: STAGE_COLORS[s.key],
      })),
    [analytics],
  )
  const stagesSum = useMemo(() => stageData.reduce((sum, s) => sum + s.value, 0), [stageData])
  const stageHref = (key: string) => {
    const filter = STAGE_FILTERS[key]
    return filter ? `/reports${periodQuery}&filter=${filter}` : undefined
  }
  const mapPoints = useMemo(() => analytics?.points ?? [], [analytics])
  const timelineChart = useMemo(
    () => (timeline ?? []).map((p) => ({ ...p, label: formatIsoDate(p.date) })),
    [timeline],
  )
  const hasTimelineData = timelineChart.some(
    (p) => p.sent + p.opened + p.clicked + p.submitted + p.reportedPhishing > 0,
  )

  const offenders = analytics?.repeatOffenders ?? []
  const offenderTotal = analytics?.repeatOffendersTotal ?? offenders.length
  const departments = analytics?.hotSpots.departments ?? []
  const visibleDepartments = showAllDepartments ? departments : departments.slice(0, WHOLE_DAYS)
  const cities = analytics?.cities ?? []
  const visibleCities = cities.slice(0, cityLimit)

  const sentEvents = data?.events.sent ?? 0
  const openedPct = sentEvents > 0 ? Math.round(((data?.events.opened ?? 0) / sentEvents) * 100) : null
  const clickedPct = sentEvents > 0 ? Math.round(((data?.events.clicked ?? 0) / sentEvents) * 100) : null

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Обзор"
        description="Сводная статистика по кампаниям за выбранный период"
        actions={
          <>
            <MethodologyDialog />
            <ReportButton
              type="overview"
              label="Отчёт по обзору"
              filters={{ from: from || undefined, to: to || undefined }}
            />
            {canManageCampaigns && (
              <Button nativeButton={false} render={<Link to="/campaigns/new" />}>
                <Plus className="size-4" />
                Новая кампания
              </Button>
            )}
          </>
        }
      />

      {canManageCampaigns && !isLoading && !overviewIsError && data && data.totalCampaigns === 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">С чего начать</CardTitle>
            <CardDescription>Четыре шага до первой учебной кампании — можно идти по порядку</CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {[
              {
                n: 1,
                title: 'Сотрудники',
                hint: 'Добавьте или импортируйте получателей',
                to: '/employees',
              },
              {
                n: 2,
                title: 'Шаблон письма',
                hint: 'Текст письма и ссылки',
                to: '/templates',
              },
              {
                n: 3,
                title: 'Учебная страница',
                hint: 'Куда ведёт ссылка из письма',
                to: '/pages',
              },
              {
                n: 4,
                title: 'Кампания',
                hint: 'Соберите и запустите рассылку',
                to: '/campaigns/new',
              },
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

      {hasError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm"
        >
          <div className="min-w-0">
            <p className="font-medium text-destructive">Не удалось загрузить данные за выбранный период</p>
            <p className="text-muted-foreground">
              {errorMessage(firstError, 'Проверьте период и повторите попытку')}
            </p>
          </div>
          <Button variant="outline" className="min-h-11" onClick={retryFailed}>
            <RefreshCw className="size-4" />
            Повторить
          </Button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard
          title="Кампании"
          value={data?.totalCampaigns}
          icon={Megaphone}
          loading={isLoading}
          unavailable={overviewIsError}
          subtitle="не удалённые (с архивом)"
          to="/campaigns?archived=all"
        />
        <StatCard
          title="Сотрудники"
          value={data?.totalEmployees}
          icon={Users}
          loading={isLoading}
          unavailable={overviewIsError}
          subtitle="активных сотрудников"
          to="/employees"
        />
        <StatCard
          title="Группы"
          value={data?.totalGroups}
          icon={Users}
          loading={isLoading}
          unavailable={overviewIsError}
          subtitle="все группы и подгруппы"
          to="/employees?tab=groups"
        />
      </div>

      <div className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">События кампаний</h2>
        {/* 3×2 вместо 6 в ряд: подписи не переносятся, числа во всех карточках
            стоят на одной линии, как и в верхнем ряду показателей. */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <StatCard
            title="Отправлено"
            value={data?.events.sent}
            subtitle="писем за период"
            icon={Mail}
            loading={isLoading}
            unavailable={overviewIsError}
            to={`/reports${periodQuery}&filter=sent`}
          />
          <StatCard
            title="Открыто"
            value={data?.events.opened}
            subtitle={
              openedPct === null ? 'событий' : `событий · ${countFormat.format(openedPct)}% от отправленных`
            }
            subtitleHint="События открытия письма; доля от числа отправленных писем за период"
            icon={MailOpen}
            loading={isLoading}
            unavailable={overviewIsError}
            to={`/reports${periodQuery}&filter=opened`}
          />
          <StatCard
            title="Переходов по ссылке"
            value={data?.events.clicked}
            subtitle={
              clickedPct === null
                ? 'переходов'
                : `переходов · ${countFormat.format(clickedPct)}% от отправленных`
            }
            subtitleHint="События перехода по ссылке; доля от числа отправленных писем за период"
            icon={MousePointerClick}
            loading={isLoading}
            unavailable={overviewIsError}
            to={`/reports${periodQuery}&filter=clicked`}
          />
          <StatCard
            title="Отправлено форм"
            value={data?.events.submitted}
            subtitle={`отправок · уникальных: ${countFormat.format(data?.events.submittedEmployees ?? 0)}`}
            subtitleHint="Всего отправок формы (событий), включая повторные. Уникальные сотрудники — в карточке «Ввели данные»"
            icon={FileWarning}
            loading={isLoading}
            unavailable={overviewIsError}
            tone="warning"
            to={`/reports${periodQuery}&filter=submitted`}
          />
          {/* "Ввели данные" = уникальные сотрудники с отправленной формой
              за период — то же множество людей, что в срезе filter=submitted;
              не зависит от включения захвата значений формы. */}
          <StatCard
            title="Ввели данные"
            hint="Уникальные сотрудники, отправившие форму на учебной странице"
            value={data?.events.submittedEmployees}
            subtitle="уникальных сотрудников"
            icon={KeyRound}
            loading={isLoading}
            unavailable={overviewIsError}
            tone="danger"
            to={`/reports${periodQuery}&filter=submitted`}
          />
          {/* Положительная метрика (в отличие от остальных — чем выше, тем
              лучше): сотрудник сам распознал подозрительное письмо. */}
          <StatCard
            title="Сообщили о фишинге"
            value={data?.events.reportedPhishing}
            subtitle="сообщений"
            icon={ShieldCheck}
            loading={isLoading}
            unavailable={overviewIsError}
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
              <CardDescription>
                Доля активных сотрудников, которым отправлено хотя бы одно письмо
              </CardDescription>
            </CardHeader>
            <CardContent>
              {analyticsLoading ? (
                <Skeleton className="h-[72px] w-full" />
              ) : analyticsIsError ? (
                <LoadError />
              ) : (
                <div className="flex items-center gap-4">
                  <CoverageRing percent={analytics?.coverage.percent ?? 0} />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="text-2xl font-semibold tabular-nums">
                        {countFormat.format(analytics?.coverage.sentTargets ?? 0)} из{' '}
                        {countFormat.format(analytics?.coverage.activeEmployees ?? 0)}
                      </span>
                      <span className="text-sm text-muted-foreground">активных сотрудников</span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      получили хотя бы одно письмо за выбранный период
                    </p>
                    {(analytics?.coverage.activeEmployees ?? 0) === 0 && (
                      <p className="mt-1 text-sm text-muted-foreground">
                        Нет активных сотрудников за период.
                      </p>
                    )}
                  </div>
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
              ) : analyticsIsError ? (
                <LoadError />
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

        <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                Отправлено писем по {analytics?.sentSeries?.granularity === 'month' ? 'месяцам' : 'неделям'}
              </CardTitle>
              <CardDescription>
                {analytics?.sentSeries?.granularity === 'month'
                  ? 'Разбивка по месяцам'
                  : 'Разбивка по неделям'}{' '}
                (UTC)
              </CardDescription>
            </CardHeader>
            <CardContent>
              {analyticsLoading ? (
                <Skeleton className="h-[250px] w-full" />
              ) : analyticsIsError ? (
                <LoadError className="h-[250px]" />
              ) : sentPoints.length === 0 || sentTotal === 0 ? (
                <EmptyTimelineState message="За выбранный период отправленных писем нет" />
              ) : (
                <ChartContainer config={SENT_CONFIG} className="h-[250px]">
                  <Recharts.BarChart data={sentPoints}>
                    <Recharts.CartesianGrid
                      strokeDasharray="3 3"
                      className="stroke-border"
                      vertical={false}
                    />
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
              ) : analyticsIsError ? (
                <LoadError />
              ) : offenders.length ? (
                <div className="flex flex-col gap-3">
                  <ul className="flex flex-col divide-y">
                    {offenders.slice(0, offenderLimit).map((o) => {
                      const secondary = [o.email, o.department].filter(Boolean).join(' · ')
                      return (
                        <li key={o.employeeId}>
                          <Link
                            to={`/employees/${o.employeeId}`}
                            className="-mx-2 flex items-start justify-between gap-3 rounded-md px-2 py-2 transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                          >
                            <div className="min-w-0">
                              <div className="truncate text-sm font-medium" title={o.fullName}>
                                {o.fullName}
                              </div>
                              <div
                                className="truncate text-xs text-muted-foreground"
                                title={secondary || undefined}
                              >
                                {secondary || '—'}
                              </div>
                            </div>
                            <div className="shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                              <div className="font-medium text-foreground">
                                {countFormat.format(o.incidents)}{' '}
                                {pluralRu(o.incidents, ['инцидент', 'инцидента', 'инцидентов'])}
                              </div>
                              <div>
                                {countFormat.format(o.campaigns)}{' '}
                                {pluralRu(o.campaigns, ['кампания', 'кампании', 'кампаний'])}
                              </div>
                            </div>
                          </Link>
                        </li>
                      )
                    })}
                  </ul>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="tabular-nums">
                      Показано {Math.min(offenderLimit, offenders.length)} из{' '}
                      {countFormat.format(offenderTotal)}
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {offenderLimit < offenders.length && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="min-h-9"
                          onClick={() =>
                            updateUi({
                              offenderLimit: Math.min(offenders.length, offenderLimit + WHOLE_DAYS),
                            })
                          }
                        >
                          Показать ещё
                        </Button>
                      )}
                      {offenderLimit > WHOLE_DAYS && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="min-h-9"
                          onClick={() => updateUi({ offenderLimit: WHOLE_DAYS })}
                        >
                          Свернуть
                        </Button>
                      )}
                      <Link
                        to={`/dashboard/users${periodQuery}`}
                        className="font-medium text-primary underline-offset-4 hover:underline"
                      >
                        Открыть срез по сотрудникам
                      </Link>
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  За выбранный период сотрудников с инцидентами в двух и более кампаниях нет.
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
              <CardDescription className="text-xs leading-relaxed">
                Итоговая стадия каждой цели, которой отправлено письмо за период. Один сотрудник в разных
                кампаниях может быть учтён несколько раз. Приоритет: ввод данных → жалоба → переход → обучение → открытие.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex-1">
              {analyticsLoading ? (
                <Skeleton className="h-[220px] w-full" />
              ) : analyticsIsError ? (
                <LoadError className="h-[220px]" />
              ) : (
                <div className="flex flex-col gap-3">
                  <DonutChart
                    centerLabel="целей с письмом"
                    data={stageData}
                    totalValue={analytics?.stagesTotal ?? stagesSum}
                    itemHref={stageHref}
                  />
                  <p className="text-xs text-muted-foreground">
                    Вне приоритета стадий: страницу предупреждения открыли{' '}
                    {countFormat.format(analytics?.actions.warningViewed ?? 0)}, обучение —{' '}
                    {countFormat.format(analytics?.actions.courseViewed ?? 0)} (открытие страницы курса).
                  </p>
                </div>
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
              ) : analyticsIsError ? (
                <LoadError className="min-h-[220px]" />
              ) : departments.length ? (
                <div className="flex flex-col gap-2">
                  <ul
                    className={
                      showAllDepartments
                        ? 'flex max-h-72 flex-col divide-y overflow-y-auto pr-1'
                        : 'flex flex-col divide-y'
                    }
                  >
                    {visibleDepartments.map((d) => (
                      <li
                        key={d.department}
                        className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0"
                      >
                        <span className="min-w-0 truncate text-sm" title={d.department}>
                          {d.department}
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                          {d.submitted} из {d.total} · {d.rate}%
                        </span>
                      </li>
                    ))}
                  </ul>
                  {departments.length > WHOLE_DAYS && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="tabular-nums">
                        Показано {visibleDepartments.length} из {departments.length}
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="min-h-9"
                        onClick={() => updateUi({ showAllDepartments: !showAllDepartments })}
                      >
                        {showAllDepartments ? 'Свернуть' : `Показать все (${departments.length})`}
                      </Button>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Пока никто не вводил данные на тестовых страницах.
                </p>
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
              ) : analyticsIsError ? (
                <LoadError className="min-h-[260px]" />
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
              <CardDescription>Сначала по числу введших данные, затем по числу событий</CardDescription>
            </CardHeader>
            <CardContent className="flex-1">
              {analyticsLoading ? (
                <Skeleton className="h-[220px] w-full" />
              ) : analyticsIsError ? (
                <LoadError className="min-h-[220px]" />
              ) : cities.length ? (
                <div className="flex flex-col gap-2">
                  <ul className="flex flex-col divide-y">
                    {visibleCities.map((c, i) => {
                      const place = [c.city, c.country].filter(Boolean).join(', ') || 'Неизвестно'
                      return (
                        <li
                          key={`${c.city}:${c.country}:${i}`}
                          className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0"
                        >
                          <span className="min-w-0 truncate text-sm" title={place}>
                            {place}
                          </span>
                          <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                            <span className="tabular-nums">{c.events} соб.</span>
                            {c.compromised > 0 && <Badge variant="destructive">{c.compromised} ввели</Badge>}
                          </span>
                        </li>
                      )
                    })}
                  </ul>
                  {cities.length > WHOLE_DAYS && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="tabular-nums">
                        Показано {visibleCities.length} из {cities.length} городов
                      </span>
                      <div className="flex items-center gap-2">
                        {cityLimit < cities.length && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="min-h-9"
                            onClick={() =>
                              updateUi({
                                cityLimit: Math.min(cities.length, cityLimit + WHOLE_DAYS),
                              })
                            }
                          >
                            Показать ещё
                          </Button>
                        )}
                        {cityLimit > WHOLE_DAYS && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="min-h-9"
                            onClick={() => updateUi({ cityLimit: WHOLE_DAYS })}
                          >
                            Свернуть
                          </Button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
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
          ) : timelineIsError ? (
            <EmptyTimelineState message="Не удалось загрузить динамику событий — нажмите «Повторить» выше" />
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
              <Recharts.LineChart data={timelineChart}>
                <Recharts.CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                <Recharts.XAxis
                  dataKey="label"
                  tick={{ fontSize: 12 }}
                  tickFormatter={(value: string) => String(value).slice(0, 5)}
                />
                <Recharts.YAxis tick={{ fontSize: 12 }} allowDecimals={false} />
                <Recharts.Tooltip content={<ChartTooltipContent />} />
                <Recharts.Legend
                  formatter={(value: string) =>
                    TIMELINE_CONFIG[value as keyof typeof TIMELINE_CONFIG]?.label ?? value
                  }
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

function CoverageRing({ percent }: { percent: number }) {
  const safe = Number.isFinite(percent) ? Math.max(0, percent) : 0
  const arc = Math.min(100, safe)
  const radius = 26
  const circumference = 2 * Math.PI * radius
  const label = `${numberFormat.format(safe)}%`
  return (
    <div
      className="relative size-16 shrink-0"
      role="img"
      aria-label={`Покрытие активных сотрудников письмом: ${label}`}
    >
      <svg viewBox="0 0 64 64" className="size-16 -rotate-90" aria-hidden="true">
        <circle
          cx="32"
          cy="32"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="6"
          className="text-muted"
        />
        <circle
          cx="32"
          cy="32"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - arc / 100)}
          className="text-primary"
        />
      </svg>
      <span
        className={cn(
          'absolute inset-0 flex items-center justify-center font-semibold tabular-nums',
          label.length > 5 ? 'text-[10px]' : 'text-xs',
        )}
      >
        {label}
      </span>
    </div>
  )
}

function LoadError({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        'flex min-h-24 items-center justify-center rounded-lg border border-dashed border-destructive/40 px-4 py-6 text-center text-sm text-muted-foreground',
        className,
      )}
    >
      Не удалось загрузить данные. Нажмите «Повторить» выше.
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
  subtitle,
  subtitleHint,
  icon: Icon,
  loading,
  unavailable,
  tone,
  to,
}: {
  title: string
  hint?: string
  value?: number
  subtitle?: string
  subtitleHint?: string
  icon: React.ElementType
  loading: boolean
  unavailable?: boolean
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
          <>
            <div className="text-3xl font-semibold tabular-nums">
              {unavailable ? '—' : countFormat.format(value ?? 0)}
            </div>
            {subtitle && (
              <p className="mt-1 text-xs text-muted-foreground" title={subtitleHint ?? subtitle}>
                {subtitle}
              </p>
            )}
          </>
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
