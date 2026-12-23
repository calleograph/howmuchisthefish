import { useEffect, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '@/lib/api'
import { useAuth } from '@/hooks/use-auth'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { PageHeader } from '@/components/PageHeader'
import { Trash2, Upload } from 'lucide-react'
import { toast } from 'sonner'

interface Entry {
  id: string
  email: string
  reason: string | null
  createdAt: string
}

interface BulkResult {
  created: number
  skipped: number
  total: number
}

export default function BlocklistPage() {
  const { hasPermission } = useAuth()
  const canManage = hasPermission('campaigns:manage')
  const queryClient = useQueryClient()
  const [email, setEmail] = useState('')
  const [reason, setReason] = useState('')
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [bulkText, setBulkText] = useState('')
  const [bulkReason, setBulkReason] = useState('')

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(search.trim()), 300)
    return () => window.clearTimeout(t)
  }, [search])

  const { data: entries, isLoading, isError, error } = useQuery({
    queryKey: ['blocklist', debouncedSearch],
    queryFn: () =>
      api
        .get<Entry[]>('/blocklist', {
          params: { search: debouncedSearch || undefined },
        })
        .then((r) => r.data),
  })

  const addMutation = useMutation({
    mutationFn: () => api.post('/blocklist', { email: email.trim(), reason: reason.trim() || undefined }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['blocklist'] })
      setEmail('')
      toast.success('Адрес добавлен в чёрный список')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось добавить адрес')),
  })

  const bulkMutation = useMutation({
    mutationFn: () =>
      api
        .post<BulkResult>('/blocklist/bulk', {
          text: bulkText,
          reason: bulkReason.trim() || undefined,
        })
        .then((r) => r.data),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['blocklist'] })
      setBulkText('')
      toast.success(`Добавлено: ${res.created}, пропущено: ${res.skipped} из ${res.total}`)
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось выполнить массовое добавление')),
  })

  const removeMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/blocklist/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['blocklist'] })
      toast.success('Удалено')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось удалить запись')),
  })

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    addMutation.mutate()
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Чёрный список"
        description="Адреса исключаются из новых кампаний и пропускаются перед отправкой писем"
      />

      {canManage && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Добавить один адрес</CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={onSubmit} className="flex flex-col gap-3">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="blocklist-email">Email</Label>
                  <Input
                    id="blocklist-email"
                    type="email"
                    required
                    placeholder="email@example.org"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="blocklist-reason">Причина (необязательно)</Label>
                  <Input
                    id="blocklist-reason"
                    placeholder="Например, тестовый стенд"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </div>
                <div>
                  <Button type="submit" disabled={addMutation.isPending || !email.trim()}>
                    {addMutation.isPending ? 'Добавление…' : 'Добавить'}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Массовое добавление</CardTitle>
              <CardDescription>
                Вставьте список адресов через пробел, запятую, точку с запятой или с новой строки.
                Дубли, существующие записи и некорректные адреса будут пропущены.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <Textarea
                aria-label="Список email-адресов для массового добавления"
                rows={4}
                placeholder={'a@example.org, b@example.org\nc@example.org'}
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
              />
              <Input
                aria-label="Общая причина для массового добавления (необязательно)"
                placeholder="Общая причина (необязательно)"
                value={bulkReason}
                onChange={(e) => setBulkReason(e.target.value)}
              />
              <div>
                <Button
                  variant="outline"
                  disabled={bulkMutation.isPending || !bulkText.trim()}
                  onClick={() => bulkMutation.mutate()}
                >
                  <Upload className="size-4" />
                  {bulkMutation.isPending ? 'Добавление…' : 'Добавить списком'}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <Input
          aria-label="Поиск в чёрном списке по email"
          placeholder="Поиск по email…"
          className="w-full sm:max-w-xs"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {debouncedSearch && (
          <p className="text-xs text-muted-foreground">
            Найдено записей: {entries?.length ?? 0}
          </p>
        )}
      </div>

      <Card>
        {isError && (
          <p className="m-3 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {errorMessage(error, 'Не удалось загрузить чёрный список')}
          </p>
        )}
        <Table className="min-w-[560px]">
          <TableHeader>
            <TableRow>
              <TableHead>Email</TableHead>
              <TableHead>Причина</TableHead>
              <TableHead>Добавлен</TableHead>
              {canManage && <TableHead className="text-right">Действия</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && (
              <TableRow>
                <TableCell colSpan={canManage ? 4 : 3} className="text-center text-muted-foreground">
                  Загрузка…
                </TableCell>
              </TableRow>
            )}
            {!isLoading && entries?.map((e) => (
              <TableRow key={e.id}>
                <TableCell className="font-medium">{e.email}</TableCell>
                <TableCell>{e.reason ?? '—'}</TableCell>
                <TableCell className="text-xs text-muted-foreground">{new Date(e.createdAt).toLocaleString('ru-RU')}</TableCell>
                {canManage && (
                  <TableCell className="text-right">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="min-h-11 min-w-11"
                      aria-label={`Удалить ${e.email} из чёрного списка`}
                      title="Удалить из чёрного списка"
                      disabled={removeMutation.isPending}
                      onClick={() => {
                        if (confirm(`Удалить ${e.email} из чёрного списка?`)) {
                          removeMutation.mutate(e.id)
                        }
                      }}
                    >
                      <Trash2 className="size-4 text-destructive" />
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            ))}
            {!isLoading && entries?.length === 0 && (
              <TableRow>
                <TableCell colSpan={canManage ? 4 : 3} className="text-center text-muted-foreground">
                  {debouncedSearch ? 'По запросу ничего не найдено' : 'Список пуст'}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Card>
    </div>
  )
}
