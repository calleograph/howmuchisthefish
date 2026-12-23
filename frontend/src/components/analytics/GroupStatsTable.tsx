import { useEffect, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { api, errorMessage } from '@/lib/api'
import { cn } from '@/lib/utils'
import type { GroupStatRow, GroupStatSortBy, GroupStatsResponse } from '@/lib/analytics-types'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHeader, TableRow } from '@/components/ui/table'
import { DeltaCell, SortableHead, TablePagination } from './stats-helpers'
import { formatNumber, formatPercent, PAGE_SIZE } from './stats-format'

const COLUMNS: { key: GroupStatSortBy; label: string; hint?: string }[] = [
  { key: 'groupName', label: 'Группа' },
  { key: 'activeMembers', label: 'Активные участники' },
  { key: 'incidentTargets', label: 'Сотрудники с инцидентом' },
  { key: 'incidents', label: 'Инциденты' },
  { key: 'rate', label: 'Rate, % участников', hint: 'Активные сотрудники группы с инцидентом / активные участники группы × 100%' },
  { key: 'delta', label: 'Δ, п.п.', hint: 'Разница с предыдущим периодом в процентных пунктах; для «Всё время» — 0' },
  { key: 'share', label: 'Доля инцидентов, %', hint: 'Инциденты группы / все инциденты периода × 100%' },
]

export function GroupStatsTable({
  from,
  to,
  all = false,
}: {
  from: string
  to: string
  all?: boolean
}) {
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [sortBy, setSortBy] = useState<GroupStatSortBy>('rate')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  const resetKey = `${from}|${to}|${all ? '1' : '0'}|${debouncedSearch}`
  const [pageState, setPageState] = useState({ key: resetKey, page: 1 })
  const page = pageState.key === resetKey ? pageState.page : 1
  const setPage = (next: number) => setPageState({ key: resetKey, page: next })

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 300)
    return () => clearTimeout(t)
  }, [search])

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['reports', 'group-stats', from, to, all, debouncedSearch, sortBy, sortDir, page],
    queryFn: () =>
      api
        .get<GroupStatsResponse>('/reports/group-stats', {
          params: {
            from: from || undefined,
            to: to || undefined,
            all: all ? '1' : undefined,
            search: debouncedSearch || undefined,
            sortBy,
            sortDir,
            page,
            pageSize: PAGE_SIZE,
          },
        })
        .then((r) => r.data),
    placeholderData: keepPreviousData,
  })

  const handleSort = (column: string) => {
    const key = column as GroupStatSortBy
    if (key === sortBy) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortBy(key)
      setSortDir(key === 'groupName' ? 'asc' : 'desc')
    }
    setPage(1)
  }

  const items = data?.items ?? []
  const emptyMessage =
    debouncedSearch || search ? 'Ничего не найдено' : 'За выбранный период инцидентов не найдено'

  return (
    <div className="flex flex-col gap-3">
      <div className="relative w-full sm:max-w-xs">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Поиск по группам"
          aria-label="Поиск по группам"
          className="min-h-11 pl-9"
        />
      </div>

      <Card className="overflow-visible">
        <Table className="min-w-[860px]">
          <TableHeader>
            <TableRow>
              {COLUMNS.map((c, i) => (
                <SortableHead
                  key={c.key}
                  label={c.label}
                  column={c.key}
                  sortBy={sortBy}
                  sortDir={sortDir}
                  onSort={handleSort}
                  title={c.hint}
                  className={cn(
                    i === 0 ? 'sticky left-0 z-20 bg-background' : i > 0 ? 'text-right' : undefined,
                  )}
                />
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && (
              <TableRow>
                <TableCell colSpan={COLUMNS.length} className="py-6 text-center text-muted-foreground">
                  Загрузка…
                </TableCell>
              </TableRow>
            )}
            {isError && !isLoading && (
              <TableRow>
                <TableCell colSpan={COLUMNS.length} className="py-6 text-center text-destructive">
                  {errorMessage(error, 'Не удалось загрузить статистику по группам')}
                </TableCell>
              </TableRow>
            )}
            {!isLoading && !isError && items.length === 0 && (
              <TableRow>
                <TableCell colSpan={COLUMNS.length} className="py-6 text-center text-muted-foreground">
                  {emptyMessage}
                </TableCell>
              </TableRow>
            )}
            {!isLoading && !isError && items.map((row: GroupStatRow) => (
              <TableRow key={row.groupId} className="group">
                <TableCell className="sticky left-0 z-10 bg-background font-medium group-hover:bg-muted/50">
                  {row.groupName}
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatNumber(row.activeMembers)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatNumber(row.incidentTargets)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatNumber(row.incidents)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatPercent(row.rate)}</TableCell>
                <TableCell className="text-right">
                  <DeltaCell value={row.delta} unit="п.п." />
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatPercent(row.share)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>

      <TablePagination page={page} total={data?.total ?? 0} onPage={setPage} />
    </div>
  )
}
