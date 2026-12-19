import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, downloadFile } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { PageHeader } from '@/components/PageHeader'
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
  const [page, setPage] = useState(1)
  const pageSize = 50

  const { data, isLoading } = useQuery({
    queryKey: ['audit-logs', appliedAction, page],
    queryFn: () =>
      api
        .get<{ rows: AuditRow[]; total: number; page: number; pageSize: number }>('/audit-logs', {
          params: { action: appliedAction || undefined, page, pageSize },
        })
        .then((r) => r.data),
  })

  const totalPages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Журнал аудита"
        description="Действия пользователей, входы, экспорт и раскрытие данных"
        actions={
          <Button
            variant="outline"
            onClick={() => {
              const query = appliedAction ? `?action=${encodeURIComponent(appliedAction)}` : ''
              void downloadFile(`/audit-logs/export${query}`, 'audit-log.csv').catch(() =>
                toast.error('Не удалось выгрузить журнал'),
              )
            }}
          >
            <Download className="size-4" /> Экспорт CSV
          </Button>
        }
      />

      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          setPage(1)
          setAppliedAction(action)
        }}
      >
        <Input
          className="max-w-xs"
          placeholder="Фильтр по действию, например auth.login"
          value={action}
          onChange={(e) => setAction(e.target.value)}
        />
        <Button type="submit" variant="outline">
          <Search className="size-4" /> Найти
        </Button>
      </form>

      <Card>
        <Table>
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
            {data?.rows.map((row) => (
              <TableRow key={row.id}>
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
                <TableCell
                  className="max-w-[200px] truncate text-xs text-muted-foreground"
                  title={row.metadata ? JSON.stringify(row.metadata) : undefined}
                >
                  {row.metadata ? JSON.stringify(row.metadata) : ''}
                </TableCell>
              </TableRow>
            ))}
            {!isLoading && data?.rows.length === 0 && (
              <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground">Записей нет</TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </Card>

      <div className="flex items-center justify-between text-sm">
        <span className="text-muted-foreground">Всего: {data?.total ?? 0}</span>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Назад</Button>
          <span>{page} / {totalPages}</span>
          <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Вперёд</Button>
        </div>
      </div>
    </div>
  )
}
