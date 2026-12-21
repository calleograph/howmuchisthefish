import { useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '@/lib/api'
import { useAuth } from '@/hooks/use-auth'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Plus, Copy, Trash2, Play, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'

const ALL_SCOPES = [
  'campaigns:read',
  'campaigns:manage',
  'employees:read',
  'employees:manage',
  'content:read',
  'content:manage',
  'analytics:read',
  'reports:export',
  'delivery:manage',
  'integrations:read',
]

interface ApiToken {
  id: string
  name: string
  prefix: string
  scopes: string[]
  createdAt: string
  lastUsedAt: string | null
  revokedAt: string | null
  expiresAt: string | null
}

interface WebhookEndpoint {
  id: string
  name: string
  url: string
  events: string[]
  isActive: boolean
}

interface WebhookDelivery {
  id: string
  event: string
  status: string
  attempts: number
  lastStatusCode: number | null
  lastError: string | null
  createdAt: string
  endpoint: { name: string; url: string }
}

interface SyncSource {
  id: string
  name: string
  type: 'LDAP' | 'ODATA'
  config: Record<string, unknown>
  hasSecret: boolean
  isActive: boolean
  lastRunAt: string | null
  lastStatus: string | null
  lastError: string | null
}

const LDAP_TEMPLATE = JSON.stringify(
  {
    url: 'ldaps://ldap.example.org:636',
    bindDn: 'cn=svc,dc=example,dc=org',
    baseDn: 'dc=example,dc=org',
    userFilter: '(&(objectClass=person)(mail=*))',
    attributes: { email: 'mail', firstName: 'givenName', lastName: 'sn', department: 'department', position: 'title', group: 'department' },
  },
  null,
  2,
)
const ODATA_TEMPLATE = JSON.stringify(
  { url: 'https://directory.example.org/odata/Users', emailField: 'email', firstNameField: 'firstName', lastNameField: 'lastName', departmentField: 'department', positionField: 'position', groupField: 'department' },
  null,
  2,
)

export function IntegrationsTab() {
  return (
    <Tabs defaultValue="tokens">
      <TabsList>
        <TabsTrigger value="tokens">API-токены</TabsTrigger>
        <TabsTrigger value="webhooks">Вебхуки</TabsTrigger>
        <TabsTrigger value="sync">Синхронизация</TabsTrigger>
      </TabsList>
      <TabsContent value="tokens"><ApiTokensSection /></TabsContent>
      <TabsContent value="webhooks"><WebhooksSection /></TabsContent>
      <TabsContent value="sync"><SyncSection /></TabsContent>
    </Tabs>
  )
}

function ApiTokensSection() {
  const { hasPermission } = useAuth()
  const canManage = hasPermission('apikeys:manage')
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<string[]>(['campaigns:read'])
  const [newToken, setNewToken] = useState<string | null>(null)

  const { data: tokens } = useQuery({
    queryKey: ['api-tokens'],
    queryFn: () => api.get<ApiToken[]>('/api-tokens').then((r) => r.data),
  })

  const create = useMutation({
    mutationFn: () => api.post<{ token: string }>('/api-tokens', { name, scopes }).then((r) => r.data),
    onSuccess: (data) => {
      setNewToken(data.token)
      setOpen(false)
      setName('')
      setScopes(['campaigns:read'])
      queryClient.invalidateQueries({ queryKey: ['api-tokens'] })
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось создать токен')),
  })

  const revoke = useMutation({
    mutationFn: (id: string) => api.delete(`/api-tokens/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['api-tokens'] })
      toast.success('Токен отозван')
    },
    onError: (err) => toast.error(errorMessage(err)),
  })

  const toggleScope = (scope: string) =>
    setScopes((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]))

  return (
    <div className="flex flex-col gap-4">
      {newToken && (
        <Card className="border-primary/40">
          <CardContent className="flex flex-col gap-2 py-4">
            <div className="text-sm font-medium">Токен создан — скопируйте его сейчас, повторно он не показывается</div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="rounded bg-muted px-2 py-1 text-xs break-all">{newToken}</code>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  void navigator.clipboard?.writeText(newToken)
                  toast.success('Скопировано')
                }}
              >
                <Copy className="size-4" /> Копировать
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setNewToken(null)}>Скрыть</Button>
            </div>
          </CardContent>
        </Card>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">Токены для внешних интеграций и автоматизации.</p>
        {canManage && (
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger render={<Button><Plus className="size-4" />Новый токен</Button>} />
            <DialogContent className="sm:max-w-[480px]">
              <DialogHeader><DialogTitle>Новый API-токен</DialogTitle></DialogHeader>
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="tok-name">Название</Label>
                  <Input id="tok-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Например, SIEM-интеграция" />
                </div>
                <div className="flex flex-col gap-2">
                  <Label>Права (scopes)</Label>
                  <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                    {ALL_SCOPES.map((s) => (
                      <label key={s} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" checked={scopes.includes(s)} onChange={() => toggleScope(s)} />
                        <span className="font-mono text-xs">{s}</span>
                      </label>
                    ))}
                  </div>
                </div>
                <Button onClick={() => create.mutate()} disabled={!name || scopes.length === 0 || create.isPending}>Создать</Button>
              </div>
            </DialogContent>
          </Dialog>
        )}
      </div>
      <div className="flex flex-col gap-2">
        {tokens?.map((t) => (
          <Card key={t.id}>
            <CardContent className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{t.name}</span>
                  <code className="text-xs text-muted-foreground">{t.prefix}…</code>
                  {t.revokedAt && <Badge variant="outline">Отозван</Badge>}
                </div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {t.scopes.map((s) => <Badge key={s} variant="secondary" className="font-mono text-[11px]">{s}</Badge>)}
                </div>
                <div className="mt-1 text-xs text-muted-foreground">
                  Создан {new Date(t.createdAt).toLocaleString('ru-RU')}
                  {t.lastUsedAt ? ` · использован ${new Date(t.lastUsedAt).toLocaleString('ru-RU')}` : ' · не использован'}
                </div>
              </div>
              {canManage && !t.revokedAt && (
                <Button variant="ghost" size="sm" onClick={() => revoke.mutate(t.id)}>Отозвать</Button>
              )}
            </CardContent>
          </Card>
        ))}
        {tokens?.length === 0 && <EmptyHint>API-токенов пока нет — создайте первый для интеграции.</EmptyHint>}
      </div>
    </div>
  )
}

function WebhooksSection() {
  const { hasPermission } = useAuth()
  const canManage = hasPermission('integrations:manage')
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [secret, setSecret] = useState('')
  const [events, setEvents] = useState('*')

  const { data: endpoints } = useQuery({
    queryKey: ['webhooks'],
    queryFn: () => api.get<WebhookEndpoint[]>('/webhooks').then((r) => r.data),
  })
  const { data: deliveries } = useQuery({
    queryKey: ['webhook-deliveries'],
    queryFn: () => api.get<WebhookDelivery[]>('/webhooks/deliveries').then((r) => r.data),
  })

  const create = useMutation({
    mutationFn: () =>
      api.post('/webhooks', {
        name,
        url,
        secret,
        events: events.split(',').map((e) => e.trim()).filter(Boolean),
      }),
    onSuccess: () => {
      setOpen(false)
      setName('')
      setUrl('')
      setSecret('')
      setEvents('*')
      queryClient.invalidateQueries({ queryKey: ['webhooks'] })
      toast.success('Вебхук добавлен')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось сохранить')),
  })

  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/webhooks/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['webhooks'] })
      toast.success('Удалено')
    },
    onError: (err) => toast.error(errorMessage(err)),
  })

  const toggle = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) => api.patch(`/webhooks/${id}`, { isActive }),
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ['webhooks'] })
      toast.success(vars.isActive ? 'Вебхук включён' : 'Вебхук выключен')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось изменить вебхук')),
  })

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">Вебхуки получают события кампаний с HMAC-подписью.</p>
        {canManage && (
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger render={<Button><Plus className="size-4" />Новый вебхук</Button>} />
            <DialogContent className="sm:max-w-[480px]">
              <DialogHeader><DialogTitle>Новый вебхук</DialogTitle></DialogHeader>
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="wh-name">Название</Label>
                  <Input id="wh-name" value={name} onChange={(e) => setName(e.target.value)} />
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="wh-url">URL</Label>
                  <Input id="wh-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://siem.example.org/hook" />
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="wh-secret">Секрет HMAC (минимум 16 символов)</Label>
                  <Input id="wh-secret" value={secret} onChange={(e) => setSecret(e.target.value)} />
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="wh-events">События через запятую</Label>
                  <Input id="wh-events" value={events} onChange={(e) => setEvents(e.target.value)} placeholder="* или campaign.started,event.clicked" />
                </div>
                <Button onClick={() => create.mutate()} disabled={!name || !url || secret.length < 16 || create.isPending}>Создать</Button>
              </div>
            </DialogContent>
          </Dialog>
        )}
      </div>
      <div className="flex flex-col gap-2">
        {endpoints?.map((e) => (
          <Card key={e.id}>
            <CardContent className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{e.name}</span>
                  {!e.isActive && <Badge variant="outline">Выключен</Badge>}
                </div>
                <div className="text-xs break-all text-muted-foreground">{e.url}</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {e.events.map((ev) => <Badge key={ev} variant="secondary" className="font-mono text-[11px]">{ev}</Badge>)}
                </div>
              </div>
              {canManage && (
                <div className="flex gap-1">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => toggle.mutate({ id: e.id, isActive: !e.isActive })}
                    disabled={toggle.isPending && toggle.variables?.id === e.id}
                  >
                    {e.isActive ? 'Выключить' : 'Включить'}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => remove.mutate(e.id)} aria-label="Удалить вебхук">
                    <Trash2 className="size-4 text-destructive" />
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        ))}
        {endpoints?.length === 0 && <EmptyHint>Вебхуков пока нет — добавьте первый для получения событий.</EmptyHint>}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Последние доставки</CardTitle>
          <CardDescription>Подпись: X-HMF-Signature = sha256=HMAC(secret, "&lt;timestamp&gt;.&lt;body&gt;")</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {deliveries?.slice(0, 20).map((d) => (
            <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 border-b py-2 text-xs last:border-0">
              <span className="font-mono">{d.event}</span>
              <span className="text-muted-foreground">{d.endpoint.name}</span>
              <Badge variant={d.status === 'delivered' ? 'secondary' : 'outline'}>{d.status}</Badge>
              <span className="text-muted-foreground">попыток: {d.attempts}{d.lastStatusCode ? ` · HTTP ${d.lastStatusCode}` : ''}</span>
              <span className="text-muted-foreground">{new Date(d.createdAt).toLocaleString('ru-RU')}</span>
            </div>
          ))}
          {deliveries?.length === 0 && <EmptyHint>Доставок ещё не было.</EmptyHint>}
        </CardContent>
      </Card>
    </div>
  )
}

function SyncSection() {
  const { hasPermission } = useAuth()
  const canManage = hasPermission('sync:manage')
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [type, setType] = useState<'LDAP' | 'ODATA'>('ODATA')
  const [config, setConfig] = useState(ODATA_TEMPLATE)
  const [secret, setSecret] = useState('')

  const { data: sources } = useQuery({
    queryKey: ['sync-sources'],
    queryFn: () => api.get<SyncSource[]>('/sync-sources').then((r) => r.data),
  })

  const create = useMutation({
    mutationFn: () => {
      let parsed: unknown
      try {
        parsed = JSON.parse(config)
      } catch {
        throw new Error('Некорректный JSON в настройках')
      }
      return api.post('/sync-sources', { name, type, config: parsed, secret: secret || undefined })
    },
    onSuccess: () => {
      setOpen(false)
      setName('')
      setSecret('')
      queryClient.invalidateQueries({ queryKey: ['sync-sources'] })
      toast.success('Источник добавлен')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось сохранить')),
  })

  const run = useMutation({
    mutationFn: (id: string) => api.post(`/sync-sources/${id}/run`).then((r) => r.data),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['sync-sources'] })
      toast.success(`Синхронизация: ${result.status} (создано ${result.stats?.created ?? 0}, обновлено ${result.stats?.updated ?? 0})`)
    },
    onError: (err) => toast.error(errorMessage(err, 'Ошибка синхронизации')),
  })

  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/sync-sources/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['sync-sources'] }),
    onError: (err) => toast.error(errorMessage(err)),
  })

  const toggle = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      api.patch(`/sync-sources/${id}`, { isActive }),
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ['sync-sources'] })
      toast.success(vars.isActive ? 'Источник включён' : 'Источник выключен')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось изменить источник')),
  })

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">Источники LDAP/AD и OData для синхронизации сотрудников.</p>
        {canManage && (
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger render={<Button><Plus className="size-4" />Новый источник</Button>} />
            <DialogContent className="sm:max-w-[600px]">
              <DialogHeader><DialogTitle>Источник синхронизации сотрудников</DialogTitle></DialogHeader>
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="sync-name">Название</Label>
                  <Input id="sync-name" value={name} onChange={(e) => setName(e.target.value)} />
                </div>
                <div className="flex flex-col gap-2">
                  <Label>Тип</Label>
                  <Select
                    value={type}
                    onValueChange={(v) => {
                      const next = (v ?? 'ODATA') as 'LDAP' | 'ODATA'
                      setType(next)
                      setConfig(next === 'LDAP' ? LDAP_TEMPLATE : ODATA_TEMPLATE)
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue>{(v: string) => (v === 'LDAP' ? 'LDAP / Active Directory' : 'OData (JSON)')}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ODATA">OData (JSON)</SelectItem>
                      <SelectItem value="LDAP">LDAP / Active Directory</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="sync-secret">{type === 'LDAP' ? 'Пароль bind-пользователя' : 'Bearer-токен (если нужен)'}</Label>
                  <Input id="sync-secret" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} />
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="sync-config">Конфигурация (JSON)</Label>
                  <Textarea id="sync-config" rows={10} value={config} onChange={(e) => setConfig(e.target.value)} className="font-mono text-xs" />
                </div>
                <Button onClick={() => create.mutate()} disabled={!name || create.isPending}>Сохранить</Button>
              </div>
            </DialogContent>
          </Dialog>
        )}
      </div>
      <div className="flex flex-col gap-2">
        {sources?.map((s) => (
          <Card key={s.id}>
            <CardContent className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{s.name}</span>
                  <Badge variant="outline">{s.type}</Badge>
                  {!s.isActive && <Badge variant="outline">Выключен</Badge>}
                  {s.lastStatus && <Badge variant={s.lastStatus === 'SUCCESS' ? 'secondary' : 'outline'}>{s.lastStatus}</Badge>}
                </div>
                <div className="text-xs text-muted-foreground">
                  {s.lastRunAt ? `Последний запуск: ${new Date(s.lastRunAt).toLocaleString('ru-RU')}` : 'Ещё не запускался'}
                </div>
                {s.lastError && <div className="text-xs text-destructive">{s.lastError}</div>}
              </div>
              {canManage && (
                <div className="flex flex-wrap gap-1">
                  <Button variant="outline" size="sm" onClick={() => run.mutate(s.id)} disabled={run.isPending}>
                    {run.isPending && run.variables === s.id ? <RefreshCw className="size-4 animate-spin" /> : <Play className="size-4" />}
                    Запустить
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => toggle.mutate({ id: s.id, isActive: !s.isActive })}
                    disabled={toggle.isPending && toggle.variables?.id === s.id}
                  >
                    {s.isActive ? 'Выключить' : 'Включить'}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => remove.mutate(s.id)} aria-label="Удалить источник">
                    <Trash2 className="size-4 text-destructive" />
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        ))}
        {sources?.length === 0 && (
          <EmptyHint>Источников синхронизации нет. CSV-импорт доступен в разделе «Сотрудники».</EmptyHint>
        )}
      </div>
    </div>
  )
}

function EmptyHint({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
      {children}
    </div>
  )
}
