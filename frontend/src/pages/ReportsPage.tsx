import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { api, downloadFile, errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Badge } from '@/components/ui/badge'
import { X, Download } from 'lucide-react'
import { toast } from 'sonner'
import { ReportButton } from '@/components/ReportButton'
import { PageHeader } from '@/components/PageHeader'
import { MethodologyDialog } from '@/components/analytics/MethodologyDialog'
import { PeriodSelector } from '@/components/analytics/PeriodSelector'
import { buildPeriodQuery, usePeriodParams } from '@/components/analytics/period'
import { GroupStatsTable } from '@/components/analytics/GroupStatsTable'
import { UserStatsTable } from '@/components/analytics/UserStatsTable'
import type { UserStatsFilter } from '@/lib/analytics-types'

// Ключи — то, что DashboardPage.tsx передаёт в ссылке ?filter=; серверный
// /reports/user-stats оставляет сотрудников с соответствующим счётчиком > 0.
const FILTER_CONFIG: Record<UserStatsFilter, { label: string }> = {
  sent: { label: 'Отправлено (получили письмо)' },
  opened: { label: 'Открыли письмо' },
  clicked: { label: 'Перешли по ссылке' },
  submitted: { label: 'Отправили форму' },
  reportedPhishing: { label: 'Сообщили о фишинге' },
}

type ReportsTab = 'employees' | 'groups' | 'history'

