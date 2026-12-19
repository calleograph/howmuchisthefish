import { Link } from 'react-router-dom'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { DonutChart } from '@/components/analytics/DonutChart'
import { WorldMap } from '@/components/analytics/WorldMap'
import { REVIEW_STATUS_LABEL, type CampaignAnalytics } from '@/lib/analytics-types'

function geoLabel(row: { internal: boolean; city: string | null; country: string | null }) {
  if (row.internal) return 'Внутренняя сеть'
  return [row.city, row.country].filter(Boolean).join(', ') || '—'
}

export function CampaignAnalyticsSection({
  campaignId,
  analytics,
  loading,
}: {
  campaignId: string
  analytics?: CampaignAnalytics
  loading: boolean
}) {
  const departments = (analytics?.departments ?? []).filter((d) => d.submitted > 0)
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="text-lg font-semibold">Дашборд кампании</h2>
        <p className="text-sm text-muted-foreground">
          Действия участников, подразделения и география ввода данных
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card className="flex flex-col">
          <CardHeader>
            <CardTitle className="text-base">Действия</CardTitle>
            <CardDescription>Итоговая стадия каждого получателя</CardDescription>
          </CardHeader>
          <CardContent className="flex-1">
            {loading ? (
              <Skeleton className="h-[220px] w-full" />
            ) : (
              <DonutChart
                centerLabel="получателей"
                data={(analytics?.stages ?? []).map((s) => ({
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
                }))}
              />
            )}
          </CardContent>
        </Card>
        <Card className="flex flex-col">
          <CardHeader>
            <CardTitle className="text-base">По подразделениям</CardTitle>
            <CardDescription>Сколько сотрудников ввели данные</CardDescription>
          </CardHeader>
          <CardContent className="flex-1">
            {loading ? (
              <Skeleton className="h-[220px] w-full" />
            ) : (
              <DonutChart
                centerLabel="ввели данные"
                data={departments.map((d) => ({ label: d.department, value: d.submitted }))}
              />
            )}
          </CardContent>
        </Card>
      </div>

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
            ) : (
              <WorldMap points={analytics?.points ?? []} />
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
              ) : analytics?.cities.length ? (
                <ul className="flex flex-col divide-y">
                  {analytics.cities.slice(0, 6).map((c, i) => (
                    <li
                      key={`${c.city}:${c.country}:${i}`}
                      className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0"
                    >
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
              ) : analytics?.departments.length ? (
                <ul className="flex flex-col divide-y">
                  {analytics.departments.slice(0, 6).map((d) => (
                    <li key={d.department} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
                      <span className="min-w-0 truncate text-sm">{d.department}</span>
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                        {d.submitted} из {d.total} · {d.rate}%
                      </span>
                    </li>
                  ))}
                </ul>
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
            участника для просмотра (право secrets:reveal, с записью в аудит). Автоматическая проверка
            паролей не выполняется — статус проверки владелец выставляет вручную.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <Skeleton className="h-24 w-full" />
          ) : analytics?.compromised.length ? (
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
                {analytics.compromised.map((row) => (
                  <TableRow key={row.targetId}>
                    <TableCell>
                      <div className="font-medium">{row.fullName}</div>
                      <div className="text-xs text-muted-foreground">{row.email}</div>
                    </TableCell>
                    <TableCell className="text-sm">{row.department}</TableCell>
                    <TableCell className="text-sm">
                      <div>{geoLabel(row)}</div>
                      {row.ip && <div className="text-xs text-muted-foreground tabular-nums">{row.ip}</div>}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {row.credentials.length ? (
                          row.credentials.map((c) => (
                            <Badge key={c.id} variant="outline" className="font-mono text-[11px]">
                              {c.fieldName}
                            </Badge>
                          ))
                        ) : (
                          <span className="text-xs text-muted-foreground">без захвата значений</span>
                        )}
                      </div>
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
                      >
                        {REVIEW_STATUS_LABEL[row.reviewStatus] ?? row.reviewStatus}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        nativeButton={false}
                        render={
                          <Link to={`/campaigns/${campaignId}/participants/${row.targetId}`} />
                        }
                      >
                        Открыть
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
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
