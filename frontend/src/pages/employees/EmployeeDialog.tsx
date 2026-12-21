import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from 'sonner'

export interface CustomFieldDef {
  id: string
  key: string
  label: string
  type: 'STRING' | 'NUMBER' | 'BOOLEAN' | 'ENUM'
  options: string[] | null
  defaultValue?: unknown
}

export interface EmployeeFormValues {
  id: string
  email: string
  firstName: string
  lastName: string
  department: string | null
  position: string | null
  groupIds: string[]
  customFields: Record<string, unknown>
}

interface GroupOption {
  id: string
  name: string
}

const UNSET = '__unset__'

function defaultString(def: CustomFieldDef) {
  if (def.defaultValue === null || def.defaultValue === undefined) return ''
  return String(def.defaultValue)
}

export function EmployeeDialog({
  open,
  onOpenChange,
  employee,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  employee?: EmployeeFormValues | null
}) {
  const queryClient = useQueryClient()
  const [email, setEmail] = useState(employee?.email ?? '')
  const [firstName, setFirstName] = useState(employee?.firstName ?? '')
  const [lastName, setLastName] = useState(employee?.lastName ?? '')
  const [department, setDepartment] = useState(employee?.department ?? '')
  const [position, setPosition] = useState(employee?.position ?? '')
  const [groupIds, setGroupIds] = useState<string[]>(employee?.groupIds ?? [])
  const [customValues, setCustomValues] = useState<Record<string, string>>(() => {
    const values: Record<string, string> = {}
    for (const [key, value] of Object.entries(employee?.customFields ?? {})) {
      if (value === null || value === undefined) continue
      values[key] = String(value)
    }
    return values
  })

  const { data: groups = [] } = useQuery({
    queryKey: ['groups'],
    queryFn: () => api.get<GroupOption[]>('/groups').then((r) => r.data),
    enabled: open,
  })

  const { data: defs = [] } = useQuery({
    queryKey: ['custom-fields'],
    queryFn: () => api.get<CustomFieldDef[]>('/custom-fields').then((r) => r.data),
    enabled: open,
  })

  const saveMutation = useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      employee ? api.patch(`/employees/${employee.id}`, payload) : api.post('/employees', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['employees'] })
      toast.success(employee ? 'Сотрудник обновлён' : 'Сотрудник создан')
      onOpenChange(false)
    },
    onError: (err) => toast.error(errorMessage(err, 'Не удалось сохранить сотрудника')),
  })

  function toggleGroup(id: string, checked: boolean) {
    setGroupIds((prev) => (checked ? [...new Set([...prev, id])] : prev.filter((x) => x !== id)))
  }

  function setCustomValue(key: string, value: string) {
    setCustomValues((prev) => ({ ...prev, [key]: value }))
  }

  function handleSave() {
    const customFields: Record<string, unknown> = {}
    for (const def of defs) {
      const current = customValues[def.key] ?? (!employee ? defaultString(def) : '')
      const raw = current.trim()
      if (raw === '') continue
      if (def.type === 'NUMBER') {
        const num = Number(raw.replace(',', '.'))
        if (!Number.isFinite(num)) {
          toast.error(`Поле «${def.label}»: ожидается число`)
          return
        }
        customFields[def.key] = num
      } else if (def.type === 'BOOLEAN') {
        if (raw === 'true') customFields[def.key] = true
        else if (raw === 'false') customFields[def.key] = false
      } else {
        customFields[def.key] = current
      }
    }
    saveMutation.mutate({
      email: email.trim(),
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      department: department.trim() || undefined,
      position: position.trim() || undefined,
      groupIds,
      customFields,
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-3 overflow-hidden sm:max-w-[560px]">
        <DialogHeader className="shrink-0 pr-8">
          <DialogTitle>{employee ? 'Изменить сотрудника' : 'Новый сотрудник'}</DialogTitle>
        </DialogHeader>
        <div className="-mx-4 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="emp-email">Email</Label>
            <Input
              id="emp-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor="emp-first">Имя</Label>
              <Input id="emp-first" value={firstName} onChange={(e) => setFirstName(e.target.value)} />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="emp-last">Фамилия</Label>
              <Input id="emp-last" value={lastName} onChange={(e) => setLastName(e.target.value)} />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor="emp-department">Отдел</Label>
              <Input
                id="emp-department"
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="emp-position">Должность</Label>
              <Input
                id="emp-position"
                value={position}
                onChange={(e) => setPosition(e.target.value)}
              />
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <Label>Группы</Label>
            {groups.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Групп пока нет — создайте их на вкладке «Группы».
              </p>
            ) : (
              <div className="max-h-40 overflow-y-auto rounded-lg border p-1">
                {groups.map((g) => (
                  <label
                    key={g.id}
                    className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-2 hover:bg-muted/50"
                  >
                    <Checkbox
                      checked={groupIds.includes(g.id)}
                      onCheckedChange={(c) => toggleGroup(g.id, !!c)}
                    />
                    <span>{g.name}</span>
                  </label>
                ))}
              </div>
            )}
          </div>

          {defs.length > 0 && (
            <div className="flex flex-col gap-3">
              <div className="text-sm font-medium">Доп. поля</div>
              {defs.map((def) => {
                const value = customValues[def.key] ?? (!employee ? defaultString(def) : '')
                return (
                  <div key={def.id} className="flex flex-col gap-2">
                    <Label htmlFor={`cf-${def.key}`}>{def.label}</Label>
                    {def.type === 'BOOLEAN' || def.type === 'ENUM' ? (
                      <Select
                        value={value || UNSET}
                        onValueChange={(v) => setCustomValue(def.key, !v || v === UNSET ? '' : String(v))}
                      >
                        <SelectTrigger id={`cf-${def.key}`}>
                          <SelectValue placeholder="Не задано">
                            {(v: string) => {
                              if (!v || v === UNSET) return 'Не задано'
                              if (def.type === 'BOOLEAN') return v === 'true' ? 'Да' : 'Нет'
                              return v
                            }}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={UNSET}>Не задано</SelectItem>
                          {def.type === 'BOOLEAN' ? (
                            <>
                              <SelectItem value="true">Да</SelectItem>
                              <SelectItem value="false">Нет</SelectItem>
                            </>
                          ) : (
                            (Array.isArray(def.options) ? def.options.map(String) : []).map((opt) => (
                              <SelectItem key={opt} value={opt}>
                                {opt}
                              </SelectItem>
                            ))
                          )}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Input
                        id={`cf-${def.key}`}
                        type={def.type === 'NUMBER' ? 'number' : 'text'}
                        step={def.type === 'NUMBER' ? 'any' : undefined}
                        value={value}
                        onChange={(e) => setCustomValue(def.key, e.target.value)}
                      />
                    )}
                  </div>
                )
              })}
            </div>
          )}

        </div>
        <div className="-mx-4 -mb-4 flex shrink-0 justify-end gap-2 rounded-b-xl border-t bg-muted/50 p-4">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saveMutation.isPending}>
            Отмена
          </Button>
          <Button
            onClick={handleSave}
            disabled={
              !email.trim() || !firstName.trim() || !lastName.trim() || saveMutation.isPending
            }
          >
            {saveMutation.isPending ? 'Сохранение…' : employee ? 'Сохранить' : 'Создать'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
