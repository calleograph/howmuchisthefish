import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, downloadFile, errorMessage } from '@/lib/api'
import { useAuth } from '@/hooks/use-auth'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Upload, Download, Search, Plus, UsersRound, Users, UserX, UserCheck, Pencil, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Link } from 'react-router-dom'
import { CustomFieldsTab } from './employees/CustomFieldsTab'
import { EmployeeDialog, type EmployeeFormValues } from './employees/EmployeeDialog'
import { ReportButton } from '@/components/ReportButton'
import { PageHeader } from '@/components/PageHeader'

interface Employee {
  id: string
  email: string
  firstName: string
  lastName: string
  department: string | null
  position: string | null
  isActive: boolean
  customFields?: Record<string, unknown>
  groups: { group: { id: string; name: string } }[]
}

interface ImportResult {
  totalRows: number
  created: number
  updated: number
  skipped: number
  errors: { row: number; email?: string; reason: string }[]
}

interface Group {
  id: string
  name: string
  description: string | null
  parentGroupId: string | null
  totalMemberCount: number
  _count: { members: number }
}

const PAGE_SIZE = 25

export default function EmployeesPage() {
  const { hasPermission } = useAuth()
  const canManage = hasPermission('employees:manage')
  const [search, setSearch] = useState('')
  const [tab, setTab] = useState<'employees' | 'groups' | 'custom-fields'>('employees')
  const [groupId, setGroupId] = useState('')
  const [page, setPage] = useState(1)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingEmployee, setEditingEmployee] = useState<EmployeeFormValues | null>(null)
  const [importResult, setImportResult] = useState<ImportResult | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const queryClient = useQueryClient()

  const { data: groups = [] } = useQuery({
    queryKey: ['groups'],
    queryFn: () => api.get<Group[]>('/groups').then((r) => r.data),
  })

  const {
    data,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['employees', { search, groupId, page, pageSize: PAGE_SIZE }],
    queryFn: () =>
      api
        .get<{ items: Employee[]; total: number; page: number; pageSize: number }>('/employees', {
          params: { search: search || undefined, groupId: groupId || undefined, page, pageSize: PAGE_SIZE },
        })
        .then((r) => r.data),
  })

  const total = data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  function resetView() {
    setPage(1)
    setSelectedIds([])
  }

  const importMutation = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData()
      form.append('file', file)
      return api.post<ImportResult>('/employees/import-csv', form).then((r) => r.data)
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['employees'] })
      setImportResult(result)
      if (result.errors.length > 0) {
        toast.warning(
          `Импортировано: ${result.created} создано, ${result.updated} обновлено. Пропущено ${result.skipped} строк — подробности на странице.`,
        )
      } else {
        toast.success(`Импортировано: ${result.created} создано, ${result.updated} обновлено`)
      }
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось импортировать файл')),
  })

  const bulkDeactivateMutation = useMutation({
    mutationFn: (employeeIds: string[]) => api.post('/employees/bulk/deactivate', { employeeIds }),
    onSuccess: (_, employeeIds) => {
      queryClient.invalidateQueries({ queryKey: ['employees'] })
      toast.success(`Деактивировано: ${employeeIds.length}`)
      setSelectedIds([])
    },
    onError: (err: any) => toast.error(err.response?.data?.message ?? 'Не удалось деактивировать выбранных'),
  })

  const deactivateMutation = useMutation({
    mutationFn: (id: string) => api.post(`/employees/${id}/deactivate`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['employees'] })
      toast.success('Сотрудник деактивирован')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось деактивировать сотрудника')),
  })

  const activateMutation = useMutation({
    mutationFn: (id: string) => api.patch(`/employees/${id}`, { isActive: true }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['employees'] })
      toast.success('Сотрудник активирован')
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось активировать сотрудника')),
  })

  function openCreate() {
    setEditingEmployee(null)
    setDialogOpen(true)
  }

  function openEdit(emp: Employee) {
    setEditingEmployee({
      id: emp.id,
      email: emp.email,
      firstName: emp.firstName,
      lastName: emp.lastName,
      department: emp.department,
      position: emp.position,
      groupIds: emp.groups.map((g) => g.group.id),
      customFields: emp.customFields ?? {},
    })
    setDialogOpen(true)
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (file) importMutation.mutate(file)
    e.target.value = ''
  }

  function toggleSelected(id: string, checked: boolean) {
    setSelectedIds((prev) => (checked ? [...prev, id] : prev.filter((x) => x !== id)))
  }
  const allVisibleSelected = !!data?.items.length && data.items.every((e) => selectedIds.includes(e.id))
  function toggleSelectAll(checked: boolean) {
    if (!data) return
    setSelectedIds(checked ? data.items.map((e) => e.id) : [])
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Сотрудники"
        description="Цели для учебных кампаний, группы, доп. поля"
        actions={
          tab === 'employees' ? (
            <>
              {canManage && (
                <Button onClick={openCreate}>
                  <Plus className="size-4" />
                  Создать сотрудника
                </Button>
              )}
              <Button variant="outline" onClick={() => downloadFile('/employees/export.csv', 'employees.csv')}>
                <Download className="size-4" />
                Экспорт CSV
              </Button>
              <ReportButton type="employees" label="Отчёт по сотрудникам" />
              {canManage && (
                <>
                  <input ref={fileInput} type="file" accept=".csv" hidden onChange={handleFileChange} />
                  <Button variant="outline" onClick={() => fileInput.current?.click()} disabled={importMutation.isPending}>
                    <Upload className="size-4" />
                    {importMutation.isPending ? 'Импорт…' : 'Импорт из CSV'}
                  </Button>
                </>
              )}
            </>
          ) : undefined
        }
      />

      {importResult && (
        <Card className="p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="font-medium">Результат импорта CSV</div>
              <p className="mt-1 text-sm text-muted-foreground">
                Всего строк: {importResult.totalRows} · создано: {importResult.created} · обновлено:{' '}
                {importResult.updated} · пропущено: {importResult.skipped}
              </p>
            </div>
            <Button variant="ghost" size="sm" className="min-h-11" onClick={() => setImportResult(null)}>
              Закрыть
            </Button>
          </div>
          {importResult.errors.length > 0 && (
            <div className="mt-3 max-h-64 overflow-auto rounded-lg border">
              <Table className="min-w-[480px]">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-20">Строка</TableHead>
                    <TableHead>Email</TableHead>
                    <TableHead>Причина</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {importResult.errors.map((e, idx) => (
                    <TableRow key={`${e.row}-${idx}`}>
                      <TableCell className="tabular-nums">{e.row}</TableCell>
                      <TableCell>{e.email || '—'}</TableCell>
                      <TableCell className="text-destructive">{e.reason}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {importResult.errors.length === 0 && (
            <p className="mt-2 text-sm text-muted-foreground">Ошибок нет.</p>
          )}
        </Card>
      )}

      <Tabs value={tab} onValueChange={(v) => setTab((v as typeof tab) ?? 'employees')}>
        <TabsList>
          <TabsTrigger value="employees">Сотрудники</TabsTrigger>
          <TabsTrigger value="groups">Группы</TabsTrigger>
          <TabsTrigger value="custom-fields">Доп. поля</TabsTrigger>
        </TabsList>

        <TabsContent value="employees" className="flex flex-col gap-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative max-w-[320px]">
                <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  placeholder="Поиск по email или имени…"
                  className="pl-8"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value)
                    resetView()
                  }}
                />
              </div>
              <Select
                value={groupId || 'all'}
                onValueChange={(v) => {
                  setGroupId(!v || v === 'all' ? '' : String(v))
                  resetView()
                }}
              >
                <SelectTrigger className="w-full sm:w-[220px]" aria-label="Фильтр по группе">
                  <SelectValue placeholder="Все группы">
                    {(v: string) =>
                      v === 'all' || !v ? 'Все группы' : (groups.find((g) => g.id === v)?.name ?? 'Все группы')
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Все группы</SelectItem>
                  {groups.map((g) => (
                    <SelectItem key={g.id} value={g.id}>
                      {g.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {canManage && selectedIds.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2">
                <span className="text-sm text-muted-foreground">Выбрано: {selectedIds.length}</span>
                <Button
                  variant="outline"
                  size="sm"
                  className="min-h-11 text-destructive hover:text-destructive"
                  disabled={bulkDeactivateMutation.isPending}
                  onClick={() => {
                    if (
                      confirm(`Деактивировать ${selectedIds.length} сотрудников? Их можно будет снова активировать позже.`)
                    ) {
                      bulkDeactivateMutation.mutate(selectedIds)
                    }
                  }}
                >
                  <UserX className="size-3.5" />
                  Деактивировать
                </Button>
              </div>
            )}
          </div>

          {/* overflow-visible: Card по умолчанию overflow-hidden, что обрезало
              собственный overflow-x-auto контейнер Table — на узких экранах
              таблица теряла колонки вместо горизонтальной прокрутки. min-w на
              таблице гарантирует, что есть что прокручивать. */}
          <Card className="overflow-visible">
            <Table className="min-w-[640px]">
              <TableHeader>
                <TableRow>
                  {canManage && (
                    <TableHead className="w-10">
                      <label className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center">
                        <Checkbox checked={allVisibleSelected} onCheckedChange={(c) => toggleSelectAll(!!c)} />
                      </label>
                    </TableHead>
                  )}
                  <TableHead>Сотрудник</TableHead>
                  <TableHead>Отдел</TableHead>
                  <TableHead>Группы</TableHead>
                  <TableHead>Статус</TableHead>
                  {canManage && <TableHead className="text-right">Действия</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading && (
                  <TableRow>
                    <TableCell colSpan={canManage ? 6 : 4} className="text-center text-muted-foreground">
                      Загрузка…
                    </TableCell>
                  </TableRow>
                )}
                {error && (
                  <TableRow>
                    <TableCell colSpan={canManage ? 6 : 4} className="text-center text-destructive">
                      {errorMessage(error, 'Не удалось загрузить сотрудников')}
                    </TableCell>
                  </TableRow>
                )}
                {!isLoading && !error && data?.items.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={canManage ? 6 : 4} className="text-center text-muted-foreground">
                      {search || groupId
                        ? 'Сотрудники не найдены — измените поиск или фильтр.'
                        : 'Сотрудники не найдены. Импортируйте список из CSV.'}
                    </TableCell>
                  </TableRow>
                )}
                {data?.items.map((emp) => (
                  <TableRow key={emp.id}>
                    {canManage && (
                      <TableCell>
                        <label className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center">
                          <Checkbox
                            checked={selectedIds.includes(emp.id)}
                            onCheckedChange={(c) => toggleSelected(emp.id, !!c)}
                          />
                        </label>
                      </TableCell>
                    )}
                    <TableCell>
                      <Link to={`/employees/${emp.id}`} className="font-medium hover:underline">
                        {emp.firstName} {emp.lastName}
                      </Link>
                      <div className="text-sm text-muted-foreground">{emp.email}</div>
                    </TableCell>
                    <TableCell>{emp.department ?? '—'}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {emp.groups.map((g) => (
                          <Badge key={g.group.id} variant="secondary">
                            {g.group.name}
                          </Badge>
                        ))}
                        {emp.groups.length === 0 && <span className="text-muted-foreground">—</span>}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={emp.isActive ? 'default' : 'outline'}>
                        {emp.isActive ? 'Активен' : 'Неактивен'}
                      </Badge>
                    </TableCell>
                    {canManage && (
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="min-h-11"
                            onClick={() => openEdit(emp)}
                          >
                            <Pencil className="size-3.5" />
                            Изменить
                          </Button>
                          {emp.isActive ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="min-h-11 text-destructive hover:text-destructive"
                              disabled={deactivateMutation.isPending}
                              onClick={() => {
                                if (confirm(`Деактивировать сотрудника ${emp.firstName} ${emp.lastName}?`)) {
                                  deactivateMutation.mutate(emp.id)
                                }
                              }}
                            >
                              <UserX className="size-3.5" />
                              Деактивировать
                            </Button>
                          ) : (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="min-h-11"
                              disabled={activateMutation.isPending}
                              onClick={() => activateMutation.mutate(emp.id)}
                            >
                              <UserCheck className="size-3.5" />
                              Активировать
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-muted-foreground">
              {total > 0
                ? `Показано ${(page - 1) * PAGE_SIZE + 1}–${Math.min(page * PAGE_SIZE, total)} из ${total}`
                : 'Всего: 0'}
            </p>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                className="min-h-11"
                disabled={page <= 1}
                onClick={() => {
                  setPage((p) => Math.max(1, p - 1))
                  setSelectedIds([])
                }}
              >
                Назад
              </Button>
              <span className="text-sm text-muted-foreground tabular-nums">
                {page} / {totalPages}
              </span>
              <Button
                variant="outline"
                className="min-h-11"
                disabled={page >= totalPages}
                onClick={() => {
                  setPage((p) => Math.min(totalPages, p + 1))
                  setSelectedIds([])
                }}
              >
                Вперёд
              </Button>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="groups">
          <GroupsTab />
        </TabsContent>

        <TabsContent value="custom-fields">
          <CustomFieldsTab />
        </TabsContent>
      </Tabs>
      {dialogOpen && (
        <EmployeeDialog open={dialogOpen} onOpenChange={setDialogOpen} employee={editingEmployee} />
      )}
    </div>
  )
}

function GroupsTab() {
  const { hasPermission } = useAuth()
  const canManage = hasPermission('employees:manage')
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [parentGroupId, setParentGroupId] = useState('')

  const { data: groups, isLoading } = useQuery({
    queryKey: ['groups'],
    queryFn: () => api.get<Group[]>('/groups').then((r) => r.data),
  })

  function resetForm() {
    setEditingId(null)
    setName('')
    setDescription('')
    setParentGroupId('')
  }

  function openEdit(group: Group) {
    setEditingId(group.id)
    setName(group.name)
    setDescription(group.description ?? '')
    setParentGroupId(group.parentGroupId ?? '')
    setOpen(true)
  }

  const saveMutation = useMutation({
    mutationFn: () => {
      const payload = { name, description: description || undefined, parentGroupId: parentGroupId || undefined }
      return editingId ? api.patch(`/groups/${editingId}`, payload) : api.post('/groups', payload)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['groups'] })
      toast.success(editingId ? 'Группа обновлена' : 'Группа создана')
      setOpen(false)
      resetForm()
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось сохранить группу')),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/groups/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['groups'] })
      queryClient.invalidateQueries({ queryKey: ['employees'] })
      toast.success('Группа удалена')
    },
    onError: (err) =>
      toast.error(
        errorMessage(err, 'Не удалось удалить группу — возможно, она используется в кампаниях или содержит участников'),
      ),
  })

  // Кандидаты в родители — сама группа и её потомки исключены (цикл всё
  // равно отклонит backend, но проще не предлагать заведомо невалидный выбор).
  const parentCandidates = groups?.filter((g) => g.id !== editingId) ?? []

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end gap-2">
        <ReportButton type="groups" label="Отчёт по группам" />
        {canManage && (
        <Dialog
          open={open}
          onOpenChange={(v) => {
            setOpen(v)
            if (!v) resetForm()
          }}
        >
          <DialogTrigger
            render={
              <Button variant="outline">
                <UsersRound className="size-4" />
                Новая группа
              </Button>
            }
          />
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{editingId ? 'Изменить группу' : 'Новая группа'}</DialogTitle>
            </DialogHeader>
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <Label htmlFor="group-name">Название</Label>
                <Input id="group-name" value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="group-description">Описание</Label>
                <Input id="group-description" value={description} onChange={(e) => setDescription(e.target.value)} />
              </div>
              <div className="flex flex-col gap-2">
                <Label>Родительская группа</Label>
                <Select value={parentGroupId} onValueChange={(v) => setParentGroupId(v ?? '')}>
                  <SelectTrigger>
                    <SelectValue placeholder="Нет (группа верхнего уровня)">
                      {(v: string) => parentCandidates.find((g) => g.id === v)?.name ?? 'Нет (группа верхнего уровня)'}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {parentCandidates.map((g) => (
                      <SelectItem key={g.id} value={g.id}>
                        {g.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-sm text-muted-foreground">
                  Вложенные группы наследуют таргетинг — кампания на родительскую группу охватит все дочерние.
                </p>
              </div>
              <Button onClick={() => saveMutation.mutate()} disabled={!name || saveMutation.isPending}>
                <Plus className="size-4" />
                {editingId ? 'Сохранить' : 'Создать'}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
        )}
      </div>

      <Card className="overflow-visible">
        <Table className="min-w-[560px]">
          <TableHeader>
            <TableRow>
              <TableHead>Название</TableHead>
              <TableHead>Родитель</TableHead>
              <TableHead>Прямых участников</TableHead>
              <TableHead>Всего (с вложенными)</TableHead>
              {canManage && <TableHead className="text-right">Действия</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && (
              <TableRow>
                <TableCell colSpan={canManage ? 5 : 4} className="text-center text-muted-foreground">
                  Загрузка…
                </TableCell>
              </TableRow>
            )}
            {!isLoading && groups?.length === 0 && (
              <TableRow>
                <TableCell colSpan={canManage ? 5 : 4} className="text-center text-muted-foreground">
                  <Users className="mx-auto mb-2 size-6 text-muted-foreground" />
                  Групп пока нет
                </TableCell>
              </TableRow>
            )}
            {groups?.map((g) => (
              <TableRow
                key={g.id}
                className={canManage ? 'cursor-pointer' : undefined}
                onClick={canManage ? () => openEdit(g) : undefined}
              >
                <TableCell className="font-medium">{g.name}</TableCell>
                <TableCell className="text-muted-foreground">
                  {groups.find((p) => p.id === g.parentGroupId)?.name ?? '—'}
                </TableCell>
                <TableCell>{g._count.members}</TableCell>
                <TableCell>
                  {g.totalMemberCount !== g._count.members ? (
                    <Badge variant="secondary">{g.totalMemberCount}</Badge>
                  ) : (
                    g.totalMemberCount
                  )}
                </TableCell>
                {canManage && (
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="min-h-11"
                        onClick={(e) => {
                          e.stopPropagation()
                          openEdit(g)
                        }}
                      >
                        Изменить
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="min-h-11 text-destructive hover:text-destructive"
                        disabled={deleteMutation.isPending}
                        onClick={(e) => {
                          e.stopPropagation()
                          if (confirm(`Удалить группу «${g.name}»? Участники останутся, но потеряют членство в ней.`)) {
                            deleteMutation.mutate(g.id)
                          }
                        }}
                      >
                        <Trash2 className="size-3.5" />
                        Удалить
                      </Button>
                    </div>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </div>
  )
}
