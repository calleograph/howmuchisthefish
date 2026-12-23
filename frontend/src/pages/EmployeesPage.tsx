import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, downloadFile, errorMessage } from "@/lib/api";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Upload,
  Download,
  Search,
  Plus,
  UsersRound,
  Users,
  UserX,
  UserCheck,
  Pencil,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Link, useSearchParams } from "react-router-dom";
import { CustomFieldsTab } from "./employees/CustomFieldsTab";
import {
  EmployeeDialog,
  type EmployeeFormValues,
} from "./employees/EmployeeDialog";
import { ReportButton } from "@/components/ReportButton";
import { PageHeader } from "@/components/PageHeader";

interface Employee {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  department: string | null;
  position: string | null;
  isActive: boolean;
  customFields?: Record<string, unknown>;
  groups: { group: { id: string; name: string } }[];
}

interface ImportResult {
  totalRows: number;
  created: number;
  updated: number;
  skipped: number;
  errors: { row: number; email?: string; reason: string }[];
}

interface Group {
  id: string;
  name: string;
  description: string | null;
  parentGroupId: string | null;
  totalMemberCount: number;
  _count: { members: number };
}

const PAGE_SIZE = 25;

function buildGroupOptions(
  groups: Group[],
): Array<{ group: Group; depth: number }> {
  const ids = new Set(groups.map((g) => g.id));
  const byParent = new Map<string | null, Group[]>();
  for (const g of groups) {
    const parent =
      g.parentGroupId && ids.has(g.parentGroupId) ? g.parentGroupId : null;
    const list = byParent.get(parent) ?? [];
    list.push(g);
    byParent.set(parent, list);
  }
  const out: Array<{ group: Group; depth: number }> = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    const list = [...(byParent.get(parent) ?? [])].sort((a, b) =>
      a.name.localeCompare(b.name, "ru"),
    );
    for (const g of list) {
      if (seen.has(g.id)) continue;
      seen.add(g.id);
      out.push({ group: g, depth });
      walk(g.id, depth + 1);
    }
  };
  walk(null, 0);
  for (const g of groups) if (!seen.has(g.id)) out.push({ group: g, depth: 0 });
  return out;
}

