import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '@/lib/api'
import { useAuth } from '@/hooks/use-auth'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { PageHeader } from '@/components/PageHeader'
import { Plus, Trash2, Pencil } from 'lucide-react'
import { toast } from 'sonner'

interface Course {
  id: string
  name: string
  type: 'LINK' | 'ATTACHMENT' | 'ARCHIVE' | 'CREDENTIAL'
  title: string
  bodyHtml: string
  isDefault: boolean
}

const TYPE_LABEL: Record<string, string> = {
  LINK: 'Фишинговые ссылки',
  ATTACHMENT: 'Опасные вложения',
  ARCHIVE: 'Вредоносные архивы',
  CREDENTIAL: 'Кража учётных данных',
}

const TYPES = Object.keys(TYPE_LABEL)

export default function TrainingPage() {
  const { hasPermission } = useAuth()
  const canManage = hasPermission('content:manage')
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<Course | null>(null)
  const [name, setName] = useState('')
  const [type, setType] = useState('LINK')
  const [title, setTitle] = useState('')
  const [bodyHtml, setBodyHtml] = useState('')
  const [isDefault, setIsDefault] = useState(false)

  const { data: courses } = useQuery({
    queryKey: ['training-courses'],
    queryFn: () => api.get<Course[]>('/training-courses').then((r) => r.data),
  })

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['training-courses'] })

  function openCreate() {
    setEditing(null)
    setName('')
    setType('LINK')
    setTitle('')
    setBodyHtml('<p>Текст обучающей страницы</p>')
    setIsDefault(false)
    setOpen(true)
  }

  function openEdit(c: Course) {
    setEditing(c)
    setName(c.name)
    setType(c.type)
    setTitle(c.title)
    setBodyHtml(c.bodyHtml)
    setIsDefault(c.isDefault)
    setOpen(true)
  }

  const saveMutation = useMutation({
    mutationFn: () => {
      const payload = { name, type, title, bodyHtml, isDefault }
      return editing ? api.patch(`/training-courses/${editing.id}`, payload) : api.post('/training-courses', payload)
    },
    onSuccess: () => {
      invalidate()
      setOpen(false)
      toast.success(editing ? 'Обучающая страница обновлена' : 'Обучающая страница создана')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось сохранить')),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/training-courses/${id}`),
    onSuccess: () => {
      invalidate()
      toast.success('Удалено')
    },
    onError: (err) => toast.error(errorMessage(err)),
  })

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Обучающие страницы"
        description="Показываются сотруднику после клика или отправки формы (post-action «Обучение») по ссылке /q/…"
        actions={
          canManage ? (
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogTrigger render={<Button onClick={openCreate}><Plus className="size-4" />Новая страница</Button>} />
              <DialogContent className="sm:max-w-[640px]">
                <DialogHeader>
                  <DialogTitle>{editing ? 'Редактирование обучающей страницы' : 'Новая обучающая страница'}</DialogTitle>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="tc-name">Название</Label>
                    <Input id="tc-name" value={name} onChange={(e) => setName(e.target.value)} />
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label>Тип</Label>
                    <Select value={type} onValueChange={(v) => v && setType(v)}>
                      <SelectTrigger>
                        <SelectValue>{(v: string) => TYPE_LABEL[v as Course['type']] ?? v}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {TYPES.map((t) => (
                          <SelectItem key={t} value={t}>{TYPE_LABEL[t]}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="tc-title">Заголовок на странице</Label>
                    <Input id="tc-title" value={title} onChange={(e) => setTitle(e.target.value)} />
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="tc-body">HTML-содержимое</Label>
                    <Textarea id="tc-body" rows={8} value={bodyHtml} onChange={(e) => setBodyHtml(e.target.value)} className="font-mono text-xs" />
                  </div>
                  <div className="flex items-center gap-2">
                    <Switch checked={isDefault} onCheckedChange={setIsDefault} />
                    <Label>По умолчанию для этого типа</Label>
                  </div>
                  <Button onClick={() => saveMutation.mutate()} disabled={!name || !title || saveMutation.isPending}>
                    {saveMutation.isPending ? 'Сохранение…' : 'Сохранить'}
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
          ) : undefined
        }
      />

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {courses?.map((c) => (
          <Card key={c.id} className="flex h-full flex-col">
            <CardHeader className="flex flex-row items-start justify-between gap-2 pb-2">
              <div className="min-w-0">
                <CardTitle className="text-base">{c.name}</CardTitle>
                <div className="mt-1 flex flex-wrap gap-1">
                  <Badge variant="outline">{TYPE_LABEL[c.type] ?? c.type}</Badge>
                  {c.isDefault && <Badge variant="secondary">По умолчанию</Badge>}
                </div>
              </div>
              {canManage && (
                <div className="flex gap-1">
                  <Button variant="ghost" size="sm" onClick={() => openEdit(c)} title="Редактировать">
                    <Pencil className="size-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    title="Удалить"
                    onClick={() => {
                      if (confirm(`Удалить «${c.name}»?`)) deleteMutation.mutate(c.id)
                    }}
                  >
                    <Trash2 className="size-4 text-destructive" />
                  </Button>
                </div>
              )}
            </CardHeader>
            <CardContent className="flex-1">
              <div className="text-sm font-medium">{c.title}</div>
              <div className="mt-1 line-clamp-3 text-xs text-muted-foreground">{c.bodyHtml.replace(/<[^>]+>/g, ' ')}</div>
            </CardContent>
          </Card>
        ))}
        {courses?.length === 0 && <p className="text-sm text-muted-foreground">Обучающих страниц пока нет.</p>}
      </div>
    </div>
  )
}
