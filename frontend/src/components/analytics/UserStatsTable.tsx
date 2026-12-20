import { Fragment, useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { api, errorMessage } from '@/lib/api'
import type { UserStatRow, UserStatSortBy, UserStatsFilter, UserStatsResponse } from '@/lib/analytics-types'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { DeltaCell, SortableHead, TablePagination } from './stats-helpers'
import { formatNumber, formatPercent, PAGE_SIZE } from './stats-format'

const COLUMNS: { key: UserStatSortBy; label: string; numeric?: boolean }[] = [
  { key: 'fullName', label: 'Сотрудник' },
  { key: 'incidents', label: 'Инциденты', numeric: true },
  { key: 'delta', label: 'Δ', numeric: true },
  { key: 'share', label: 'Доля', numeric: true },
  { key: 'rate', label: 'Rate', numeric: true },
  { key: 'sent', label: 'Отправлено', numeric: true },
  { key: 'opened', label: 'Открыто', numeric: true },
  { key: 'clicked', label: 'Переходы', numeric: true },
  { key: 'submitted', label: 'Формы', numeric: true },
  { key: 'reportedPhishing', label: 'Сообщили', numeric: true },
]

export function UserStatsTable({
  from,
  to,
  filter,
}: {
  from: string
  to: string
  filter?: UserStatsFilter
}) {
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [sortBy, setSortBy] = useState<UserStatSortBy>('incidents')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  const [page, setPage] = useState(1)

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 300)
    return () => clearTimeout(t)
  }, [search])

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['reports', 'user-stats', from, to, debouncedSearch, sortBy, sortDir, page, filter],
    queryFn: () =>
      api
        .get<UserStatsResponse>('/reports/user-stats', {
          params: {
            from: from || undefined,
            to: to || undefined,
            search: debouncedSearch || undefined,
            sortBy,
            sortDir,
            page,
            pageSize: PAGE_SIZE,
            filter: filter || undefined,
          },
        })
        .then((r) => r.data),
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
  const emptyMessage =
    debouncedSearch || search || filter ? 'Ничего не найдено' : 'За выбранный период инцидентов не найдено'

  return (
    <div className="flex flex-col gap-3">
      <div className="relative w-full sm:max-w-xs">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => {
            setSearch(e.target.value)
            setPage(1)
          }}
          placeholder="Поиск по сотрудникам"
          aria-label="Поиск по сотрудникам"
          className="min-h-11 pl-9"
        />
      </div>

      <Card className="overflow-visible">
        <Table className="min-w-[1000px]">
          <TableHeader>
            <TableRow>
              {COLUMNS.map((c, i) => (
                <Fragment key={c.key}>
                  <SortableHead
                    label={c.label}
                    column={c.key}
                    sortBy={sortBy}
                    sortDir={sortDir}
                    onSort={handleSort}
                    className={c.numeric ? 'text-right' : undefined}
                  />
                  {i === 0 && <TableHead className="h-auto px-2">Группы</TableHead>}
                </Fragment>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && (
              <TableRow>
                <TableCell colSpan={COLUMNS.length + 1} className="py-6 text-center text-muted-foreground">
                  Загрузка…
                </TableCell>
              </TableRow>
            )}
            {isError && !isLoading && (
              <TableRow>
                <TableCell colSpan={COLUMNS.length + 1} className="py-6 text-center text-destructive">
                  {errorMessage(error, 'Не удалось загрузить статистику по сотрудникам')}
                </TableCell>
              </TableRow>
            )}
            {!isLoading && !isError && items.length === 0 && (
              <TableRow>
                <TableCell colSpan={COLUMNS.length + 1} className="py-6 text-center text-muted-foreground">
                  {emptyMessage}
                </TableCell>
              </TableRow>
            )}
            {!isLoading && !isError && items.map((row: UserStatRow) => (
              <TableRow key={row.employeeId}>
                <TableCell className="min-w-56 whitespace-normal">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium">{row.fullName}</span>
                    {!row.isActive && <Badge variant="outline">Неактивен</Badge>}
                  </div>
                  <div className="text-sm text-muted-foreground">{row.email}</div>
                  {(row.department || row.position) && (
                    <div className="text-xs text-muted-foreground">
                      {[row.department, row.position].filter(Boolean).join(' · ')}
                    </div>
                  )}
                </TableCell>
                <TableCell className="max-w-60 whitespace-normal">
                  {row.groups.length ? (
                    <div className="flex flex-wrap gap-1">
                      {row.groups.map((g) => (
                        <Badge key={g} variant="secondary" className="font-normal">
                          {g}
                        </Badge>
                      ))}
                    </div>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className="text-right font-medium tabular-nums">{formatNumber(row.incidents)}</TableCell>
                <TableCell className="text-right">
                  <DeltaCell value={row.delta} />
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatPercent(row.share)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatPercent(row.rate)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatNumber(row.sent)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatNumber(row.opened)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatNumber(row.clicked)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {row.submitted > 0 ? (
                    <Badge variant="destructive" className="tabular-nums">{formatNumber(row.submitted)}</Badge>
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
            ))}
          </TableBody>
        </Table>
      </Card>

      <TablePagination page={page} total={data?.total ?? 0} onPage={setPage} />
    </div>
  )
}