function downloadSampleCsv() {
  const csv =
    "\uFEFFemail,firstName,lastName,department,position,groupNames,isActive\ntest.employee@example.org,Иван,Тестов,ИТ,Инженер,Отдел ИТ;Сотрудники,true\n";
  const url = URL.createObjectURL(
    new Blob([csv], { type: "text/csv;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "primer-sotrudnikov.csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function EmployeesPage() {
  const { hasPermission } = useAuth();
  const canManage = hasPermission("employees:manage");
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get("tab");
  const tab: "employees" | "groups" | "custom-fields" =
    tabParam === "groups" || tabParam === "custom-fields"
      ? tabParam
      : "employees";
  function setTab(v: string) {
    const next = new URLSearchParams(searchParams);
    if (v === "employees") next.delete("tab");
    else next.set("tab", v);
    setSearchParams(next, { replace: true });
  }
  // Фильтры живут в URL: ссылку на срез можно сохранить, а «Назад» из карточки сотрудника их не теряет.
  const search = searchParams.get("search") ?? "";
  const [searchInput, setSearchInput] = useState(search);
  const groupId = searchParams.get("groupId") ?? "";
  const isActiveFilter: "all" | "active" | "inactive" =
    searchParams.get("isActive") === "true"
      ? "active"
      : searchParams.get("isActive") === "false"
        ? "inactive"
        : "all";
  const includeSubgroups = searchParams.get("includeSubgroups") !== "false";
  function updateFilters(patch: Record<string, string | null>) {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(patch)) {
          if (v === null || v === "") next.delete(k);
          else next.set(k, v);
        }
        return next;
      },
      { replace: true },
    );
  }
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingEmployee, setEditingEmployee] =
    useState<EmployeeFormValues | null>(null);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [syncGroups, setSyncGroups] = useState(false);
  const [bulkGroupDialogOpen, setBulkGroupDialogOpen] = useState(false);
  const [bulkGroupId, setBulkGroupId] = useState("");
  const [bulkFieldsDialogOpen, setBulkFieldsDialogOpen] = useState(false);
  const [bulkDepartment, setBulkDepartment] = useState("");
  const [bulkPosition, setBulkPosition] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();

  const isActiveParam =
    isActiveFilter === "all"
      ? undefined
      : isActiveFilter === "active"
        ? "true"
        : "false";
  const includeSubgroupsParam =
    groupId && !includeSubgroups ? "false" : undefined;

  const { data: groups = [] } = useQuery({
    queryKey: ["groups"],
    queryFn: () => api.get<Group[]>("/groups").then((r) => r.data),
  });
  const groupOptions = buildGroupOptions(groups);

  const { data, isLoading, error } = useQuery({
    queryKey: [
      "employees",
      {
        search,
        groupId,
        page,
        pageSize: PAGE_SIZE,
        isActive: isActiveParam,
        includeSubgroups: includeSubgroupsParam,
      },
    ],
    queryFn: () =>
      api
        .get<{
          items: Employee[];
          total: number;
          page: number;
          pageSize: number;
        }>("/employees", {
          params: {
            search: search || undefined,
            groupId: groupId || undefined,
            isActive: isActiveParam,
            includeSubgroups: includeSubgroupsParam,
            page,
            pageSize: PAGE_SIZE,
          },
        })
        .then((r) => r.data),
  });

  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  function resetView() {
    setPage(1);
    setSelectedIds([]);
  }

  // Debounce поиска 300 мс: не дёргаем URL и API на каждый нажатый символ.
  useEffect(() => {
    setSearchInput(search);
  }, [search]);

  useEffect(() => {
    const next = searchInput.trim();
    if (next === search) return;
    const t = window.setTimeout(() => {
      updateFilters({ search: next || null });
      resetView();
    }, 300);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);

  const importMutation = useMutation({
    mutationFn: ({
      file,
      syncGroups: sync,
    }: {
      file: File;
      syncGroups: boolean;
    }) => {
      const form = new FormData();
      form.append("file", file);
      form.append("syncGroups", sync ? "true" : "false");
      return api
        .post<ImportResult>("/employees/import-csv", form)
        .then((r) => r.data);
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["employees"] });
      setImportResult(result);
      setImportDialogOpen(false);
      if (result.errors.length > 0) {
        toast.warning(
          `Импортировано: ${result.created} создано, ${result.updated} обновлено. Пропущено ${result.skipped} строк — подробности на странице.`,
        );
      } else {
        toast.success(
          `Импортировано: ${result.created} создано, ${result.updated} обновлено`,
        );
      }
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось импортировать файл")),
  });

  const bulkDeactivateMutation = useMutation({
    mutationFn: (employeeIds: string[]) =>
      api.post("/employees/bulk/deactivate", { employeeIds }),
    onSuccess: (_, employeeIds) => {
      queryClient.invalidateQueries({ queryKey: ["employees"] });
      toast.success(`Деактивировано: ${employeeIds.length}`);
      setSelectedIds([]);
    },
    onError: (err: any) =>
      toast.error(
        err.response?.data?.message ?? "Не удалось деактивировать выбранных",
      ),
  });

  const bulkAssignGroupMutation = useMutation({
    mutationFn: ({
      employeeIds,
      groupId: gid,
    }: {
      employeeIds: string[];
      groupId: string;
    }) =>
      api.post("/employees/bulk/assign-group", { employeeIds, groupId: gid }),
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ["employees"] });
      queryClient.invalidateQueries({ queryKey: ["groups"] });
      toast.success(
        `Группа назначена выбранным сотрудникам (${variables.employeeIds.length})`,
      );
      setBulkGroupDialogOpen(false);
      setBulkGroupId("");
      setSelectedIds([]);
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось назначить группу")),
  });

  const bulkUpdateFieldsMutation = useMutation({
    mutationFn: ({
      employeeIds,
      fields,
    }: {
      employeeIds: string[];
      fields: { department?: string; position?: string };
    }) => api.post("/employees/bulk/update-fields", { employeeIds, ...fields }),
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ["employees"] });
      toast.success(`Обновлено сотрудников: ${variables.employeeIds.length}`);
      setBulkFieldsDialogOpen(false);
      setBulkDepartment("");
      setBulkPosition("");
      setSelectedIds([]);
    },
    onError: (err) =>
      toast.error(
        errorMessage(err, "Не удалось обновить выбранных сотрудников"),
      ),
  });

  const deactivateMutation = useMutation({
    mutationFn: (id: string) => api.post(`/employees/${id}/deactivate`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["employees"] });
      toast.success("Сотрудник деактивирован");
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось деактивировать сотрудника")),
  });

  const activateMutation = useMutation({
    mutationFn: (id: string) =>
      api.patch(`/employees/${id}`, { isActive: true }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["employees"] });
      toast.success("Сотрудник активирован");
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось активировать сотрудника")),
  });

  function openCreate() {
    setEditingEmployee(null);
    setDialogOpen(true);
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
    });
    setDialogOpen(true);
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) importMutation.mutate({ file, syncGroups });
    e.target.value = "";
  }

  function exportCsv() {
    const qs = new URLSearchParams();
    const q = search.trim();
    if (q) qs.set("search", q);
    if (groupId) qs.set("groupId", groupId);
    if (isActiveFilter !== "all")
      qs.set("isActive", isActiveFilter === "active" ? "true" : "false");
    if (groupId && !includeSubgroups) qs.set("includeSubgroups", "false");
    const query = qs.toString();
    void downloadFile(
      `/employees/export.csv${query ? `?${query}` : ""}`,
      "employees.csv",
    );
  }

  function toggleSelected(id: string, checked: boolean) {
    setSelectedIds((prev) =>
      checked ? [...prev, id] : prev.filter((x) => x !== id),
    );
  }
  const allVisibleSelected =
    !!data?.items.length && data.items.every((e) => selectedIds.includes(e.id));
  function toggleSelectAll(checked: boolean) {
    if (!data) return;
    setSelectedIds(checked ? data.items.map((e) => e.id) : []);
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Сотрудники"
        description="Цели для учебных кампаний, группы, доп. поля"
        actions={
          tab === "employees" ? (
            <>
              {canManage && (
                <Button onClick={openCreate}>
                  <Plus className="size-4" />
                  Создать сотрудника
                </Button>
              )}
              <Button
                variant="outline"
                onClick={exportCsv}
                title="Выгружает сотрудников по текущим фильтрам с группами (groupNames) и доп. полями — файл можно редактировать и загружать обратно через «Импорт из CSV»"
              >
                <Download className="size-4" />
                Экспорт CSV
              </Button>
              <ReportButton type="employees" label="Отчёт по сотрудникам" />
              {canManage && (
                <>
                  <input
                    ref={fileInput}
                    type="file"
                    accept=".csv"
                    hidden
                    onChange={handleFileChange}
                  />
                  <Button
                    variant="outline"
                    onClick={() => setImportDialogOpen(true)}
                    disabled={importMutation.isPending}
                  >
                    <Upload className="size-4" />
                    {importMutation.isPending ? "Импорт…" : "Импорт из CSV"}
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
                Всего строк: {importResult.totalRows} · создано:{" "}
                {importResult.created} · обновлено: {importResult.updated} ·
                пропущено: {importResult.skipped}
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="min-h-11"
              onClick={() => setImportResult(null)}
            >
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
                  {importResult.errors.slice(0, 50).map((e, idx) => (
                    <TableRow key={`${e.row}-${idx}`}>
                      <TableCell className="tabular-nums">{e.row}</TableCell>
                      <TableCell>{e.email || "—"}</TableCell>
                      <TableCell className="text-destructive">
                        {e.reason}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {importResult.errors.length > 50 && (
            <p className="mt-2 text-xs text-muted-foreground">
              Показаны первые 50 из {importResult.errors.length} ошибок (полный
              список причин считается на сервере — исправьте файл и повторите).
            </p>
          )}
          {importResult.errors.length === 0 && (
            <p className="mt-2 text-sm text-muted-foreground">Ошибок нет.</p>
          )}
        </Card>
      )}

      <Tabs value={tab} onValueChange={(v) => setTab(v ?? "employees")}>
        <TabsList>
          <TabsTrigger value="employees">Сотрудники</TabsTrigger>
          <TabsTrigger value="groups">Группы</TabsTrigger>
          <TabsTrigger value="custom-fields">Доп. поля</TabsTrigger>
        </TabsList>

        <TabsContent value="employees" className="flex flex-col gap-4">
          <div className="flex flex-col gap-3 xl:flex-row xl:items-start xl:justify-between">
            <div className="flex flex-1 flex-col gap-2">
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                <div className="relative w-full sm:max-w-[260px]">
                  <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    placeholder="Поиск по ФИО или email…"
                    aria-label="Поиск сотрудников по ФИО или email"
                    className="pl-9"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                  />
                </div>
                <Select
                  value={groupId || "all"}
                  onValueChange={(v) => {
                    const gid = !v || v === "all" ? "" : String(v);
                    updateFilters({
                      groupId: gid || null,
                      includeSubgroups: gid
                        ? includeSubgroups
                          ? null
                          : "false"
                        : null,
                    });
                    resetView();
                  }}
                >
                  <SelectTrigger
                    className="w-full sm:w-[220px]"
                    aria-label="Фильтр по группе"
                  >
                    <SelectValue placeholder="Все группы">
                      {(v: string) =>
                        v === "all" || !v
                          ? "Все группы"
                          : (groups.find((g) => g.id === v)?.name ??
                            "Все группы")
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Все группы</SelectItem>
                    {groupOptions.map(({ group: g, depth }) => (
                      <SelectItem key={g.id} value={g.id}>
                        {depth > 0 ? `${"— ".repeat(depth)}` : ""}
                        {g.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select
                  value={isActiveFilter}
                  onValueChange={(v) => {
                    const st = (v as typeof isActiveFilter) ?? "all";
                    updateFilters({
                      isActive:
                        st === "all"
                          ? null
                          : st === "active"
                            ? "true"
                            : "false",
                    });
                    resetView();
                  }}
                >
                  <SelectTrigger
                    className="w-full sm:w-[160px]"
                    aria-label="Фильтр по статусу"
                  >
                    <SelectValue placeholder="Все статусы">
                      {(v: string) =>
                        v === "active"
                          ? "Активные"
                          : v === "inactive"
                            ? "Неактивные"
                            : "Все статусы"
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Все статусы</SelectItem>
                    <SelectItem value="active">Активные</SelectItem>
                    <SelectItem value="inactive">Неактивные</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {groupId && (
                <label className="flex w-fit cursor-pointer items-center gap-2 text-sm text-muted-foreground">
                  <Checkbox
                    checked={includeSubgroups}
                    onCheckedChange={(c) => {
                      updateFilters({
                        includeSubgroups: c ? null : "false",
                      });
                      resetView();
                    }}
                  />
                  С учётом вложенных групп
                </label>
              )}
            </div>
            {canManage && selectedIds.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2">
                <span className="text-sm text-muted-foreground">
                  Выбрано на странице: {selectedIds.length}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="min-h-11"
                  onClick={() => setBulkGroupDialogOpen(true)}
                >
                  <UsersRound className="size-3.5" />В группу…
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="min-h-11"
                  onClick={() => setBulkFieldsDialogOpen(true)}
                >
                  <Pencil className="size-3.5" />
                  Отдел/должность…
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="min-h-11 text-destructive hover:text-destructive"
                  disabled={bulkDeactivateMutation.isPending}
                  onClick={() => {
                    if (
                      confirm(
                        `Деактивировать ${selectedIds.length} сотрудников? Их можно будет снова активировать позже.`,
                      )
                    ) {
                      bulkDeactivateMutation.mutate(selectedIds);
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
                        <Checkbox
                          aria-label="Выбрать всех сотрудников на текущей странице"
                          checked={allVisibleSelected}
                          onCheckedChange={(c) => toggleSelectAll(!!c)}
                        />
                      </label>
                    </TableHead>
                  )}
                  <TableHead>Сотрудник</TableHead>
                  <TableHead>Отдел</TableHead>
                  <TableHead>Группы</TableHead>
                  <TableHead>Статус</TableHead>
                  {canManage && (
                    <TableHead className="text-right">Действия</TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading && (
                  <TableRow>
                    <TableCell
                      colSpan={canManage ? 6 : 4}
                      className="text-center text-muted-foreground"
                    >
                      Загрузка…
                    </TableCell>
                  </TableRow>
                )}
                {error && (
                  <TableRow>
                    <TableCell
                      colSpan={canManage ? 6 : 4}
                      className="text-center text-destructive"
                    >
                      {errorMessage(error, "Не удалось загрузить сотрудников")}
                    </TableCell>
                  </TableRow>
                )}
                {!isLoading && !error && data?.items.length === 0 && (
                  <TableRow>
                    <TableCell
                      colSpan={canManage ? 6 : 4}
                      className="text-center text-muted-foreground"
                    >
                      {search || groupId || isActiveFilter !== "all"
                        ? "Сотрудники не найдены — измените поиск или фильтр."
                        : "Сотрудники не найдены. Импортируйте список из CSV."}
                    </TableCell>
                  </TableRow>
                )}
                {data?.items.map((emp) => (
                  <TableRow key={emp.id}>
                    {canManage && (
                      <TableCell>
                        <label className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center">
                          <Checkbox
                            aria-label={`Выбрать сотрудника ${emp.firstName} ${emp.lastName}`}
                            checked={selectedIds.includes(emp.id)}
                            onCheckedChange={(c) => toggleSelected(emp.id, !!c)}
                          />
                        </label>
                      </TableCell>
                    )}
                    <TableCell>
                      <Link
                        to={`/employees/${emp.id}`}
                        className="font-medium hover:underline"
                      >
                        {emp.firstName} {emp.lastName}
                      </Link>
                      <div className="text-sm text-muted-foreground">
                        {emp.email}
                      </div>
                    </TableCell>
                    <TableCell>{emp.department ?? "—"}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {emp.groups.map((g) => (
                          <Badge key={g.group.id} variant="secondary">
                            {g.group.name}
                          </Badge>
                        ))}
                        {emp.groups.length === 0 && (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={emp.isActive ? "default" : "outline"}>
                        {emp.isActive ? "Активен" : "Неактивен"}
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
                                if (
                                  confirm(
                                    `Деактивировать сотрудника ${emp.firstName} ${emp.lastName}?`,
                                  )
                                ) {
                                  deactivateMutation.mutate(emp.id);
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
                : "Всего: 0"}
            </p>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                className="min-h-11"
                disabled={page <= 1}
                onClick={() => {
                  setPage((p) => Math.max(1, p - 1));
                  setSelectedIds([]);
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
                  setPage((p) => Math.min(totalPages, p + 1));
                  setSelectedIds([]);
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
        <EmployeeDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          employee={editingEmployee}
        />
      )}

      <Dialog open={importDialogOpen} onOpenChange={setImportDialogOpen}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>Импорт сотрудников из CSV</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
              Поддерживаемые колонки: <code>email</code> (обязательно),{" "}
              <code>firstName</code>, <code>lastName</code>,{" "}
              <code>department</code>, <code>position</code>,{" "}
              <code>groupNames</code> (несколько групп через «;»),{" "}
              <code>isActive</code> (true/false/1/0/да/нет) и ключи доп. полей.
            </p>
            <Button
              variant="outline"
              className="w-fit"
              onClick={downloadSampleCsv}
            >
              <Download className="size-4" />
              Скачать пример CSV
            </Button>
            <div className="flex flex-col gap-1.5 rounded-md border p-3">
              <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
                <Checkbox
                  checked={syncGroups}
                  onCheckedChange={(c) => setSyncGroups(!!c)}
                />
                Заменять группы из файла
              </label>
              <p className="text-xs text-muted-foreground">
                По умолчанию группы из файла добавляются к текущим. Если
                включить — список групп сотрудника заменяется списком из колонки
                groupNames (пустая ячейка очищает группы). Колонка isActive
                управляет активностью.
              </p>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => setImportDialogOpen(false)}
              >
                Отмена
              </Button>
              <Button
                onClick={() => fileInput.current?.click()}
                disabled={importMutation.isPending}
              >
                <Upload className="size-4" />
                {importMutation.isPending
                  ? "Импорт…"
                  : "Выбрать файл и импортировать"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={bulkGroupDialogOpen}
        onOpenChange={(o) => {
          setBulkGroupDialogOpen(o);
          if (!o) setBulkGroupId("");
        }}
      >
        <DialogContent className="sm:max-w-[460px]">
          <DialogHeader>
            <DialogTitle>Назначить группу выбранным сотрудникам</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
              Выбрано: {selectedIds.length}. Группа добавится к текущим группам
              сотрудников.
            </p>
            <div className="flex flex-col gap-2">
              <Label>Группа</Label>
              <Select
                value={bulkGroupId || "none"}
                onValueChange={(v) =>
                  setBulkGroupId(v === "none" || !v ? "" : String(v))
                }
              >
                <SelectTrigger aria-label="Группа для назначения">
                  <SelectValue placeholder="Выберите группу">
                    {(v: string) =>
                      v === "none" || !v
                        ? "Выберите группу"
                        : (groups.find((g) => g.id === v)?.name ??
                          "Выберите группу")
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Выберите группу</SelectItem>
                  {groupOptions.map(({ group: g, depth }) => (
                    <SelectItem key={g.id} value={g.id}>
                      {depth > 0 ? `${"— ".repeat(depth)}` : ""}
                      {g.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => setBulkGroupDialogOpen(false)}
              >
                Отмена
              </Button>
              <Button
                disabled={!bulkGroupId || bulkAssignGroupMutation.isPending}
                onClick={() => {
                  if (bulkGroupId) {
                    bulkAssignGroupMutation.mutate({
                      employeeIds: selectedIds,
                      groupId: bulkGroupId,
                    });
                  }
                }}
              >
                Назначить
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={bulkFieldsDialogOpen}
        onOpenChange={(o) => {
          setBulkFieldsDialogOpen(o);
          if (!o) {
            setBulkDepartment("");
            setBulkPosition("");
          }
        }}
      >
        <DialogContent className="sm:max-w-[460px]">
          <DialogHeader>
            <DialogTitle>Изменить отдел и должность</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
              Выбрано: {selectedIds.length}. Заполните только те поля, которые
              нужно изменить, — пустые поля останутся прежними.
            </p>
            <div className="flex flex-col gap-2">
              <Label htmlFor="bulk-department">Отдел</Label>
              <Input
                id="bulk-department"
                value={bulkDepartment}
                maxLength={200}
                onChange={(e) => setBulkDepartment(e.target.value)}
                placeholder="Например, Отдел продаж"
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="bulk-position">Должность</Label>
              <Input
                id="bulk-position"
                value={bulkPosition}
                maxLength={200}
                onChange={(e) => setBulkPosition(e.target.value)}
                placeholder="Например, Менеджер"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => setBulkFieldsDialogOpen(false)}
              >
                Отмена
              </Button>
              <Button
                disabled={
                  (!bulkDepartment.trim() && !bulkPosition.trim()) ||
                  bulkUpdateFieldsMutation.isPending
                }
                onClick={() => {
                  const fields = {
                    ...(bulkDepartment.trim()
                      ? { department: bulkDepartment.trim() }
                      : {}),
                    ...(bulkPosition.trim()
                      ? { position: bulkPosition.trim() }
                      : {}),
                  };
                  if (!fields.department && !fields.position) return;
                  bulkUpdateFieldsMutation.mutate({
                    employeeIds: selectedIds,
                    fields,
                  });
                }}
              >
                Сохранить
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function GroupsTab() {
  const { hasPermission } = useAuth();
  const canManage = hasPermission("employees:manage");
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [parentGroupId, setParentGroupId] = useState("");

  const { data: groups, isLoading } = useQuery({
    queryKey: ["groups"],
    queryFn: () => api.get<Group[]>("/groups").then((r) => r.data),
  });

  function resetForm() {
    setEditingId(null);
    setName("");
    setDescription("");
    setParentGroupId("");
  }

  function openEdit(group: Group) {
    setEditingId(group.id);
    setName(group.name);
    setDescription(group.description ?? "");
    setParentGroupId(group.parentGroupId ?? "");
    setOpen(true);
  }

  const saveMutation = useMutation({
    mutationFn: () => {
      const payload = {
        name: name.trim(),
        description: description.trim() || undefined,
        parentGroupId: parentGroupId || (editingId ? null : undefined),
      };
      return editingId
        ? api.patch(`/groups/${editingId}`, payload)
        : api.post("/groups", payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["groups"] });
      toast.success(editingId ? "Группа обновлена" : "Группа создана");
      setOpen(false);
      resetForm();
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось сохранить группу")),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/groups/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["groups"] });
      queryClient.invalidateQueries({ queryKey: ["employees"] });
      toast.success("Группа удалена");
    },
    onError: (err) =>
      toast.error(
        errorMessage(
          err,
          "Не удалось удалить группу — возможно, она используется в кампаниях или содержит участников",
        ),
      ),
  });

  // Кандидаты в родители — сама группа и ВСЕ её потомки исключены (иначе диалог
  // предлагает заведомо циклическую вложенность, которую потом отклонит backend).
  const excludedIds = new Set<string>();
  if (editingId) {
    excludedIds.add(editingId);
    let changed = true;
    while (changed) {
      changed = false;
      for (const g of groups ?? []) {
        if (
          g.parentGroupId &&
          excludedIds.has(g.parentGroupId) &&
          !excludedIds.has(g.id)
        ) {
          excludedIds.add(g.id);
          changed = true;
        }
      }
    }
  }
  const parentCandidates = buildGroupOptions(groups ?? [])
    .filter(({ group }) => !excludedIds.has(group.id))
    .map(({ group, depth }) => ({
      group,
      label: `${"— ".repeat(depth)}${group.name}`,
    }));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end gap-2">
        <ReportButton type="groups" label="Отчёт по группам" />
        {canManage && (
          <Dialog
            open={open}
            onOpenChange={(v) => {
              setOpen(v);
              if (!v) resetForm();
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
                <DialogTitle>
                  {editingId ? "Изменить группу" : "Новая группа"}
                </DialogTitle>
              </DialogHeader>
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="group-name">Название</Label>
                  <Input
                    id="group-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="group-description">Описание</Label>
                  <Input
                    id="group-description"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-2">
                  <Label id="group-parent-label">Родительская группа</Label>
                  <Select
                    value={parentGroupId || "root"}
                    onValueChange={(v) =>
                      setParentGroupId(!v || v === "root" ? "" : String(v))
                    }
                  >
                    <SelectTrigger aria-labelledby="group-parent-label" className="w-full">
                      <SelectValue placeholder="Нет (верхний уровень)">
                        {(v: string) =>
                          !v || v === "root"
                            ? "Нет (верхний уровень)"
                            : (parentCandidates.find((c) => c.group.id === v)
                                ?.label ?? "Нет (верхний уровень)")
                        }
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="root">Нет (верхний уровень)</SelectItem>
                      {parentCandidates.map(({ group, label }) => (
                        <SelectItem key={group.id} value={group.id}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-sm text-muted-foreground">
                    Вложенные группы наследуют таргетинг — кампания на
                    родительскую группу охватит все дочерние.
                  </p>
                </div>
                <Button
                  onClick={() => saveMutation.mutate()}
                  disabled={!name.trim() || saveMutation.isPending}
                >
                  <Plus className="size-4" />
                  {editingId ? "Сохранить" : "Создать"}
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
              {canManage && (
                <TableHead className="text-right">Действия</TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && (
              <TableRow>
                <TableCell
                  colSpan={canManage ? 5 : 4}
                  className="text-center text-muted-foreground"
                >
                  Загрузка…
                </TableCell>
              </TableRow>
            )}
            {!isLoading && groups?.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={canManage ? 5 : 4}
                  className="text-center text-muted-foreground"
                >
                  <Users className="mx-auto mb-2 size-6 text-muted-foreground" />
                  Групп пока нет
                </TableCell>
              </TableRow>
            )}
            {groups?.map((g) => (
              <TableRow
                key={g.id}
                className={canManage ? "cursor-pointer" : undefined}
                onClick={canManage ? () => openEdit(g) : undefined}
              >
                <TableCell className="font-medium">{g.name}</TableCell>
                <TableCell className="text-muted-foreground">
                  {groups.find((p) => p.id === g.parentGroupId)?.name ?? "—"}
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
                          e.stopPropagation();
                          openEdit(g);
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
                          e.stopPropagation();
                          if (
                            confirm(
                              `Удалить группу «${g.name}»? Участники останутся, но потеряют членство в ней.`,
                            )
                          ) {
                            deleteMutation.mutate(g.id);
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
  );
}
