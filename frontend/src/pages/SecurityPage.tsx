import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '@/lib/api'
import { useAuth } from '@/hooks/use-auth'
import { roleLabel } from '@/components/layout/AppLayout'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { toast } from 'sonner'

interface SessionInfo {
  id: string
  ip: string | null
  userAgent: string | null
  createdAt: string
  lastUsedAt: string
  expiresAt: string
  current: boolean
}

export default function SecurityPage() {
  const { user, reloadSession } = useAuth()
  const queryClient = useQueryClient()

  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [totpSetup, setTotpSetup] = useState<{ secret: string; otpauthUrl: string; qrDataUrl: string } | null>(null)
  const [totpCode, setTotpCode] = useState('')
  const [disableCode, setDisableCode] = useState('')

  const { data: sessions } = useQuery({
    queryKey: ['auth-sessions'],
    queryFn: () => api.get<SessionInfo[]>('/auth/sessions').then((r) => r.data),
  })

  const changePassword = useMutation({
    mutationFn: () => api.post('/auth/change-password', { currentPassword, newPassword }),
    onSuccess: () => {
      toast.success('Пароль изменён, остальные сессии отозваны')
      setCurrentPassword('')
      setNewPassword('')
      queryClient.invalidateQueries({ queryKey: ['auth-sessions'] })
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось сменить пароль')),
  })

  const setupTotp = useMutation({
    mutationFn: () => api.post('/auth/totp/setup').then((r) => r.data),
    onSuccess: (data) => setTotpSetup(data),
    onError: (err) => toast.error(errorMessage(err)),
  })

  const enableTotp = useMutation({
    mutationFn: () => api.post('/auth/totp/enable', { code: totpCode }),
    onSuccess: async () => {
      toast.success('Двухфакторная аутентификация включена')
      setTotpSetup(null)
      setTotpCode('')
      await reloadSession()
    },
    onError: (err) => toast.error(errorMessage(err, 'Неверный код')),
  })

  const disableTotp = useMutation({
    mutationFn: () => api.post('/auth/totp/disable', { code: disableCode }),
    onSuccess: async () => {
      toast.success('Двухфакторная аутентификация отключена')
      setDisableCode('')
      await reloadSession()
    },
    onError: (err) => toast.error(errorMessage(err, 'Неверный код')),
  })

  const revokeSession = useMutation({
    mutationFn: (id: string) => api.delete(`/auth/sessions/${id}`),
    onSuccess: () => {
      toast.success('Сессия отозвана')
      queryClient.invalidateQueries({ queryKey: ['auth-sessions'] })
    },
    onError: (err) => toast.error(errorMessage(err)),
  })

  const logoutAll = useMutation({
    mutationFn: () => api.post('/auth/logout-all').then((r) => r.data),
    onSuccess: (data) => {
      toast.success(`Отозвано сессий: ${data.revoked}`)
      queryClient.invalidateQueries({ queryKey: ['auth-sessions'] })
    },
    onError: (err) => toast.error(errorMessage(err)),
  })

  function onPasswordSubmit(e: FormEvent) {
    e.preventDefault()
    changePassword.mutate()
  }

  if (!user) return null
  const isSession = user.authType !== 'api_token'

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Безопасность аккаунта</h1>
        <p className="text-muted-foreground">
          {user.email} · {roleLabel(user.role)}
        </p>
      </div>

      {user.mfaPending && (
        <Card className="border-warning">
          <CardHeader>
            <CardTitle className="text-base">Требуется включить двухфакторную аутентификацию</CardTitle>
            <CardDescription>
              Для роли «Администратор» включён обязательный TOTP. Настройте его ниже, чтобы продолжить работу.
            </CardDescription>
          </CardHeader>
        </Card>
      )}

      {isSession && (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Двухфакторная аутентификация (TOTP)</CardTitle>
              <CardDescription>
                {user.mfaEnabled
                  ? 'Включена. При входе потребуется 6-значный код из приложения-аутентификатора.'
                  : 'Не включена. Рекомендуется для всех учётных записей.'}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {user.mfaEnabled ? (
                <div className="flex flex-col gap-2 sm:max-w-xs">
                  <Label htmlFor="disable-totp">Код для отключения</Label>
                  <div className="flex gap-2">
                    <Input
                      id="disable-totp"
                      inputMode="numeric"
                      maxLength={6}
                      value={disableCode}
                      onChange={(e) => setDisableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    />
                    <Button
                      variant="outline"
                      disabled={disableCode.length !== 6 || disableTotp.isPending}
                      onClick={() => disableTotp.mutate()}
                    >
                      Отключить
                    </Button>
                  </div>
                </div>
              ) : totpSetup ? (
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                  <img src={totpSetup.qrDataUrl} alt="QR-код для TOTP" className="size-[200px] rounded-md border bg-white p-2" />
                  <div className="flex flex-col gap-2">
                    <p className="text-sm">
                      Отсканируйте QR-код или введите секрет вручную:
                      <br />
                      <code className="rounded bg-muted px-1 py-0.5 text-xs break-all">{totpSetup.secret}</code>
                    </p>
                    <Label htmlFor="enable-totp">Код из приложения</Label>
                    <div className="flex gap-2">
                      <Input
                        id="enable-totp"
                        inputMode="numeric"
                        maxLength={6}
                        value={totpCode}
                        onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      />
                      <Button
                        disabled={totpCode.length !== 6 || enableTotp.isPending}
                        onClick={() => enableTotp.mutate()}
                      >
                        Включить
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <div>
                  <Button variant="outline" onClick={() => setupTotp.mutate()} disabled={setupTotp.isPending}>
                    Настроить TOTP
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Смена пароля</CardTitle>
              <CardDescription>Минимум 10 символов. Остальные сессии будут отозваны.</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={onPasswordSubmit} className="flex flex-col gap-3 sm:max-w-sm">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="current-password">Текущий пароль</Label>
                  <Input
                    id="current-password"
                    type="password"
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    required
                  />
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="new-password">Новый пароль</Label>
                  <Input
                    id="new-password"
                    type="password"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    required
                  />
                </div>
                <Button type="submit" disabled={changePassword.isPending || !currentPassword || newPassword.length < 10}>
                  {changePassword.isPending ? 'Сохранение…' : 'Сменить пароль'}
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">Активные сессии</CardTitle>
                <CardDescription>Устройства, где выполнен вход в ваш аккаунт.</CardDescription>
              </div>
              <Button variant="outline" onClick={() => logoutAll.mutate()} disabled={logoutAll.isPending}>
                Выйти на всех устройствах
              </Button>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {sessions?.map((s) => (
                <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3">
                  <div className="min-w-0 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{s.ip || 'IP неизвестен'}</span>
                      {s.current && <Badge variant="secondary">Текущая</Badge>}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">{s.userAgent || 'User-Agent неизвестен'}</div>
                    <div className="text-xs text-muted-foreground">
                      Вход: {new Date(s.createdAt).toLocaleString('ru-RU')} · Активность: {new Date(s.lastUsedAt).toLocaleString('ru-RU')}
                    </div>
                  </div>
                  {!s.current && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => revokeSession.mutate(s.id)}
                      disabled={revokeSession.isPending}
                    >
                      Завершить
                    </Button>
                  )}
                </div>
              ))}
              {sessions?.length === 0 && <p className="text-sm text-muted-foreground">Активных сессий нет.</p>}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  )
}
