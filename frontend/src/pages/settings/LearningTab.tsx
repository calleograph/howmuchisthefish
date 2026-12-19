import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '@/lib/api'
import { useAuth } from '@/hooks/use-auth'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Plus, Pencil, Star, Archive, RotateCcw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

interface SettingsData {
  training: { courseUrl: string }
  postCampaignNotification: { subject: string; bodyHtml: string }
}

interface WarningTemplate {
  id: string
  name: string
  title: string
  bodyHtml: string
  isDefault: boolean
  isArchived: boolean
  createdAt: string
  updatedAt: string
}

export function LearningTab() {
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<SettingsData>('/settings').then((r) => r.data),
  })

  return (
    <div className="flex flex-col gap-6">
      {isLoading && <p className="text-sm text-muted-foreground">Загрузка настроек…</p>}
      {isError && (
        <p className="text-sm text-destructive">{errorMessage(error, 'Не удалось загрузить настройки')}</p>
      )}
      {data && <CourseSection initialUrl={data.training.courseUrl} />}
      {data && (
        <PostCampaignSection
          initialSubject={data.postCampaignNotification.subject}
          initialBodyHtml={data.postCampaignNotification.bodyHtml}
        />
      )}
      <WarningTemplatesSection />
    </div>
  )
}

function TemplateVariables({ items }: { items: string[] }) {
  return (
    <p className="text-xs leading-relaxed text-muted-foreground">
      Поддерживаемые переменные:{' '}
      {items.map((item, index) => (
        <span key={item}>
          {index > 0 && ' '}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">{`{{${item}}}`}</code>
        </span>
      ))}
    </p>
  )
}

