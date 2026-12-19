import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '@/lib/api'
import { useAuth } from '@/hooks/use-auth'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { PageHeader } from '@/components/PageHeader'
import { Trash2 } from 'lucide-react'
import { toast } from 'sonner'

interface Entry {
  id: string
  email: string
  reason: string | null
  createdAt: string
}

export default function BlocklistPage() {
  const { hasPermission } = useAuth()
  const canManage = hasPermission('campaigns:manage')
  const queryClient = useQueryClient()
  const [email, setEmail] = useState('')
  const [reason, setReason] = useState('')

  const { data: entries } = useQuery({
    queryKey: ['blocklist'],
    queryFn: () => api.get<Entry[]>('/blocklist').then((r) => r.data),
  })

  const addMutation = useMutation({
    mutationFn: () => api.post('/blocklist', { email, reason: reason || undefined }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['blocklist'] })
      setEmail('')
      setReason('')
      toast.success('Адрес добавлен в чёрный список')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось добавить')),
  })

  const removeMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/blocklist/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['blocklist'] })
      toast.success('Удалено')
    },
    onError: (err) => toast.error(errorMessage(err)),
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
        <form onSubmit={onSubmit} className="flex flex-wrap gap-2">
          <Input
            type="email"
            required
            className="max-w-xs"
            placeholder="email@example.org"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <Input
            className="max-w-sm"
            placeholder="Причина (необязательно)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <Button type="submit" disabled={addMutation.isPending}>Добавить</Button>
        </form>
      )}

      <Card>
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
            {entries?.map((e) => (
              <TableRow key={e.id}>
                <TableCell className="font-medium">{e.email}</TableCell>
                <TableCell>{e.reason ?? '—'}</TableCell>
                <TableCell className="text-xs text-muted-foreground">{new Date(e.createdAt).toLocaleString('ru-RU')}</TableCell>
                {canManage && (
                  <TableCell className="text-right">
                    <Button variant="ghost" size="sm" onClick={() => removeMutation.mutate(e.id)}>
                      <Trash2 className="size-4 text-destructive" />
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            ))}
            {entries?.length === 0 && (
              <TableRow><TableCell colSpan={canManage ? 4 : 3} className="text-center text-muted-foreground">Список пуст</TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </Card>
    </div>
  )
}
