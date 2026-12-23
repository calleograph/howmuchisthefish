import { lazy, Suspense, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { DonutChart, STAGE_COLORS } from '@/components/analytics/DonutChart'
import { REVIEW_STATUS_LABEL, type CampaignAnalytics } from '@/lib/analytics-types'

const WorldMap = lazy(() => import('@/components/analytics/WorldMap'))

function geoLabel(row: { internal: boolean; city: string | null; country: string | null }) {
  if (row.internal) return 'Внутренняя сеть'
  return [row.city, row.country].filter(Boolean).join(', ') || '—'
}

export function CampaignAnalyticsSection({
  campaignId,
  analytics,
  loading,
  onShowAllCaught,
}: {
  campaignId: string
  analytics?: CampaignAnalytics
  loading: boolean
  /** Переход к полному списку попавшихся в таблице участников кампании. */
  onShowAllCaught?: () => void
}) {
  const [showAllCities, setShowAllCities] = useState(false)
  const [showAllDepartments, setShowAllDepartments] = useState(false)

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
  const stageTotal = useMemo(() => stageData.reduce((sum, s) => sum + s.value, 0), [stageData])
  const mapPoints = useMemo(() => analytics?.points ?? [], [analytics])
  const cities = analytics?.cities ?? []
  const departments = analytics?.departments ?? []
  const visibleCities = showAllCities ? cities : cities.slice(0, 6)
  const visibleDepartments = showAllDepartments ? departments : departments.slice(0, 6)
  const compromised = analytics?.compromised ?? []
  const compromisedTotal = analytics?.compromisedTotal ?? compromised.length

  return (
    <section id="campaign-analytics" className="flex scroll-mt-4 flex-col gap-3">
      <div>
        <h2 className="text-lg font-semibold">Дашборд кампании</h2>
        <p className="text-sm text-muted-foreground">
          Действия участников, подразделения и география ввода данных
        </p>
      </div>

      <Card className="flex flex-col">
        <CardHeader>
          <CardTitle className="text-base">Действия</CardTitle>
          <CardDescription>
            Одна итоговая стадия на получателя. Приоритет: ввод данных → жалоба → переход → обучение → открытие.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex-1">
          {loading ? (
            <Skeleton className="h-[220px] w-full" />
          ) : (
            <div className="mx-auto flex w-full max-w-2xl flex-col gap-3">
              <DonutChart
                centerLabel="получателей"
                data={stageData}
                totalValue={analytics?.stagesTotal ?? stageTotal}
                emptyText="По кампании пока нет данных об активности"
              />
              <p className="text-xs text-muted-foreground">
                Вне приоритета стадий: страницу предупреждения открыли{' '}
                {(analytics?.actions.warningViewed ?? 0).toLocaleString('ru-RU')}, обучение —{' '}
                {(analytics?.actions.courseViewed ?? 0).toLocaleString('ru-RU')} (открытие страницы курса).
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Карта мира</CardTitle>
            <CardDescription>
              Откуда открывали письма и вводили данные. Внутренние IP не геолоцируются.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {loading ? (
              <Skeleton className="h-[260px] w-full" />
            ) : mapPoints.length > 0 ? (
              <Suspense fallback={<Skeleton className="h-[260px] w-full" />}>
                <WorldMap points={mapPoints} />
              </Suspense>
            ) : (
              <p className="text-sm text-muted-foreground">
                Нет событий с публичных IP. Внутренние адреса помечаются как «Внутренняя сеть».
              </p>
            )}
          </CardContent>
        </Card>
        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Города и страны</CardTitle>
            </CardHeader>
            <CardContent>
              {loading ? (
                <Skeleton className="h-24 w-full" />
              ) : cities.length ? (
                <>
                  <ul
                    className={
                      showAllCities
                        ? 'flex max-h-72 flex-col divide-y overflow-y-auto pr-1'
                        : 'flex flex-col divide-y'
                    }
                  >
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
                  {cities.length > 6 && (
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <span className="text-xs text-muted-foreground tabular-nums">
                        Показано {visibleCities.length} из {cities.length}
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="min-h-9"
                        onClick={() => setShowAllCities((v) => !v)}
                      >
                        {showAllCities ? 'Свернуть' : `Показать все (${cities.length})`}
                      </Button>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Нет событий с публичных IP. Внутренние адреса помечаются как «Внутренняя сеть».
                </p>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Подразделения</CardTitle>
            </CardHeader>
            <CardContent>
              {loading ? (
                <Skeleton className="h-24 w-full" />
              ) : departments.length ? (
                <>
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
                  {departments.length > 6 && (
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <span className="text-xs text-muted-foreground tabular-nums">
                        Показано {visibleDepartments.length} из {departments.length}
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="min-h-9"
                        onClick={() => setShowAllDepartments((v) => !v)}
                      >
                        {showAllDepartments ? 'Свернуть' : `Показать все (${departments.length})`}
                      </Button>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-sm text-muted-foreground">Нет данных по подразделениям.</p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Попавшиеся</CardTitle>
          <CardDescription>
            Сотрудники, введшие данные на тестовой странице. Значения полей скрыты — откройте активность
            участника для просмотра (право secrets:reveal, с записью в аудит). Автоматическая проверка паролей
            не выполняется — статус проверки владелец выставляет вручную.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <Skeleton className="h-24 w-full" />
          ) : compromised.length ? (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Сотрудник</TableHead>
                    <TableHead>Подразделение</TableHead>
                    <TableHead>Откуда</TableHead>
                    <TableHead>Что ввёл</TableHead>
                    <TableHead>Когда</TableHead>
                    <TableHead>Проверка</TableHead>
                    <TableHead className="text-right">Активность</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {compromised.map((row) => (
                    <TableRow key={row.targetId}>
                      <TableCell>
                        <div className="max-w-[180px] truncate font-medium" title={row.fullName}>
                          {row.fullName}
                        </div>
                        <div
                          className="max-w-[180px] truncate text-xs text-muted-foreground"
                          title={row.email ?? undefined}
                        >
                          {row.email ?? '—'}
                        </div>
                      </TableCell>
                      <TableCell className="max-w-[140px] truncate text-sm" title={row.department}>
                        {row.department}
                      </TableCell>
                      <TableCell className="max-w-[160px] text-sm">
                        <div className="truncate" title={geoLabel(row)}>
                          {geoLabel(row)}
                        </div>
                        {row.ip && (
                          <div className="truncate text-xs text-muted-foreground tabular-nums" title={row.ip}>
                            {row.ip}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        {row.credentials.length ? (
                          <Badge
                            variant="outline"
                            className="font-normal"
                            title={`Введены поля: ${row.credentials.map((c) => c.fieldName).join(', ')}`}
                          >
                            {row.credentials.length} пол.
                          </Badge>
                        ) : (
                          <span
                            className="text-xs text-muted-foreground"
                            title="Захват значений не выполнялся"
                          >
                            без захвата
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground tabular-nums">
                        {new Date(row.submittedAt).toLocaleString('ru-RU')}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            row.reviewStatus === 'ACTIVE'
                              ? 'destructive'
                              : row.reviewStatus === 'INACTIVE'
                                ? 'secondary'
                                : 'outline'
                          }
                          title={row.reviewStatus}
                        >
                          {REVIEW_STATUS_LABEL[row.reviewStatus] ?? row.reviewStatus}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          variant="outline"
                          size="sm"
                          className="min-h-9 px-2.5"
                          nativeButton={false}
                          render={<Link to={`/campaigns/${campaignId}/participants/${row.targetId}`} />}
                        >
                          Открыть
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {(compromisedTotal > compromised.length || onShowAllCaught) && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
                  <span className="tabular-nums">
                    Показано {compromised.length} из {compromisedTotal} введших данные
                  </span>
                  {onShowAllCaught && (
                    <Button variant="outline" size="sm" className="min-h-9" onClick={onShowAllCaught}>
                      Показать всех в списке участников
                    </Button>
                  )}
                </div>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              Пока никто не вводил данные на тестовой странице этой кампании.
            </p>
          )}
        </CardContent>
      </Card>
    </section>
  )
}