function CourseSection({ initialUrl }: { initialUrl: string }) {
  const { hasPermission } = useAuth()
  const canManage = hasPermission('settings:manage')
  const queryClient = useQueryClient()
  const [courseUrl, setCourseUrl] = useState(initialUrl)

  const save = useMutation({
    mutationFn: () => api.put('/settings', { training: { courseUrl: courseUrl.trim() } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings'] })
      toast.success('Курс обучения сохранён')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось сохранить курс')),
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Курс обучения</CardTitle>
        <CardDescription>
          Ссылка на курс по умолчанию: подставляется на странице предупреждения и в письмо после завершения
          кампании, если у кампании не указана своя ссылка.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-2 sm:max-w-xl">
          <Label htmlFor="learning-course-url">Ссылка на курс (URL)</Label>
          <Input
            id="learning-course-url"
            type="url"
            value={courseUrl}
            onChange={(e) => setCourseUrl(e.target.value)}
            placeholder="https://lms.company.com/course/phishing-101"
            disabled={!canManage}
          />
        </div>
        <div>
          <Button onClick={() => save.mutate()} disabled={!canManage || save.isPending}>
            {save.isPending ? 'Сохранение…' : 'Сохранить курс'}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

function PostCampaignSection({
  initialSubject,
  initialBodyHtml,
}: {
  initialSubject: string
  initialBodyHtml: string
}) {
  const { hasPermission } = useAuth()
  const canManage = hasPermission('settings:manage')
  const queryClient = useQueryClient()
  const [subject, setSubject] = useState(initialSubject)
  const [bodyHtml, setBodyHtml] = useState(initialBodyHtml)

  const save = useMutation({
    mutationFn: () =>
      api.put('/settings', { postCampaignNotification: { subject: subject.trim(), bodyHtml } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings'] })
      toast.success('Письмо сохранено')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось сохранить письмо')),
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Письмо после завершения кампании</CardTitle>
        <CardDescription>
          Отправляется сотрудникам после окончания учебной кампании с напоминанием пройти курс.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-2 sm:max-w-xl">
          <Label htmlFor="learning-mail-subject">Тема письма</Label>
          <Input
            id="learning-mail-subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Пройдите курс по информационной безопасности"
            maxLength={300}
            disabled={!canManage}
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="learning-mail-body">HTML-текст письма</Label>
          <Textarea
            id="learning-mail-body"
            value={bodyHtml}
            onChange={(e) => setBodyHtml(e.target.value)}
            className="min-h-[220px] font-mono text-sm"
            disabled={!canManage}
          />
          <TemplateVariables
            items={['firstName', 'lastName', 'campaignName', 'trainingCourseUrl', 'courseButton']}
          />
        </div>
        <div>
          <Button
            onClick={() => save.mutate()}
            disabled={!canManage || save.isPending || !subject.trim() || !bodyHtml.trim()}
          >
            {save.isPending ? 'Сохранение…' : 'Сохранить письмо'}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

function WarningTemplatesSection() {
  const { hasPermission } = useAuth()
  const canManage = hasPermission('content:manage')
  const queryClient = useQueryClient()
  const [dialog, setDialog] = useState<{ template: WarningTemplate | null } | null>(null)

  const { data: templates, isLoading, isError, error } = useQuery({
    queryKey: ['warning-templates'],
    queryFn: () => api.get<WarningTemplate[]>('/warning-templates').then((r) => r.data),
  })

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['warning-templates'] })

  const setDefault = useMutation({
    mutationFn: ({ id, isArchived }: { id: string; isArchived: boolean }) =>
      api.patch(`/warning-templates/${id}`, isArchived ? { isDefault: true, isArchived: false } : { isDefault: true }),
    onSuccess: () => {
      invalidate()
      toast.success('Шаблон назначен основным')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось назначить шаблон основным')),
  })

  const setArchived = useMutation({
    mutationFn: ({ id, isArchived }: { id: string; isArchived: boolean }) =>
      api.patch(`/warning-templates/${id}`, { isArchived }),
    onSuccess: (_, vars) => {
      invalidate()
      toast.success(vars.isArchived ? 'Шаблон архивирован' : 'Шаблон возвращён из архива')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось изменить статус шаблона')),
  })

  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/warning-templates/${id}`),
    onSuccess: () => {
      invalidate()
      toast.success('Шаблон удалён')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось удалить шаблон')),
  })

  const busy = setDefault.isPending || setArchived.isPending || remove.isPending

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <CardTitle className="text-base">Страница предупреждения после фишинга</CardTitle>
            <CardDescription>
              Шаблон, который сотрудник видит после перехода по ссылке или отправки формы. Основной шаблон
              используется по умолчанию.
            </CardDescription>
          </div>
          {canManage && (
            <Button onClick={() => setDialog({ template: null })}>
              <Plus className="size-4" />
              Новый шаблон
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {isLoading && <p className="text-sm text-muted-foreground">Загрузка шаблонов…</p>}
        {isError && (
          <p className="text-sm text-destructive">{errorMessage(error, 'Не удалось загрузить шаблоны')}</p>
        )}
        {templates?.length === 0 && (
          <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed p-6 text-center">
            <p className="text-sm font-medium">Шаблонов пока нет</p>
            <p className="text-sm text-muted-foreground">Создайте первый шаблон страницы предупреждения.</p>
            {canManage && (
              <Button variant="outline" onClick={() => setDialog({ template: null })}>
                <Plus className="size-4" />
                Новый шаблон
              </Button>
            )}
          </div>
        )}
        {templates?.map((template) => (
          <div key={template.id} className="flex flex-col gap-3 rounded-xl border p-4">
            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{template.name}</span>
                {template.isDefault && <Badge variant="secondary">По умолчанию</Badge>}
                {template.isArchived && <Badge variant="outline">В архиве</Badge>}
              </div>
              <p className="text-sm text-muted-foreground">{template.title}</p>
              <p className="line-clamp-2 text-xs text-muted-foreground">
                {template.bodyHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || 'Без текста'}
              </p>
            </div>
            {canManage && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  title="Редактировать шаблон"
                  onClick={() => setDialog({ template })}
                  disabled={busy}
                >
                  <Pencil className="size-3.5" />
                  Изменить
                </Button>
                {!template.isDefault && (
                  <Button
                    variant="outline"
                    size="sm"
                    title="Назначить шаблон основным"
                    onClick={() => setDefault.mutate({ id: template.id, isArchived: template.isArchived })}
                    disabled={busy}
                  >
                    <Star className="size-3.5" />
                    Сделать основным
                  </Button>
                )}
                {!template.isDefault && (
                  <Button
                    variant="outline"
                    size="sm"
                    title={template.isArchived ? 'Вернуть из архива' : 'Архивировать шаблон'}
                    onClick={() => setArchived.mutate({ id: template.id, isArchived: !template.isArchived })}
                    disabled={busy}
                  >
                    {template.isArchived ? (
                      <>
                        <RotateCcw className="size-3.5" />
                        Вернуть
                      </>
                    ) : (
                      <>
                        <Archive className="size-3.5" />
                        Архивировать
                      </>
                    )}
                  </Button>
                )}
                {!template.isDefault && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    title="Удалить шаблон"
                    onClick={() => {
                      if (confirm(`Удалить шаблон «${template.name}»?`)) remove.mutate(template.id)
                    }}
                    disabled={busy}
                  >
                    <Trash2 className="size-3.5" />
                    Удалить
                  </Button>
                )}
              </div>
            )}
          </div>
        ))}
        {canManage && templates && templates.length > 0 && (
          <p className="text-xs text-muted-foreground">
            Шаблон по умолчанию нельзя архивировать или удалить — сначала назначьте основным другой шаблон.
          </p>
        )}
      </CardContent>
      {dialog && <TemplateDialog template={dialog.template} onClose={() => setDialog(null)} />}
    </Card>
  )
}

function TemplateDialog({
  template,
  onClose,
}: {
  template: WarningTemplate | null
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [name, setName] = useState(template?.name ?? '')
  const [title, setTitle] = useState(template?.title ?? '')
  const [bodyHtml, setBodyHtml] = useState(template?.bodyHtml ?? '')
  const [isDefault, setIsDefault] = useState(template?.isDefault ?? false)

  const save = useMutation({
    mutationFn: () => {
      const payload = { name: name.trim(), title: title.trim(), bodyHtml, isDefault }
      return template
        ? api.patch<WarningTemplate>(`/warning-templates/${template.id}`, payload)
        : api.post<WarningTemplate>('/warning-templates', payload)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['warning-templates'] })
      toast.success(template ? 'Шаблон сохранён' : 'Шаблон создан')
      onClose()
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось сохранить шаблон')),
  })

  const canSave = Boolean(name.trim() && title.trim() && bodyHtml.trim()) && !save.isPending

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-[720px]">
        <DialogHeader>
          <DialogTitle>{template ? 'Редактирование шаблона' : 'Новый шаблон предупреждения'}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor="wt-name">Название</Label>
              <Input
                id="wt-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Например, Основное предупреждение"
                maxLength={120}
                disabled={save.isPending}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="wt-title">Заголовок</Label>
              <Input
                id="wt-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Например, Внимание: возможен фишинг"
                maxLength={200}
                disabled={save.isPending}
              />
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="wt-body">HTML-содержимое</Label>
            <Textarea
              id="wt-body"
              value={bodyHtml}
              onChange={(e) => setBodyHtml(e.target.value)}
              className="min-h-[220px] font-mono text-sm"
              placeholder="<h1>Внимание! Возможна фишинговая атака</h1>"
              disabled={save.isPending}
            />
            <TemplateVariables items={['employeeName', 'campaignName', 'courseUrl', 'courseButton']} />
          </div>
          <div className="flex items-center gap-2">
            <Switch
              id="wt-default"
              checked={isDefault}
              onCheckedChange={setIsDefault}
              disabled={save.isPending}
            />
            <Label htmlFor="wt-default">Шаблон по умолчанию</Label>
          </div>
          <div className="flex justify-end">
            <Button onClick={() => save.mutate()} disabled={!canSave}>
              {save.isPending ? 'Сохранение…' : 'Сохранить'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
