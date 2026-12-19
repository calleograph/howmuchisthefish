import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '@/lib/api'
import { useAuth } from '@/hooks/use-auth'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { toast } from 'sonner'

interface SettingsData {
  branding: { title: string; primaryColor: string }
  retention: { eventsDays: number; auditDays: number; credentialsDays: number }
}

export function SystemTab() {
  const { data, isLoading } = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<SettingsData>('/settings').then((r) => r.data),
  })
  if (isLoading || !data) return <p className="text-sm text-muted-foreground">Загрузка настроек…</p>
  return <SystemForm data={data} />
}

function SystemForm({ data }: { data: SettingsData }) {
  const { hasPermission } = useAuth()
  const canManage = hasPermission('settings:manage')
  const queryClient = useQueryClient()
  const [title, setTitle] = useState(data.branding.title)
  const [primaryColor, setPrimaryColor] = useState(data.branding.primaryColor)
  const [eventsDays, setEventsDays] = useState(String(data.retention.eventsDays))
  const [auditDays, setAuditDays] = useState(String(data.retention.auditDays))
  const [credentialsDays, setCredentialsDays] = useState(String(data.retention.credentialsDays))

  const save = useMutation({
    mutationFn: () =>
      api.put('/settings', {
        branding: { title, primaryColor },
        retention: {
          eventsDays: Number(eventsDays),
          auditDays: Number(auditDays),
          credentialsDays: Number(credentialsDays),
        },
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings'] })
      queryClient.invalidateQueries({ queryKey: ['public-settings'] })
      toast.success('Настройки сохранены')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось сохранить')),
  })

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Брендинг</CardTitle>
          <CardDescription>Название отображается в меню и на странице входа</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 sm:max-w-md">
          <div className="flex flex-col gap-2">
            <Label htmlFor="brand-title">Название</Label>
            <Input id="brand-title" value={title} onChange={(e) => setTitle(e.target.value)} disabled={!canManage} maxLength={120} />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="brand-color">Основной цвет</Label>
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label="Выбор цвета"
                value={primaryColor}
                onChange={(e) => setPrimaryColor(e.target.value)}
                disabled={!canManage}
                className="h-10 w-12 cursor-pointer rounded border bg-transparent"
              />
              <Input id="brand-color" value={primaryColor} onChange={(e) => setPrimaryColor(e.target.value)} disabled={!canManage} className="max-w-[140px]" />
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Хранение данных (retention)</CardTitle>
          <CardDescription>Автоматическая очистка выполняется планировщиком раз в час</CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-2">
            <Label htmlFor="ret-events">События кампаний, дней</Label>
            <Input id="ret-events" type="number" min={1} max={3650} value={eventsDays} onChange={(e) => setEventsDays(e.target.value)} disabled={!canManage} />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="ret-audit">Журнал аудита, дней</Label>
            <Input id="ret-audit" type="number" min={1} max={3650} value={auditDays} onChange={(e) => setAuditDays(e.target.value)} disabled={!canManage} />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="ret-creds">Захваченные значения форм, дней</Label>
            <Input id="ret-creds" type="number" min={1} max={365} value={credentialsDays} onChange={(e) => setCredentialsDays(e.target.value)} disabled={!canManage} />
          </div>
        </CardContent>
      </Card>

      {canManage && (
        <div>
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
            {save.isPending ? 'Сохранение…' : 'Сохранить настройки'}
          </Button>
        </div>
      )}
    </div>
  )
}
