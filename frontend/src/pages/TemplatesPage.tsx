import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, downloadFile, errorMessage } from '@/lib/api'
import { useAuth } from '@/hooks/use-auth'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Plus, Mail, Link2, Flag, Paperclip, Trash2, Eye, Save, Upload, Pencil, Copy, Archive, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import { ReportButton } from '@/components/ReportButton'
import { PageHeader } from '@/components/PageHeader'

interface TemplateAttachment {
  id: string
  name: string
  mime: string
  sizeBytes: number
}

interface Template {
  id: string
  name: string
  subject: string
  mjmlSource: string
  variables: string[]
  updatedAt: string
  attachments: TemplateAttachment[]
  isArchived: boolean
}

const DEFAULT_MJML = `<mjml>
  <mj-body>
    <mj-section>
      <mj-column>
        <mj-text>Здравствуйте, {{firstName}} {{lastName}}!</mj-text>
        <mj-text>Текст письма…</mj-text>
        <mj-button href="{{landingPageUrl}}">Перейти</mj-button>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`

const SAMPLE_DATA: Record<string, string> = {
  firstName: 'Иван',
  lastName: 'Петров',
  department: 'Бухгалтерия',
  position: 'Специалист',
  email: 'ivan.petrov@example.org',
  landingPageUrl: 'https://hmf.example.org/lp/demo',
  reportPhishingUrl: 'https://hmf.example.org/t/report?token=example',
}

