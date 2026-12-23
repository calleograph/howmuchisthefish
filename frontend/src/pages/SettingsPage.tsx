import { useState, type ReactElement } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '@/lib/api'
import { useAuth } from '@/hooks/use-auth'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Plus, Server, CheckCircle2, XCircle, Trash2, Pencil } from 'lucide-react'
import { toast } from 'sonner'
import { UpdateTab } from './settings/UpdateTab'
import { SystemTab } from './settings/SystemTab'
import { IntegrationsTab } from './settings/IntegrationsTab'
import { LearningTab } from './settings/LearningTab'
import { ReportButton } from '@/components/ReportButton'
import { PageHeader } from '@/components/PageHeader'

const SETTINGS_TABS = ['system', 'smtp', 'integrations', 'maintenance', 'update', 'learning'] as const
type SettingsTab = (typeof SETTINGS_TABS)[number]

interface SmtpConfig {
  id: string
  name: string
  host: string
  port: number
  secure: boolean
  username: string | null
  fromAddress: string
  maxPerMinute: number | null
  hasPassword: boolean
  lastTestOk: boolean | null
}

export default function SettingsPage() {
  const queryClient = useQueryClient()
  const { hasPermission } = useAuth()
  const canManageSmtp = hasPermission('smtp:manage')
  const canManageSettings = hasPermission('settings:manage')
  const canAdminUpdate = hasPermission('admin:update')
  const [searchParams, setSearchParams] = useSearchParams()
  const rawTab = searchParams.get('tab')
  const allowedTabs = SETTINGS_TABS.filter(
    (t) => (t !== 'maintenance' || canManageSettings) && (t !== 'update' || canAdminUpdate),
  )
  const tab: SettingsTab = (allowedTabs as readonly string[]).includes(rawTab ?? '')
    ? (rawTab as SettingsTab)
    : 'system'

  function setTab(next: string) {
    setSearchParams(
      (prev) => {
        const q = new URLSearchParams(prev)
        q.set('tab', next)
        return q
      },
      { replace: true },
    )
  }

  const { data: smtps, isLoading: smtpsLoading } = useQuery({
    queryKey: ['smtps'],
    queryFn: () => api.get<SmtpConfig[]>('/smtps').then((r) => r.data),
  })

  const testMutation = useMutation({
    mutationFn: ({ id, toAddress }: { id: string; toAddress: string }) =>
      api.post(`/smtps/${id}/test`, { toAddress }).then((r) => r.data),
    onSuccess: (result, vars) => {
      queryClient.invalidateQueries({ queryKey: ['smtps'] })
      if (result.ok) toast.success(`Тестовое письмо отправлено на ${vars.toAddress}`)
      else toast.error(`Ошибка подключения: ${result.error}`)
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось отправить тестовое письмо')),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/smtps/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['smtps'] })
      toast.success('SMTP-подключение удалено')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось удалить SMTP-подключение')),
  })

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Настройки"
        description="Системные настройки, SMTP, интеграции и обслуживание"
        actions={
          tab === 'smtp' ? (
            <>
              <ReportButton type="smtp" label="Отчёт по SMTP" />
              {canManageSmtp && (
                <SmtpDialog
                  trigger={
                    <Button>
                      <Plus className="size-4" />
                      Новое подключение
                    </Button>
                  }
                />
              )}
            </>
          ) : undefined
        }
      />

      <Tabs value={tab} onValueChange={(v) => setTab(v ?? 'system')}>
        <TabsList className="flex-wrap">
          <TabsTrigger value="system">Система</TabsTrigger>
          <TabsTrigger value="smtp">SMTP</TabsTrigger>
          <TabsTrigger value="integrations">Интеграции</TabsTrigger>
          {canManageSettings && <TabsTrigger value="maintenance">Обслуживание</TabsTrigger>}
          {canAdminUpdate && <TabsTrigger value="update">Обновление</TabsTrigger>}
          <TabsTrigger value="learning">Курс и предупреждение</TabsTrigger>
        </TabsList>

        <TabsContent value="system">
          <SystemTab />
        </TabsContent>

        <TabsContent value="integrations">
          <IntegrationsTab />
        </TabsContent>

        <TabsContent value="smtp" className="flex flex-col gap-4">
          {smtpsLoading && <p className="text-sm text-muted-foreground">Загрузка…</p>}
          {!smtpsLoading && smtps?.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {canManageSmtp
                ? 'SMTP-подключений пока нет — добавьте первое.'
                : 'SMTP-подключений пока нет.'}
            </p>
          )}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {smtps?.map((smtp) => (
              <Card key={smtp.id} className="h-full">
                <CardHeader className="flex flex-row items-center justify-between pb-2">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Server className="size-4" />
                    {smtp.name}
                  </CardTitle>
                  {smtp.lastTestOk === true && <CheckCircle2 className="size-4 text-success" />}
                  {smtp.lastTestOk === false && <XCircle className="size-4 text-destructive" />}
                </CardHeader>
                <CardContent className="flex flex-1 flex-col gap-2">
                  <p className="text-sm text-muted-foreground">
                    {smtp.host}:{smtp.port} {smtp.secure && <Badge variant="outline">TLS</Badge>}
                  </p>
                  <p className="text-sm">От: {smtp.fromAddress}</p>
                  {smtp.maxPerMinute ? (
                    <p className="text-sm text-muted-foreground">Лимит профиля: {smtp.maxPerMinute} писем/мин</p>
                  ) : null}
                  {canManageSmtp && (
                    <div className="mt-auto flex flex-col gap-2 pt-1">
                      <TestButton
                        pending={testMutation.isPending && testMutation.variables?.id === smtp.id}
                        onTest={(toAddress) => testMutation.mutate({ id: smtp.id, toAddress })}
                      />
                      <div className="flex flex-wrap gap-2">
                        <SmtpDialog
                          smtp={smtp}
                          trigger={
                            <Button variant="outline" size="sm">
                              <Pencil className="size-3.5" /> Изменить
                            </Button>
                          }
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={deleteMutation.isPending && deleteMutation.variables === smtp.id}
                          onClick={() => {
                            if (!window.confirm(`Удалить SMTP-подключение «${smtp.name}»?`)) return
                            deleteMutation.mutate(smtp.id)
                          }}
                        >
                          <Trash2 className="size-4 text-destructive" /> Удалить
                        </Button>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        </TabsContent>

        {canManageSettings && (
          <TabsContent value="maintenance">
            <MaintenanceTab />
          </TabsContent>
        )}

        {canAdminUpdate && (
          <TabsContent value="update">
            <UpdateTab />
          </TabsContent>
        )}

        <TabsContent value="learning">
          <LearningTab />
        </TabsContent>
      </Tabs>
    </div>
  )
}

function SmtpDialog({ smtp, trigger }: { smtp?: SmtpConfig; trigger: ReactElement }) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(smtp?.name ?? '')
  const [host, setHost] = useState(smtp?.host ?? '')
  const [port, setPort] = useState(String(smtp?.port ?? 587))
  const [secure, setSecure] = useState(smtp?.secure ?? true)
  const [username, setUsername] = useState(smtp?.username ?? '')
  const [password, setPassword] = useState('')
  const [fromAddress, setFromAddress] = useState(smtp?.fromAddress ?? '')
  const [maxPerMinute, setMaxPerMinute] = useState(smtp?.maxPerMinute ? String(smtp.maxPerMinute) : '')

  function resetForm() {
    setName(smtp?.name ?? '')
    setHost(smtp?.host ?? '')
    setPort(String(smtp?.port ?? 587))
    setSecure(smtp?.secure ?? true)
    setUsername(smtp?.username ?? '')
    setPassword('')
    setFromAddress(smtp?.fromAddress ?? '')
    setMaxPerMinute(smtp?.maxPerMinute ? String(smtp.maxPerMinute) : '')
  }

  function handleOpenChange(next: boolean) {
    resetForm()
    setOpen(next)
  }

  const saveMutation = useMutation({
    mutationFn: () => {
      const payload = {
        name,
        host,
        port: Number(port),
        secure,
        username: smtp ? username.trim() : username.trim() || undefined,
        fromAddress,
        maxPerMinute: maxPerMinute.trim() ? Number(maxPerMinute) : undefined,
        ...(password ? { password } : {}),
      }
      return smtp ? api.patch(`/smtps/${smtp.id}`, payload) : api.post('/smtps', payload)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['smtps'] })
      toast.success(smtp ? 'SMTP-подключение обновлено' : 'SMTP-подключение добавлено')
      resetForm()
      setOpen(false)
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось сохранить')),
  })

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger render={trigger} />
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-[460px]">
        <DialogHeader className="flex-none pr-8">
          <DialogTitle>{smtp ? 'Редактирование SMTP-подключения' : 'Новое SMTP-подключение'}</DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
          <Field label="Название" value={name} onChange={setName} />
          <Field label="Хост" value={host} onChange={setHost} placeholder="smtp.example.com" />
          <Field label="Порт" value={port} onChange={setPort} />
          <div className="flex items-center gap-2">
            <Switch checked={secure} onCheckedChange={setSecure} />
            <Label>TLS/STARTTLS</Label>
          </div>
          <Field label="Пользователь (опционально)" value={username} onChange={setUsername} />
          <Field
            label={smtp ? 'Пароль (оставьте пустым, чтобы не менять)' : 'Пароль (опционально)'}
            value={password}
            onChange={setPassword}
            type="password"
          />
          <Field
            label="Адрес отправителя"
            value={fromAddress}
            onChange={setFromAddress}
            placeholder="security-training@example.local"
          />
          <Field
            label="Лимит писем в минуту через профиль (опционально)"
            value={maxPerMinute}
            onChange={setMaxPerMinute}
            placeholder="например 60"
          />
        </div>
        <div className="flex flex-none flex-wrap items-center justify-end gap-2 border-t pt-3">
          <Button
            onClick={() => saveMutation.mutate()}
            disabled={!name || !host || !fromAddress || saveMutation.isPending}
          >
            {saveMutation.isPending ? 'Сохранение…' : 'Сохранить'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

const PURGE_TARGET_LABEL: Record<string, string> = {
  audit_logs: 'Журнал действий администраторов',
  campaign_events: 'События кампаний (открытия, переходы, отправки форм)',
}

function MaintenanceTab() {
  const [target, setTarget] = useState<'audit_logs' | 'campaign_events'>('campaign_events')
  const [olderThanDays, setOlderThanDays] = useState('90')
  const [confirmOpen, setConfirmOpen] = useState(false)

  const days = Number(olderThanDays) || 0
  const { data: preview, isFetching: previewLoading } = useQuery({
    queryKey: ['maintenance', 'purge-preview', target, days],
    queryFn: () =>
      api
        .get<{ count: number }>('/admin/maintenance/purge-preview', { params: { target, olderThanDays: days } })
        .then((r) => r.data),
    enabled: days > 0,
  })

  const purgeMutation = useMutation({
    mutationFn: () => api.delete<{ deleted: number }>('/admin/maintenance/purge', { data: { target, olderThanDays: days } }),
    onSuccess: (res) => {
      toast.success(`Удалено записей: ${res.data.deleted}`)
      setConfirmOpen(false)
    },
    onError: (err: any) => toast.error(err.response?.data?.message ?? 'Не удалось удалить записи'),
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Очистка старых записей журнала</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          Удаляет записи старше указанного срока. Это ручное, по требованию, решение — полноценная настраиваемая
          политика хранения появится позже. Операция необратима.
        </p>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_auto]">
          <div className="flex flex-col gap-2">
            <Label>Что очистить</Label>
            <Select value={target} onValueChange={(v) => setTarget((v as typeof target) ?? 'campaign_events')}>
              <SelectTrigger>
                <SelectValue placeholder="Выберите">
                  {(v: string) => PURGE_TARGET_LABEL[v] ?? v}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {Object.entries(PURGE_TARGET_LABEL).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="purge-days">Старше, дней</Label>
            <Input
              id="purge-days"
              type="number"
              min={1}
              className="w-28"
              value={olderThanDays}
              onChange={(e) => setOlderThanDays(e.target.value)}
            />
          </div>
        </div>

        <p className="text-sm">
          {previewLoading
            ? 'Подсчёт…'
            : preview
              ? `Будет удалено записей: ${preview.count}`
              : 'Укажите срок, чтобы увидеть количество записей под удаление'}
        </p>

        <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <DialogTrigger
            render={
              <Button variant="destructive" disabled={!preview || preview.count === 0} className="w-fit">
                <Trash2 className="size-4" />
                Удалить
              </Button>
            }
          />
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Подтвердите удаление</DialogTitle>
            </DialogHeader>
            <div className="flex flex-col gap-4">
              <p className="text-sm">
                Будет безвозвратно удалено <strong>{preview?.count ?? 0}</strong> записей
                («{PURGE_TARGET_LABEL[target]}», старше {days} дней). Это действие нельзя отменить.
              </p>
              <Button variant="destructive" onClick={() => purgeMutation.mutate()} disabled={purgeMutation.isPending}>
                {purgeMutation.isPending ? 'Удаление…' : 'Да, удалить безвозвратно'}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  )
}

function Field({
  label,
  value,
  onChange,
  type = 'text',
  placeholder,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  type?: string
  placeholder?: string
}) {
  return (
    <div className="flex flex-col gap-2">
      <Label>{label}</Label>
      <Input
        type={type}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
      />
    </div>
  )
}

function TestButton({ onTest, pending }: { onTest: (toAddress: string) => void; pending?: boolean }) {
  const [toAddress, setToAddress] = useState('')
  const trimmed = toAddress.trim()
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)
  return (
    <div className="flex flex-col gap-1">
      <div className="flex gap-2">
        <Input
          placeholder="test@example.local"
          aria-label="Email для тестового письма SMTP"
          value={toAddress}
          onChange={(e) => setToAddress(e.target.value)}
          className="min-h-11"
          aria-invalid={trimmed !== '' && !valid}
        />
        <Button size="sm" variant="outline" disabled={!valid || pending} onClick={() => onTest(trimmed)}>
          {pending ? 'Отправка…' : 'Тест'}
        </Button>
      </div>
      {trimmed !== '' && !valid && <p className="text-xs text-destructive">Укажите корректный email</p>}
    </div>
  )
}
