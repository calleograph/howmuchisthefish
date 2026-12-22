import { Fragment, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, downloadFile, errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { PageHeader } from '@/components/PageHeader'
import { ReportButton } from '@/components/ReportButton'
import { Download, Search } from 'lucide-react'
import { toast } from 'sonner'

interface AuditRow {
  id: string
  action: string
  entityType: string
  entityId: string | null
  metadata: Record<string, unknown> | null
  ipAddress: string | null
  createdAt: string
  user: { email: string; firstName: string; lastName: string } | null
}

export default function AuditLogPage() {
  const [action, setAction] = useState('')
  const [appliedAction, setAppliedAction] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [appliedFrom, setAppliedFrom] = useState('')
  const [appliedTo, setAppliedTo] = useState('')
  const [page, setPage] = useState(1)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const pageSize = 50

  const fromIso = appliedFrom ? `${appliedFrom}T00:00:00.000Z` : undefined
  const toIso = appliedTo ? `${appliedTo}T23:59:59.999Z` : undefined

  const { data, isLoading, error } = useQuery({
    queryKey: ['audit-logs', { action: appliedAction, from: appliedFrom, to: appliedTo, page }],
    queryFn: () =>
      api
        .get<{ rows: AuditRow[]; total: number; page: number; pageSize: number }>('/audit-logs', {
          params: {
            action: appliedAction || undefined,
            from: fromIso,
            to: toIso,
            page,
            pageSize,
          },
        })
        .then((r) => r.data),
  })

  const totalPages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1
  const hasAppliedFilters = !!(appliedAction || appliedFrom || appliedTo)

  function applyFilters(e: React.FormEvent) {
    e.preventDefault()
    if (dateFrom && dateTo && dateFrom > dateTo) {
      toast.error('Дата «С» позже даты «По» — проверьте период')
      return
    }
    setAppliedAction(action.trim())
    setAppliedFrom(dateFrom)
    setAppliedTo(dateTo)
    setPage(1)
    setExpandedId(null)
  }

  function resetFilters() {
    setAction('')
    setDateFrom('')
    setDateTo('')
    setAppliedAction('')
    setAppliedFrom('')
    setAppliedTo('')
    setPage(1)
    setExpandedId(null)
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Журнал аудита"
        description="Действия пользователей, входы, экспорт и раскрытие данных"
        actions={
          <>
            <ReportButton
              type="audit-log"
              label="Отчёт по журналу"
              filters={{
                ...(appliedAction ? { action: appliedAction } : {}),
                ...(fromIso ? { from: fromIso } : {}),
                ...(toIso ? { to: toIso } : {}),
              }}
            />
            <Button
              variant="outline"
              onClick={() => {
                const query = new URLSearchParams()
                if (appliedAction) query.set('action', appliedAction)
                if (fromIso) query.set('from', fromIso)
                if (toIso) query.set('to', toIso)
                const qs = query.toString()
                void downloadFile(`/audit-logs/export${qs ? `?${qs}` : ''}`, 'audit-log.csv').catch((err) =>
                  toast.error(errorMessage(err, 'Не удалось выгрузить журнал')),
                )
              }}
            >
              <Download className="size-4" /> Экспорт CSV
            </Button>
          </>
        }
      />

      <form className="flex flex-wrap items-end gap-2" onSubmit={applyFilters}>
        <Input
          className="max-w-xs"
          aria-label="Фильтр по действию"
          placeholder="Фильтр по действию, например auth.login"
          value={action}
          onChange={(e) => setAction(e.target.value)}
        />
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          С
          <Input
            type="date"
            aria-label="Дата с"
            className="w-auto"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          По
          <Input
            type="date"
            aria-label="Дата по"
            className="w-auto"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
          />
        </label>
        <Button type="submit" variant="outline">
          <Search className="size-4" /> Найти
        </Button>
        {hasAppliedFilters && (
          <Button type="button" variant="ghost" onClick={resetFilters}>
            Сбросить
          </Button>
        )}
      </form>

      <Card className="overflow-visible">
        <Table className="min-w-[720px]">
          <TableHeader>
            <TableRow>
              <TableHead>Дата</TableHead>
              <TableHead>Действие</TableHead>
              <TableHead>Пользователь</TableHead>
              <TableHead>Объект</TableHead>
              <TableHead>IP</TableHead>
              <TableHead>Детали</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && (
              <TableRow>
                <TableCell colSpan={6} className="text-center text-muted-foreground">
                  Загрузка…
                </TableCell>
              </TableRow>
            )}
            {error && (
              <TableRow>
                <TableCell colSpan={6} className="text-center text-destructive">
                  {errorMessage(error, 'Не удалось загрузить журнал аудита')}
                </TableCell>
              </TableRow>
            )}
            {!isLoading && !error && data?.rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="text-center text-muted-foreground">
                  Записей нет
                </TableCell>
              </TableRow>
            )}
            {data?.rows.map((row) => {
              const expanded = expandedId === row.id
              return (
                <Fragment key={row.id}>
                  <TableRow>
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                      {new Date(row.createdAt).toLocaleString('ru-RU')}
                    </TableCell>
                    <TableCell className="max-w-[240px] truncate font-mono text-xs" title={row.action}>
                      {row.action}
                    </TableCell>
                    <TableCell className="max-w-[180px] truncate text-xs" title={row.user?.email ?? undefined}>
                      {row.user?.email ?? (row.metadata?.actor as string | undefined) ?? '—'}
                    </TableCell>
                    <TableCell className="max-w-[150px] truncate text-xs">
                      {row.entityType}
                      {row.entityId ? <span className="text-muted-foreground"> · {row.entityId.slice(0, 8)}…</span> : null}
                    </TableCell>
                    <TableCell className="text-xs tabular-nums">{row.ipAddress ?? '—'}</TableCell>
                    <TableCell className="text-xs">
                      {row.metadata ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="min-h-9"
                          aria-expanded={expanded}
                          onClick={() => setExpandedId(expanded ? null : row.id)}
                        >
                          {expanded ? 'Скрыть' : 'Показать'}
                        </Button>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                  {expanded && row.metadata && (
                    <TableRow>
                      <TableCell colSpan={6} className="bg-muted/30">
                        <pre className="max-h-64 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap break-words">
                          <code>{JSON.stringify(row.metadata, null, 2)}</code>
                        </pre>
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              )
            })}
          </TableBody>
        </Table>
      </Card>

      <div className="flex items-center justify-between text-sm">
        <span className="text-muted-foreground">Всего: {data?.total ?? 0}</span>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => {
              setPage((p) => Math.max(1, p - 1))
              setExpandedId(null)
            }}
          >
            Назад
          </Button>
          <span>{page} / {totalPages}</span>
          <Button
            variant="outline"
            size="sm"
            disabled={page >= totalPages}
            onClick={() => {
              setPage((p) => Math.min(totalPages, p + 1))
              setExpandedId(null)
            }}
          >
            Вперёд
          </Button>
        </div>
      </div>
    </div>
  )
}