export default function TemplatesPage() {
  const queryClient = useQueryClient()
  const { hasPermission } = useAuth()
  const canManage = hasPermission('content:manage')
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [subject, setSubject] = useState('')
  const [mjmlSource, setMjmlSource] = useState(DEFAULT_MJML)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [editing, setEditing] = useState<Template | null>(null)
  const [filter, setFilter] = useState<'active' | 'archive'>('active')

  function insertAtCursor(token: string) {
    const el = textareaRef.current
    if (!el) {
      setMjmlSource((prev) => prev + token)
      return
    }
    const start = el.selectionStart
    const end = el.selectionEnd
    const next = mjmlSource.slice(0, start) + token + mjmlSource.slice(end)
    setMjmlSource(next)
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(start + token.length, start + token.length)
    })
  }

  const { data, isLoading } = useQuery({
    queryKey: ['templates'],
    queryFn: () => api.get<Template[]>('/templates', { params: { includeArchived: true } }).then((r) => r.data),
  })

  const createMutation = useMutation({
    mutationFn: () => api.post('/templates', { name, subject, mjmlSource }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['templates'] })
      toast.success('Шаблон создан')
      setOpen(false)
      setName('')
      setSubject('')
      setMjmlSource(DEFAULT_MJML)
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось создать шаблон')),
  })

  const duplicateMutation = useMutation({
    mutationFn: (id: string) => api.post(`/templates/${id}/duplicate`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['templates'] })
      toast.success('Шаблон дублирован')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось дублировать шаблон')),
  })

  const archiveMutation = useMutation({
    mutationFn: (id: string) => api.post(`/templates/${id}/archive`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['templates'] })
      toast.success('Шаблон перемещён в архив')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось архивировать шаблон')),
  })

  const restoreMutation = useMutation({
    mutationFn: (id: string) => api.patch(`/templates/${id}`, { isArchived: false }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['templates'] })
      toast.success('Шаблон восстановлен')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось восстановить шаблон')),
  })

  const templates = data ?? []
  const activeTemplates = templates.filter((tpl) => !tpl.isArchived)
  const archivedTemplates = templates.filter((tpl) => tpl.isArchived)
  const visibleTemplates = filter === 'archive' ? archivedTemplates : activeTemplates

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Почтовые шаблоны"
        description="Письма для учебных кампаний (MJML, персонализация, вложения)"
        actions={
          <>
            <ReportButton type="templates" label="Отчёт по шаблонам" />
            {canManage && (
              <Dialog open={open} onOpenChange={setOpen}>
                <DialogTrigger render={<Button><Plus className="size-4" />Новый шаблон</Button>} />
                <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-[780px]">
                  <DialogHeader className="flex-none pr-8">
                    <DialogTitle>Новый почтовый шаблон</DialogTitle>
                  </DialogHeader>
                  <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="flex flex-col gap-2">
                        <Label htmlFor="tpl-name">Название</Label>
                        <Input id="tpl-name" value={name} onChange={(e) => setName(e.target.value)} />
                      </div>
                      <div className="flex flex-col gap-2">
                        <Label htmlFor="tpl-subject">Тема письма</Label>
                        <Input id="tpl-subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
                      </div>
                    </div>
                    <div className="flex flex-1 flex-col gap-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Label htmlFor="tpl-mjml">
                          MJML-исходник. Переменные: <code>{'{{firstName}}'}</code>, <code>{'{{lastName}}'}</code>
                        </Label>
                        <div className="flex flex-wrap gap-1">
                          <Button type="button" variant="outline" size="sm" onClick={() => insertAtCursor('{{landingPageUrl}}')}>
                            <Link2 className="size-3.5" /> Ссылка на лендинг
                          </Button>
                          <Button type="button" variant="outline" size="sm" onClick={() => insertAtCursor('{{reportPhishingUrl}}')}>
                            <Flag className="size-3.5" /> Сообщить о фишинге
                          </Button>
                        </div>
                      </div>
                      <Textarea
                        id="tpl-mjml"
                        ref={textareaRef}
                        className="min-h-[320px] flex-1 font-mono text-sm sm:min-h-[420px]"
                        value={mjmlSource}
                        onChange={(e) => setMjmlSource(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="flex flex-none flex-wrap items-center justify-end gap-2 border-t pt-3">
                    <Button
                      onClick={() => createMutation.mutate()}
                      disabled={!name || !subject || createMutation.isPending}
                    >
                      {createMutation.isPending ? 'Сохранение…' : 'Создать шаблон'}
                    </Button>
                  </div>
                </DialogContent>
              </Dialog>
            )}
          </>
        }
      />

      <Tabs value={filter} onValueChange={(v) => setFilter(v === 'archive' ? 'archive' : 'active')}>
        <TabsList className="flex-wrap">
          <TabsTrigger value="active">Активные ({activeTemplates.length})</TabsTrigger>
          <TabsTrigger value="archive">Архив ({archivedTemplates.length})</TabsTrigger>
        </TabsList>
      </Tabs>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {isLoading && <p className="text-muted-foreground">Загрузка…</p>}
        {!isLoading && visibleTemplates.length === 0 && (
          <p className="text-muted-foreground sm:col-span-2 lg:col-span-3">
            {filter === 'archive'
              ? 'Архив пуст.'
              : canManage
                ? 'Шаблонов пока нет — создайте первый.'
                : 'Шаблонов пока нет.'}
          </p>
        )}
        {visibleTemplates.map((tpl) => (
          <Card key={tpl.id} className="flex h-full flex-col">
            <CardHeader className="flex flex-row items-start justify-between gap-2 pb-2">
              <CardTitle className="min-w-0 truncate text-base" title={tpl.name}>{tpl.name}</CardTitle>
              <div className="flex shrink-0 items-center gap-1">
                {tpl.isArchived && <Badge variant="outline">Архив</Badge>}
                <Mail className="size-4 text-muted-foreground" />
              </div>
            </CardHeader>
            <CardContent className="flex flex-1 flex-col gap-3">
              <p className="truncate text-sm text-muted-foreground" title={tpl.subject}>{tpl.subject}</p>
              <div className="flex flex-wrap gap-1">
                {tpl.variables?.map((v) => (
                  <code key={v} className="rounded bg-muted px-1 py-0.5 text-xs">{`{{${v}}}`}</code>
                ))}
              </div>
              <div className="mt-auto flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">
                    {tpl.attachments?.length ? `Вложений: ${tpl.attachments.length}` : 'Без вложений'}
                  </span>
                  {canManage && (
                    <Button variant="outline" size="sm" onClick={() => setEditing(tpl)}>
                      <Pencil className="size-3.5" /> Изменить
                    </Button>
                  )}
                </div>
                {canManage && (
                  <div className="flex flex-wrap gap-1">
                    {tpl.isArchived ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => restoreMutation.mutate(tpl.id)}
                        disabled={restoreMutation.isPending && restoreMutation.variables === tpl.id}
                      >
                        <RotateCcw className="size-3.5" /> Восстановить
                      </Button>
                    ) : (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => duplicateMutation.mutate(tpl.id)}
                          disabled={duplicateMutation.isPending && duplicateMutation.variables === tpl.id}
                        >
                          <Copy className="size-3.5" /> Дублировать
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => archiveMutation.mutate(tpl.id)}
                          disabled={archiveMutation.isPending && archiveMutation.variables === tpl.id}
                        >
                          <Archive className="size-3.5" /> В архив
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {editing && (
        <EditTemplateDialog
          template={editing}
          onClose={() => setEditing(null)}
          onSaved={() => queryClient.invalidateQueries({ queryKey: ['templates'] })}
        />
      )}
    </div>
  )
}

function EditTemplateDialog({
  template,
  onClose,
  onSaved,
}: {
  template: Template
  onClose: () => void
  onSaved: () => void
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(template.name)
  const [subject, setSubject] = useState(template.subject)
  const [mjmlSource, setMjmlSource] = useState(template.mjmlSource)
  const [previewHtml, setPreviewHtml] = useState<string | null>(null)
  const [previewErrors, setPreviewErrors] = useState<string[]>([])
  const [attachments, setAttachments] = useState<TemplateAttachment[]>(template.attachments ?? [])

  const save = useMutation({
    mutationFn: () => api.patch(`/templates/${template.id}`, { name, subject, mjmlSource }),
    onSuccess: () => {
      onSaved()
      toast.success('Шаблон сохранён')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось сохранить')),
  })

  const preview = useMutation({
    mutationFn: () =>
      api
        .post<{ html: string; errors: string[] }>(`/templates/${template.id}/preview`, {
          sampleData: SAMPLE_DATA,
          mjmlSource,
        })
        .then((r) => r.data),
    onSuccess: (data) => {
      const errors = data.errors ?? []
      setPreviewHtml(data.html)
      setPreviewErrors(errors)
      if (errors.length) toast.warning(`MJML: ${errors.join('; ')}`)
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось построить предпросмотр')),
  })

  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData()
      form.append('file', file)
      return api.post<TemplateAttachment>(`/templates/${template.id}/attachments`, form).then((r) => r.data)
    },
    onSuccess: (att) => {
      setAttachments((prev) => [...prev, att])
      onSaved()
      toast.success('Вложение загружено')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось загрузить вложение')),
  })

  const removeAttachment = useMutation({
    mutationFn: (id: string) => api.delete(`/templates/${template.id}/attachments/${id}`),
    onSuccess: (_d, id) => {
      setAttachments((prev) => prev.filter((a) => a.id !== id))
      onSaved()
      toast.success('Вложение удалено')
    },
    onError: (err) => toast.error(errorMessage(err)),
  })

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-[1080px]">
        <DialogHeader className="flex-none pr-8">
          <DialogTitle>Редактирование шаблона</DialogTitle>
        </DialogHeader>
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto lg:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-2">
                <Label htmlFor="edit-tpl-name">Название</Label>
                <Input id="edit-tpl-name" value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="edit-tpl-subject">Тема письма</Label>
                <Input id="edit-tpl-subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
              </div>
            </div>
            <div className="flex flex-1 flex-col gap-2">
              <Label htmlFor="edit-tpl-mjml">MJML-исходник</Label>
              <Textarea
                id="edit-tpl-mjml"
                className="min-h-[320px] flex-1 font-mono text-sm"
                value={mjmlSource}
                onChange={(e) => {
                  setMjmlSource(e.target.value)
                  setPreviewHtml(null)
                  setPreviewErrors([])
                }}
              />
            </div>

            <div className="flex flex-col gap-2 rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-medium">Вложения письма</div>
                  <div className="text-xs text-muted-foreground">
                    До 10 МБ на файл. В имени файла можно использовать переменные, например <code>Счёт-{'{{lastName}}'}.pdf</code>
                  </div>
                </div>
                <div>
                  <input
                    ref={fileRef}
                    type="file"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0]
                      if (file) upload.mutate(file)
                      e.target.value = ''
                    }}
                  />
                  <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()} disabled={upload.isPending}>
                    <Upload className="size-3.5" /> {upload.isPending ? 'Загрузка…' : 'Загрузить файл'}
                  </Button>
                </div>
              </div>
              {attachments.length === 0 && <p className="text-sm text-muted-foreground">Вложений пока нет.</p>}
              {attachments.map((att) => (
                <div key={att.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-sm">
                  <span className="flex min-w-0 items-center gap-2">
                    <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{att.name}</span>
                    <Badge variant="outline" className="shrink-0">{Math.max(1, Math.round(att.sizeBytes / 1024))} КБ</Badge>
                  </span>
                  <span className="flex gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void downloadFile(`/templates/${template.id}/attachments/${att.id}/download`, att.name)}
                    >
                      Скачать
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => removeAttachment.mutate(att.id)} aria-label="Удалить вложение">
                      <Trash2 className="size-4 text-destructive" />
                    </Button>
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex min-h-11 flex-wrap items-center justify-between gap-2">
              <Label>Предпросмотр (с тестовыми данными)</Label>
              <span className="text-xs text-muted-foreground">Учитывает несохранённые правки MJML</span>
            </div>
            {previewErrors.length > 0 && (
              <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
                <div className="font-medium">Ошибки MJML:</div>
                <ul className="list-disc pl-4">
                  {previewErrors.map((err, i) => (
                    <li key={i}>{err}</li>
                  ))}
                </ul>
              </div>
            )}
            {previewHtml ? (
              <iframe
                title="Предпросмотр письма"
                sandbox=""
                srcDoc={previewHtml}
                className="min-h-[420px] w-full flex-1 rounded-lg border bg-white"
              />
            ) : (
              <div className="flex min-h-[420px] flex-1 items-center justify-center rounded-lg border border-dashed bg-muted/30 p-6 text-center text-sm text-muted-foreground">
                Нажмите «Предпросмотр», чтобы увидеть письмо с тестовыми данными
              </div>
            )}
          </div>
        </div>
        <div className="flex flex-none flex-wrap items-center gap-2 border-t pt-3">
          <Button onClick={() => save.mutate()} disabled={save.isPending || !name || !subject}>
            <Save className="size-4" /> {save.isPending ? 'Сохранение…' : 'Сохранить'}
          </Button>
          <Button variant="outline" onClick={() => preview.mutate()} disabled={preview.isPending}>
            <Eye className="size-4" /> {preview.isPending ? 'Построение…' : 'Предпросмотр'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
