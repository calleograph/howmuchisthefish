import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '@/lib/api'
import { useAuth } from '@/hooks/use-auth'
import { roleLabel } from '@/components/layout/AppLayout'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { PageHeader } from '@/components/PageHeader'
import { Plus, Copy, KeyRound, ShieldOff, Trash2, UserCheck, UserX } from 'lucide-react'
import { toast } from 'sonner'

interface AdminUser {
  id: string
  email: string
  firstName: string
  lastName: string
  role: 'ADMIN' | 'OPERATOR' | 'VIEWER' | 'AUDITOR'
  isActive: boolean
  mfaEnabled: boolean
  lastLoginAt: string | null
  _count?: { sessions: number }
}

const ROLES = ['ADMIN', 'OPERATOR', 'VIEWER', 'AUDITOR'] as const

export default function UsersPage() {
  const { user: me, hasPermission } = useAuth()
  const canManage = hasPermission('users:manage')
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [email, setEmail] = useState('')
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [role, setRole] = useState<string>('VIEWER')
  const [password, setPassword] = useState('')
  const [resetLink, setResetLink] = useState<string | null>(null)

  const { data: users, isLoading } = useQuery({
    queryKey: ['users'],
    queryFn: () => api.get<AdminUser[]>('/users').then((r) => r.data),
  })

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['users'] })

  const createMutation = useMutation({
    mutationFn: () =>
      api
        .post('/users', { email, firstName, lastName, role, password: password || undefined })
        .then((r) => r.data),
    onSuccess: (created) => {
      invalidate()
      setOpen(false)
      setEmail('')
      setFirstName('')
      setLastName('')
      setPassword('')
      if (created.resetUrl) {
        setResetLink(created.resetUrl)
        toast.success('Пользователь создан. Передайте ему ссылку установки пароля.')
      } else {
        toast.success('Пользователь создан')
      }
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось создать пользователя')),
  })

  const updateMutation = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Record<string, unknown> }) =>
      api.patch(`/users/${id}`, patch),
    onSuccess: () => {
      invalidate()
      toast.success('Сохранено')
    },
    onError: (err) => toast.error(errorMessage(err)),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/users/${id}`),
    onSuccess: () => {
      invalidate()
      toast.success('Пользователь удалён')
    },
    onError: (err) => toast.error(errorMessage(err)),
  })

  const resetPassword = useMutation({
    mutationFn: (id: string) => api.post<{ resetUrl: string }>(`/users/${id}/reset-password`).then((r) => r.data),
    onSuccess: (data) => setResetLink(data.resetUrl),
    onError: (err) => toast.error(errorMessage(err)),
  })

  const resetTotp = useMutation({
    mutationFn: (id: string) => api.post(`/users/${id}/reset-totp`),
    onSuccess: () => {
      invalidate()
      toast.success('TOTP сброшен, сессии пользователя отозваны')
    },
    onError: (err) => toast.error(errorMessage(err)),
  })

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Пользователи"
        description="Учётные записи администраторов и роли"
        actions={
          canManage ? (
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogTrigger render={<Button><Plus className="size-4" />Новый пользователь</Button>} />
              <DialogContent className="sm:max-w-[460px]">
                <DialogHeader>
                  <DialogTitle>Новый пользователь</DialogTitle>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="u-email">Email</Label>
                    <Input id="u-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="flex flex-col gap-2">
                      <Label htmlFor="u-first">Имя</Label>
                      <Input id="u-first" value={firstName} onChange={(e) => setFirstName(e.target.value)} />
                    </div>
                    <div className="flex flex-col gap-2">
                      <Label htmlFor="u-last">Фамилия</Label>
                      <Input id="u-last" value={lastName} onChange={(e) => setLastName(e.target.value)} />
                    </div>
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label>Роль</Label>
                    <Select value={role} onValueChange={(v) => setRole(v ?? 'VIEWER')}>
                      <SelectTrigger><SelectValue>{(v: string) => roleLabel(v)}</SelectValue></SelectTrigger>
                      <SelectContent>
                        {ROLES.map((r) => (
                          <SelectItem key={r} value={r}>{roleLabel(r)}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="u-pass">Пароль (необязательно)</Label>
                    <Input id="u-pass" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Оставьте пустым — создадим ссылку установки пароля" />
                  </div>
                  <Button
                    onClick={() => createMutation.mutate()}
                    disabled={!email || !firstName || !lastName || createMutation.isPending}
                  >
                    {createMutation.isPending ? 'Сохранение…' : 'Создать'}
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
          ) : undefined
        }
      />

      {resetLink && (
        <Card className="border-primary/40">
          <CardContent className="flex flex-wrap items-center justify-between gap-2 py-4">
            <div className="min-w-0 text-sm">
              <div className="font-medium">Одноразовая ссылка (действует 1 час)</div>
              <code className="block break-all text-xs text-muted-foreground">{resetLink}</code>
            </div>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void navigator.clipboard?.writeText(resetLink)
                  toast.success('Скопировано')
                }}
              >
                <Copy className="size-4" /> Копировать
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setResetLink(null)}>Скрыть</Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Пользователь</TableHead>
              <TableHead>Роль</TableHead>
              <TableHead>Статус</TableHead>
              <TableHead>2FA</TableHead>
              <TableHead>Сессии</TableHead>
              <TableHead>Последний вход</TableHead>
              {canManage && <TableHead className="text-right">Действия</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {users?.map((u) => (
              <TableRow key={u.id}>
                <TableCell>
                  <div className="font-medium">{u.firstName} {u.lastName}</div>
                  <div className="text-xs text-muted-foreground">{u.email}</div>
                </TableCell>
                <TableCell>
                  {canManage && u.id !== me?.id ? (
                    <Select
                      value={u.role}
                      onValueChange={(v) => {
                        if (v && v !== u.role && confirm(`Изменить роль пользователя ${u.email} на «${roleLabel(v)}»?`)) {
                          updateMutation.mutate({ id: u.id, patch: { role: v } })
                        }
                      }}
                    >
                      <SelectTrigger className="w-[160px]" disabled={updateMutation.isPending}><SelectValue>{(v: string) => roleLabel(v)}</SelectValue></SelectTrigger>
                      <SelectContent>
                        {ROLES.map((r) => (
                          <SelectItem key={r} value={r}>{roleLabel(r)}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <div className="flex h-11 w-[160px] items-center px-3 text-sm">{roleLabel(u.role)}</div>
                  )}
                </TableCell>
                <TableCell>
                  <Badge variant={u.isActive ? 'secondary' : 'outline'}>{u.isActive ? 'Активен' : 'Отключён'}</Badge>
                </TableCell>
                <TableCell>
                  <Badge variant={u.mfaEnabled ? 'secondary' : 'outline'}>{u.mfaEnabled ? 'Включён' : 'Нет'}</Badge>
                </TableCell>
                <TableCell>{u._count?.sessions ?? 0}</TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString('ru-RU') : '—'}
                </TableCell>
                {canManage && (
                  <TableCell className="text-right">
                    {/* Фиксированная сетка слотов: иконки действий стоят строго
                        друг под другом во всех строках, даже если часть кнопок
                        недоступна (свой аккаунт, TOTP не включён). */}
                    <div className="ml-auto grid w-fit grid-cols-[repeat(4,44px)] items-center gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        title="Ссылка сброса пароля"
                        aria-label="Ссылка сброса пароля"
                        onClick={() => resetPassword.mutate(u.id)}
                      >
                        <KeyRound className="size-4" />
                      </Button>
                      {u.mfaEnabled ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          title="Сбросить TOTP"
                          aria-label="Сбросить TOTP"
                          disabled={resetTotp.isPending || updateMutation.isPending}
                          onClick={() => {
                            if (confirm(`Сбросить TOTP (двухфакторную защиту) для ${u.email}? Пользователю потребуется настроить её заново.`)) {
                              resetTotp.mutate(u.id)
                            }
                          }}
                        >
                          <ShieldOff className="size-4" />
                        </Button>
                      ) : (
                        <span aria-hidden="true" />
                      )}
                      {u.id !== me?.id ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          title={u.isActive ? 'Отключить' : 'Включить'}
                          aria-label={u.isActive ? 'Отключить' : 'Включить'}
                          disabled={updateMutation.isPending}
                          onClick={() => {
                            if (!u.isActive || confirm(`Отключить пользователя ${u.email}? Он потеряет доступ к системе, а его API-токены перестанут работать.`)) {
                              updateMutation.mutate({ id: u.id, patch: { isActive: !u.isActive } })
                            }
                          }}
                        >
                          {u.isActive ? <UserX className="size-4" /> : <UserCheck className="size-4" />}
                        </Button>
                      ) : (
                        <span aria-hidden="true" />
                      )}
                      {u.id !== me?.id ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          title="Удалить"
                          aria-label="Удалить"
                          disabled={deleteMutation.isPending}
                          onClick={() => {
                            if (confirm(`Удалить пользователя ${u.email}?`)) deleteMutation.mutate(u.id)
                          }}
                        >
                          <Trash2 className="size-4 text-destructive" />
                        </Button>
                      ) : (
                        <span aria-hidden="true" />
                      )}
                    </div>
                  </TableCell>
                )}
              </TableRow>
            ))}
            {!isLoading && users?.length === 0 && (
              <TableRow><TableCell colSpan={canManage ? 7 : 6} className="text-center text-muted-foreground">Нет пользователей</TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </Card>
    </div>
  )
}