export default function ReportsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const { from, to, setPeriod } = usePeriodParams({ defaultDays: 30 })
  const all = !from && !to
  const rawFilter = searchParams.get('filter')
  const filterKey =
    rawFilter && Object.prototype.hasOwnProperty.call(FILTER_CONFIG, rawFilter)
      ? (rawFilter as UserStatsFilter)
      : undefined
  const filter = filterKey ? FILTER_CONFIG[filterKey] : undefined
  const rawTab = searchParams.get('tab')
  const tab: ReportsTab = rawTab === 'groups' || rawTab === 'history' ? rawTab : 'employees'
  const [exporting, setExporting] = useState(false)

  const setTab = (value: string) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (value === 'groups' || value === 'history') next.set('tab', value)
        else next.delete('tab')
        return next
      },
      { replace: true },
    )
  }

  const resetFilter = () => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.delete('filter')
        return next
      },
      { replace: true },
    )
  }

  async function handleExport() {
    setExporting(true)
    try {
      await downloadFile(`/campaigns/export/stats${buildPeriodQuery(from, to)}`, 'campaign-stats.csv')
      toast.success('Сводка по кампаниям скачана')
    } catch (err) {
      toast.error(errorMessage(err, 'Не удалось скачать сводку'))
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Аналитика"
        description="Срезы по сотрудникам и группам"
        actions={
          <>
            {tab === 'employees' && filter && (
              <div className="flex min-h-11 items-center gap-2 rounded-lg border bg-muted/30 pr-1 pl-3 text-sm">
                <span className="text-muted-foreground">Фильтр:</span>
                <span className="font-medium">{filter.label}</span>
                <Button
                  variant="ghost"
                  size="icon"
                  className="min-h-11 min-w-11"
                  onClick={resetFilter}
                  aria-label="Сбросить фильтр"
                >
                  <X className="size-4" />
                </Button>
              </div>
            )}
            <MethodologyDialog />
            <ReportButton
              type="analytics"
              label="Отчёт по аналитике"
              filters={{
                from: from || undefined,
                to: to || undefined,
                ...(tab === 'employees' && filterKey ? { filter: filterKey } : {}),
              }}
            />
          </>
        }
      />

      {rawFilter && !filterKey && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          <span>
            Неизвестный фильтр «{rawFilter}» — показаны все сотрудники без фильтра.
          </span>
          <Button variant="outline" size="sm" className="min-h-9" onClick={resetFilter}>
            Сбросить фильтр
          </Button>
        </div>
      )}

      <PeriodSelector value={{ from, to }} onChange={setPeriod} allowAll />

      {tab === 'employees' && filter && (
        <p className="-mt-3 text-xs text-muted-foreground">
          Показаны сотрудники со счётчиком больше 0 за выбранный период (по людям, не по числу событий).
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          className="min-h-11"
          disabled={exporting}
          title="Только завершённые кампании за период"
          onClick={() => void handleExport()}
        >
          <Download className="size-4" />
          {exporting ? 'Экспорт…' : 'Экспорт завершённых кампаний (CSV)'}
        </Button>
      </div>

      <Tabs value={tab} onValueChange={(value) => setTab(typeof value === 'string' ? value : 'employees')}>
        <TabsList>
          <TabsTrigger value="employees">По сотрудникам</TabsTrigger>
          <TabsTrigger value="groups">По группам</TabsTrigger>
          <TabsTrigger value="history">История отчётов</TabsTrigger>
        </TabsList>
        <TabsContent value="employees">
          <UserStatsTable from={from} to={to} all={all} filter={filterKey} />
        </TabsContent>
        <TabsContent value="groups">
          <GroupStatsTable from={from} to={to} all={all} />
        </TabsContent>
        <TabsContent value="history">
          <ReportHistory />
        </TabsContent>
      </Tabs>
    </div>
  )
}

interface ReportJobRow {
  id: string
  type: string
  format: string
  filters?: Record<string, unknown> | null
  status: 'pending' | 'running' | 'done' | 'failed'
  createdAt: string
  finishedAt: string | null
  errorMessage: string | null
}

const JOB_STATUS_LABEL: Record<ReportJobRow['status'], string> = {
  pending: 'В очереди',
  running: 'Формируется',
  done: 'Готов',
  failed: 'Ошибка',
}

const REPORT_TYPE_LABEL: Record<string, string> = {
  overview: 'Обзор',
  campaigns: 'Кампании',
  employees: 'Сотрудники',
  groups: 'Группы',
  templates: 'Шаблоны',
  pages: 'Страницы',
  domains: 'Домены',
  smtp: 'SMTP',
  analytics: 'Аналитика',
  'audit-log': 'Журнал аудита',
}

const REPORT_FILTER_KEY_LABEL: Record<string, string> = {
  from: 'С',
  to: 'По',
  since: 'С',
  filter: 'Фильтр',
  search: 'Поиск',
  tab: 'Вкладка',
  status: 'Статус',
  department: 'Подразделение',
  group: 'Группа',
  format: 'Формат',
}

function reportFiltersText(filters: Record<string, unknown> | null | undefined) {
  if (!filters || typeof filters !== 'object') return 'за всё время'
  const from = typeof filters.from === 'string' ? filters.from : ''
  const to = typeof filters.to === 'string' ? filters.to : ''
  const parts: string[] = []
  if (from && to) parts.push(`${from} – ${to}`)
  else if (from) parts.push(`${REPORT_FILTER_KEY_LABEL.from} ${from}`)
  else if (to) parts.push(`${REPORT_FILTER_KEY_LABEL.to} ${to}`)
  else if (typeof filters.since === 'string' && filters.since)
    parts.push(`${REPORT_FILTER_KEY_LABEL.since} ${filters.since}`)
  else parts.push('за всё время')
  for (const [key, value] of Object.entries(filters)) {
    if (key === 'from' || key === 'to' || key === 'since') continue
    const label = REPORT_FILTER_KEY_LABEL[key] ?? key
    if (typeof value === 'string' && value.trim()) {
      const rendered =
        key === 'filter' && Object.prototype.hasOwnProperty.call(FILTER_CONFIG, value)
          ? FILTER_CONFIG[value as UserStatsFilter].label
          : value
      parts.push(`${label}: ${rendered}`)
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      parts.push(`${label}: ${value}`)
    }
  }
  return parts.join(' · ')
}

function ReportHistory() {
  const {
    data: jobs,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ['report-jobs'],
    queryFn: () => api.get<ReportJobRow[]>('/report-jobs').then((r) => r.data),
    refetchInterval: (q) =>
      q.state.data?.some((j) => j.status === 'pending' || j.status === 'running') ? 2000 : false,
    refetchIntervalInBackground: false,
  })
  return (
    <Card className="overflow-visible">
      <Table className="min-w-[760px]">
        <TableHeader>
          <TableRow>
            <TableHead>Раздел</TableHead>
            <TableHead>Период / условия</TableHead>
            <TableHead>Формат</TableHead>
            <TableHead>Статус</TableHead>
            <TableHead>Создан</TableHead>
            <TableHead className="text-right">Файл</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading && (
            <TableRow>
              <TableCell colSpan={6} className="py-6 text-center text-muted-foreground">
                Загрузка…
              </TableCell>
            </TableRow>
          )}
          {isError && !isLoading && (
            <TableRow>
              <TableCell colSpan={6} className="py-6 text-center text-destructive">
                {errorMessage(error, 'Не удалось загрузить историю отчётов')}{' '}
                <button type="button" className="underline" onClick={() => void refetch()}>
                  Повторить
                </button>
              </TableCell>
            </TableRow>
          )}
          {!isLoading && !isError && jobs?.length === 0 && (
            <TableRow>
              <TableCell colSpan={6} className="py-6 text-center text-muted-foreground">
                Отчётов пока не формировали — откройте любой раздел и нажмите «Отчёт».
              </TableCell>
            </TableRow>
          )}
          {!isLoading &&
            !isError &&
            jobs?.map((j) => (
              <TableRow key={j.id}>
                <TableCell className="font-medium">{REPORT_TYPE_LABEL[j.type] ?? j.type}</TableCell>
                <TableCell className="max-w-72 whitespace-normal text-muted-foreground">
                  {reportFiltersText(j.filters)}
                </TableCell>
                <TableCell>{j.format.toUpperCase()}</TableCell>
                <TableCell className="max-w-72 whitespace-normal">
                  <Badge variant={j.status === 'failed' ? 'destructive' : 'secondary'}>
                    {JOB_STATUS_LABEL[j.status] ?? j.status}
                  </Badge>
                  {j.status === 'failed' && j.errorMessage && (
                    <div className="mt-1 text-xs text-destructive">{j.errorMessage}</div>
                  )}
                </TableCell>
                <TableCell>{new Date(j.createdAt).toLocaleString('ru-RU')}</TableCell>
                <TableCell className="text-right">
                  {j.status === 'done' && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        downloadFile(`/report-jobs/${j.id}/download`, `${j.type}-report.${j.format}`)
                      }
                    >
                      <Download className="size-3.5" />
                      Скачать
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
        </TableBody>
      </Table>
    </Card>
  )
}
