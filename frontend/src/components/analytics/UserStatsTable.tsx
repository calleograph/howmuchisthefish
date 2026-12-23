import { useEffect, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { api, errorMessage } from '@/lib/api'
import type { UserStatRow, UserStatSortBy, UserStatsFilter, UserStatsResponse } from '@/lib/analytics-types'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { DeltaCell, SortableHead, TablePagination } from './stats-helpers'
import { formatNumber, formatPercent, PAGE_SIZE } from './stats-format'

const DELTA_UNAVAILABLE = 'Для выбранного периода предыдущий интервал не задан — сравнение не выполняется'

export function UserStatsTable({
  from,
  to,
  all = false,
  filter,
}: {
  from: string
  to: string
  all?: boolean
  filter?: UserStatsFilter
}) {
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [sortBy, setSortBy] = useState<UserStatSortBy>('incidents')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  const resetKey = `${from}|${to}|${all ? '1' : '0'}|${filter ?? ''}|${debouncedSearch}`
  const [pageState, setPageState] = useState({ key: resetKey, page: 1 })
  const page = pageState.key === resetKey ? pageState.page : 1
  const setPage = (next: number) => setPageState({ key: resetKey, page: next })

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 300)
    return () => clearTimeout(t)
  }, [search])

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['reports', 'user-stats', from, to, all, debouncedSearch, sortBy, sortDir, page, filter],
    queryFn: () =>
      api
        .get<UserStatsResponse>('/reports/user-stats', {
          params: {
            from: from || undefined,
            to: to || undefined,
            all: all ? '1' : undefined,
            search: debouncedSearch || undefined,
            sortBy,
            sortDir,
            page,
            pageSize: PAGE_SIZE,
            filter: filter || undefined,
          },
        })
        .then((r) => r.data),
    placeholderData: keepPreviousData,
  })

  const handleSort = (column: string) => {
    const key = column as UserStatSortBy
    if (key === sortBy) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortBy(key)
      setSortDir(key === 'fullName' || key === 'email' || key === 'department' ? 'asc' : 'desc')
    }
    setPage(1)
  }

  const items = data?.items ?? []
  const noDelta = all || !from || !to
  const emptyMessage =
    debouncedSearch || search || filter ? 'Ничего не найдено' : 'За выбранный период инцидентов не найдено'
  const headProps = {
    sortBy,
    sortDir,
    onSort: handleSort,
  }
  const numericCell = 'text-right tabular-nums'

  return (
    <div className="flex flex-col gap-3">
      <div className="relative w-full sm:max-w-xs">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Поиск по сотрудникам"
          aria-label="Поиск по сотрудникам"
          className="min-h-11 pl-9"
        />
      </div>

      <Card className="overflow-visible">
        <Table>
          <TableHeader>
            <TableRow>
              <SortableHead
                {...headProps}
                label="Сотрудник"
                column="fullName"
                className="sticky left-0 z-20 bg-background"
              />
              <TableHead className="h-auto px-2">Группы</TableHead>
              <SortableHead
                {...headProps}
                label="Инциденты"
                column="incidents"
                title="Уникальные пары «сотрудник + кампания» с переходом по ссылке или вводом данных"
                className="text-right"
              />
              <SortableHead
                {...headProps}
                label="Δ"
                column="delta"
                title="Изменение числа инцидентов к предыдущему равному периоду"
                className="text-right"
              />
              <SortableHead
                {...headProps}
                label="Доля, %"
                column="share"
                title="Инциденты сотрудника / все инциденты периода × 100%"
                className="text-right"
              />
              <TableHead
                className="text-right"
                title="Кампании, в которых сотруднику отправлено письмо за период (знаменатель Rate)"
              >
                Кампаний
              </TableHead>
              <SortableHead
                {...headProps}
                label="Rate, %"
                column="rate"
                title="Инциденты сотрудника / кампании с отправленным письмом × 100%"
                className="text-right"
              />
              <SortableHead
                {...headProps}
                label="Отправлено"
                column="sent"
                title="Отправлено писем за период"
                className="text-right"
              />
              <SortableHead
                {...headProps}
                label="Открыто"
                column="opened"
                title="Открытия писем за период"
                className="text-right"
              />
              <SortableHead
                {...headProps}
                label="Переходы"
                column="clicked"
                title="Переходы по ссылке за период"
                className="text-right"
              />
              <SortableHead
                {...headProps}
                label="Формы"
                column="submitted"
                title="Отправлено форм"
                className="text-right"
              />
              <SortableHead
                {...headProps}
                label="Жалобы"
                column="reportedPhishing"
                title="Сообщили о фишинге"
                className="text-right"
              />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && (
              <TableRow>
                <TableCell colSpan={12} className="py-6 text-center text-muted-foreground">
                  Загрузка…
                </TableCell>
              </TableRow>
            )}
            {isError && !isLoading && (
              <TableRow>
                <TableCell colSpan={12} className="py-6 text-center text-destructive">
                  {errorMessage(error, 'Не удалось загрузить статистику по сотрудникам')}
                </TableCell>
              </TableRow>
            )}
            {!isLoading && !isError && items.length === 0 && (
              <TableRow>
                <TableCell colSpan={12} className="py-6 text-center text-muted-foreground">
                  {emptyMessage}
                </TableCell>
              </TableRow>
            )}
            {!isLoading &&
              !isError &&
              items.map((row: UserStatRow) => {
                const groups = row.groups ?? []
                const visibleGroups = groups.slice(0, 1)
                const restGroups = groups.length - visibleGroups.length
                const allGroups = groups.join(', ')
                const employeeTitle = [row.fullName, row.department, row.position].filter(Boolean).join(' · ')
                return (
                  <TableRow key={row.employeeId} className="group">
                    <TableCell className="sticky left-0 z-10 bg-background group-hover:bg-muted/50">
                      <div className="w-[110px]">
                        <div className="flex items-center gap-1">
                          <span className="min-w-0 truncate font-medium" title={employeeTitle}>
                            {row.fullName}
                          </span>
                          {!row.isActive && (
                            <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px]">
                              Неактивен
                            </Badge>
                          )}
                        </div>
                        <div
                          className="truncate text-xs leading-snug text-muted-foreground"
                          title={row.email}
                        >
                          {row.email}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      {groups.length ? (
                        <div className="flex items-center gap-1" title={allGroups}>
                          {visibleGroups.map((g) => (
                            <Badge key={g} variant="secondary" className="max-w-[56px] font-normal" title={g}>
                              <span className="min-w-0 truncate">{g}</span>
                            </Badge>
                          ))}
                          {restGroups > 0 && (
                            <Badge variant="outline" className="font-normal" title={allGroups}>
                              +{restGroups}
                            </Badge>
                          )}
                        </div>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className={`${numericCell} font-medium`}>
                      {formatNumber(row.incidents)}
                    </TableCell>
                    <TableCell className="text-right">
                      {noDelta ? (
                        <span className="text-muted-foreground" title={DELTA_UNAVAILABLE}>
                          —
                        </span>
                      ) : (
                        <DeltaCell value={row.delta} />
                      )}
                    </TableCell>
                    <TableCell className={numericCell}>{formatPercent(row.share)}</TableCell>
                    <TableCell className={numericCell}>{formatNumber(row.campaignsReceived)}</TableCell>
                    <TableCell className={numericCell}>{formatPercent(row.rate)}</TableCell>
                    <TableCell className={numericCell}>{formatNumber(row.sent)}</TableCell>
                    <TableCell className={numericCell}>{formatNumber(row.opened)}</TableCell>
                    <TableCell className={numericCell}>{formatNumber(row.clicked)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.submitted > 0 ? (
                        <Badge variant="destructive" className="tabular-nums">
                          {formatNumber(row.submitted)}
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground">0</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.reportedPhishing > 0 ? (
                        <Badge className="bg-success text-success-foreground tabular-nums">
                          {formatNumber(row.reportedPhishing)}
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground">0</span>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
          </TableBody>
        </Table>
      </Card>

      {data && !isError && (
        <p className="text-sm text-muted-foreground tabular-nums">
          Всего инцидентов за период: {formatNumber(data.totalIncidents)} · Найдено сотрудников:{' '}
          {formatNumber(data.total)}
        </p>
      )}

      <TablePagination page={page} total={data?.total ?? 0} onPage={setPage} />
    </div>
  )
}
