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
  {
    key: 'activeMembers',
    label: 'Участники',
    hint: 'Активные участники группы с учётом вложенных',
  },
  {
    key: 'incidentTargets',
    label: 'С инцидентом',
    hint: 'Уникальные активные сотрудники группы с инцидентом за период',
  },
  {
    key: 'incidents',
    label: 'Инциденты',
    hint: 'Уникальные пары «цель + кампания» по всем участникам группы, включая неактивных',
  },
  {
    key: 'rate',
    label: 'Rate, %',
    hint: 'Сотрудники с инцидентом / Активные участники × 100%',
  },
  {
    key: 'delta',
    label: 'Δ, п.п.',
    hint: 'Разница с предыдущим периодом в процентных пунктах; без полного периода сравнение не выполняется',
  },
  {
    key: 'share',
    label: 'Доля, %',
    hint: 'Доля инцидентов группы во всех инцидентах периода; у вложенных групп сумма долей по строкам может превышать 100%, так как группы пересекаются',
  },
]

const DELTA_UNAVAILABLE = 'Для выбранного периода предыдущий интервал не задан — сравнение не выполняется'

export function GroupStatsTable({ from, to, all = false }: { from: string; to: string; all?: boolean }) {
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
  const noDelta = all || !from || !to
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
        <Table>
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
            {!isLoading &&
              !isError &&
              items.map((row: GroupStatRow) => (
                <TableRow key={row.groupId} className="group">
                  <TableCell
                    className="sticky left-0 z-10 max-w-[260px] truncate bg-background font-medium group-hover:bg-muted/50"
                    title={row.groupName}
                  >
                    {row.groupName}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatNumber(row.activeMembers)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatNumber(row.incidentTargets)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatNumber(row.incidents)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatPercent(row.rate)}</TableCell>
                  <TableCell className="text-right">
                    {noDelta ? (
                      <span className="text-muted-foreground" title={DELTA_UNAVAILABLE}>
                        —
                      </span>
                    ) : (
                      <DeltaCell value={row.delta} unit="п.п." />
                    )}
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
