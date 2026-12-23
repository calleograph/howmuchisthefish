import { useState } from "react";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Plus,
  Play,
  Pause,
  Square,
  Pencil,
  Copy,
  Search,
  Archive,
  RotateCcw,
} from "lucide-react";
import { toast } from "sonner";
import {
  Link,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import { ReportButton } from "@/components/ReportButton";
import { PageHeader } from "@/components/PageHeader";
import {
  formatNumber,
  formatPercent,
} from "@/components/analytics/stats-format";

interface Campaign {
  id: string;
  name: string;
  status: "DRAFT" | "SCHEDULED" | "RUNNING" | "PAUSED" | "FINISHED" | "FAILED";
  scheduledAt?: string | null;
  createdAt?: string;
  archivedAt?: string | null;
  _count: { targets: number; events: number };
}

interface CampaignCompareRow {
  campaignId: string;
  name: string;
  status: string;
  totalTargets: number;
  sent: number;
  opened: number;
  clicked: number;
  submitted: number;
  reportedPhishing: number;
  submissionRate: number;
}

const STATUS_LABEL: Record<Campaign["status"], string> = {
  DRAFT: "Черновик",
  SCHEDULED: "Запланирована",
  RUNNING: "Выполняется",
  PAUSED: "Приостановлена",
  FINISHED: "Завершена",
  FAILED: "Сбой",
};

const STATUS_VARIANT: Record<
  Campaign["status"],
  "default" | "secondary" | "destructive" | "outline"
> = {
  DRAFT: "outline",
  SCHEDULED: "secondary",
  RUNNING: "default",
  PAUSED: "secondary",
  FINISHED: "secondary",
  FAILED: "destructive",
};

const STATUS_FILTERS: Array<{
  value: "ALL" | Campaign["status"];
  label: string;
}> = [
  { value: "ALL", label: "Все статусы" },
  { value: "DRAFT", label: "Черновики" },
  { value: "SCHEDULED", label: "Запланированные" },
  { value: "RUNNING", label: "Выполняются" },
  { value: "PAUSED", label: "На паузе" },
  { value: "FINISHED", label: "Завершённые" },
  { value: "FAILED", label: "С ошибкой" },
];

const ARCHIVE_FILTERS: Array<{
  value: "active" | "archived" | "all";
  label: string;
}> = [
  { value: "active", label: "Без архива" },
  { value: "archived", label: "В архиве" },
  { value: "all", label: "Все кампании" },
];

export default function CampaignsPage() {
  const { hasPermission } = useAuth();
  const canManage = hasPermission("campaigns:manage");
  const canViewAnalytics = hasPermission("analytics:read");
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | Campaign["status"]>(
    "ALL",
  );
  const [searchParams, setSearchParams] = useSearchParams();
  const archiveParam = searchParams.get("archived");
  const archiveFilter: "active" | "archived" | "all" =
    archiveParam === "archived" || archiveParam === "all"
      ? archiveParam
      : "active";
  const setArchiveFilter = (next: "active" | "archived" | "all") => {
    const nextParams = new URLSearchParams(searchParams);
    if (next === "active") nextParams.delete("archived");
    else nextParams.set("archived", next);
    setSearchParams(nextParams, { replace: true });
  };

  const {
    data: campaigns,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ["campaigns"],
    queryFn: () => api.get<Campaign[]>("/campaigns").then((r) => r.data),
  });

  const { data: compareRows } = useQuery({
    queryKey: ["reports", "compare-campaigns"],
    queryFn: () =>
      api
        .get<CampaignCompareRow[]>("/reports/compare-campaigns")
        .then((r) => r.data),
    enabled: canViewAnalytics,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const compareById = new Map(
    (compareRows ?? []).map((row) => [row.campaignId, row]),
  );

  const actionMutation = useMutation({
    mutationFn: ({ id, action }: { id: string; action: string }) =>
      api.post(`/campaigns/${id}/${action}`),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["campaigns"] });
      queryClient.invalidateQueries({
        queryKey: ["reports", "compare-campaigns"],
      });
      toast.success(
        variables.action === "unarchive"
          ? "Кампания возвращена из архива"
          : variables.action === "archive"
            ? "Кампания отправлена в архив"
            : "Статус кампании обновлён",
      );
    },
    onError: (err: any) =>
      toast.error(err.response?.data?.message ?? "Действие недопустимо"),
  });

  function startCampaign(c: Campaign) {
    if (
      confirm(
        `Запустить кампанию «${c.name}»? Получателей: ${c._count.targets}. Письма сразу будут поставлены в очередь отправки.`,
      )
    ) {
      actionMutation.mutate({ id: c.id, action: "start" });
    }
  }

  function finishCampaign(c: Campaign) {
    if (
      confirm(
        `Завершить кампанию «${c.name}»? Незавершённые отправки будут остановлены.`,
      )
    ) {
      actionMutation.mutate({ id: c.id, action: "finish" });
    }
  }

  const duplicateMutation = useMutation({
    mutationFn: (id: string) =>
      api
        .post<{ id: string }>(`/campaigns/${id}/duplicate`)
        .then((r) => r.data),
    onSuccess: (copy) => {
      queryClient.invalidateQueries({ queryKey: ["campaigns"] });
      queryClient.invalidateQueries({
        queryKey: ["reports", "compare-campaigns"],
      });
      toast.success("Создана копия кампании (черновик)");
      navigate(`/campaigns/${copy.id}`);
    },
    onError: (err: any) =>
      toast.error(errorMessage(err, "Не удалось дублировать кампанию")),
  });

  const query = search.trim().toLowerCase();
  const filtered = (campaigns ?? []).filter((c) => {
    if (archiveFilter === "active" && c.archivedAt) return false;
    if (archiveFilter === "archived" && !c.archivedAt) return false;
    if (statusFilter !== "ALL" && c.status !== statusFilter) return false;
    if (query && !c.name.toLowerCase().includes(query)) return false;
    return true;
  });
  const hasFilters =
    !!query || statusFilter !== "ALL" || archiveFilter !== "active";
  const total = campaigns?.length ?? 0;
  const columnCount = 3 + (canViewAnalytics ? 5 : 0) + (canManage ? 1 : 0);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Кампании"
        description="Учебные фишинговые рассылки"
        actions={
          <>
            <ReportButton
              type="campaigns"
              label="Отчёт по кампаниям"
              filters={{ status: statusFilter !== "ALL" ? statusFilter : undefined }}
            />
            {canManage && (
              <Button
                nativeButton={false}
                render={<Link to="/campaigns/new" />}
              >
                <Plus className="size-4" />
                Новая кампания
              </Button>
            )}
          </>
        }
      />

      <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <div className="relative w-full sm:max-w-xs">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="Поиск по названию…"
              aria-label="Поиск кампаний по названию"
              className="min-h-11 pl-9"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <Select
            value={statusFilter}
            onValueChange={(v) =>
              setStatusFilter((v as typeof statusFilter) ?? "ALL")
            }
          >
            <SelectTrigger
              className="w-full sm:w-[180px]"
              aria-label="Фильтр по статусу кампании"
            >
              <SelectValue>
                {(v: string) =>
                  STATUS_FILTERS.find((f) => f.value === v)?.label ??
                  "Все статусы"
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {STATUS_FILTERS.map((f) => (
                <SelectItem key={f.value} value={f.value}>
                  {f.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={archiveFilter}
            onValueChange={(v) =>
              setArchiveFilter((v as "active" | "archived" | "all") ?? "active")
            }
          >
            <SelectTrigger
              className="w-full sm:w-[165px]"
              aria-label="Фильтр по архиву"
            >
              <SelectValue>
                {(v: string) =>
                  ARCHIVE_FILTERS.find((f) => f.value === v)?.label ??
                  "Без архива"
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {ARCHIVE_FILTERS.map((f) => (
                <SelectItem key={f.value} value={f.value}>
                  {f.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {hasFilters && (
            <Button
              variant="ghost"
              className="min-h-11 w-fit"
              onClick={() => {
                setSearch("");
                setStatusFilter("ALL");
                setArchiveFilter("active");
              }}
            >
              Сбросить фильтры
            </Button>
          )}
        </div>
        {!isLoading && !isError && total > 0 && (
          <span
            className="shrink-0 text-sm text-muted-foreground tabular-nums"
            title="Показаны кампании с учётом поиска, статуса и фильтра архива; второе число — всего кампаний"
          >
            Показано: {filtered.length} из {total}
          </span>
        )}
      </div>

      <Card className="overflow-visible">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Название</TableHead>
              <TableHead>Статус</TableHead>
              <TableHead className="text-right">Получателей</TableHead>
              {canViewAnalytics && (
                <>
                  <TableHead className="text-right">Отправлено</TableHead>
                  <TableHead className="text-right">Открыто</TableHead>
                  <TableHead className="text-right">Переходы</TableHead>
                  <TableHead className="text-right">Формы</TableHead>
                  <TableHead
                    className="text-right"
                    title="Доля уникальных получателей, отправивших форму, от общего числа получателей кампании"
                  >
                    Конверсия
                  </TableHead>
                </>
              )}
              {canManage && (
                <TableHead className="text-right">Действия</TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && (
              <TableRow>
                <TableCell
                  colSpan={columnCount}
                  className="py-8 text-center text-muted-foreground"
                >
                  Загрузка…
                </TableCell>
              </TableRow>
            )}
            {isError && !isLoading && (
              <TableRow>
                <TableCell
                  colSpan={columnCount}
                  className="py-8 text-center text-destructive"
                >
                  {errorMessage(error, "Не удалось загрузить кампании")}{" "}
                  <button
                    type="button"
                    className="underline"
                    onClick={() => void refetch()}
                  >
                    Повторить
                  </button>
                </TableCell>
              </TableRow>
            )}
            {!isLoading && !isError && total === 0 && (
              <TableRow>
                <TableCell
                  colSpan={columnCount}
                  className="py-10 text-center text-muted-foreground"
                >
                  <p>Кампаний пока нет.</p>
                  {canManage && (
                    <Button
                      className="mt-3"
                      nativeButton={false}
                      render={<Link to="/campaigns/new" />}
                    >
                      <Plus className="size-4" /> Создать первую кампанию
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            )}
            {!isLoading && !isError && total > 0 && filtered.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={columnCount}
                  className="py-8 text-center text-muted-foreground"
                >
                  Нет кампаний по выбранным условиям
                </TableCell>
              </TableRow>
            )}
            {filtered.map((c) => {
              const cmp = canViewAnalytics ? compareById.get(c.id) : undefined;
              return (
                <TableRow key={c.id}>
                  <TableCell>
                    <Link
                      to={`/campaigns/${c.id}`}
                      className="block max-w-[180px] truncate font-medium hover:underline"
                      title={c.name}
                    >
                      {c.name}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1">
                      <Badge variant={STATUS_VARIANT[c.status]}>
                        {STATUS_LABEL[c.status]}
                      </Badge>
                      {c.archivedAt && (
                        <Badge
                          variant="outline"
                          title={`В архиве с ${new Date(c.archivedAt).toLocaleString("ru-RU")}`}
                        >
                          Архив
                        </Badge>
                      )}
                    </div>
                    {c.status === "SCHEDULED" && c.scheduledAt && (
                      <div className="mt-1 text-xs text-muted-foreground">
                        {new Date(c.scheduledAt).toLocaleString("ru-RU")}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {c._count.targets}
                  </TableCell>
                  {canViewAnalytics && (
                    <>
                      <TableCell className="text-right tabular-nums">
                        {cmp ? formatNumber(cmp.sent) : "—"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {cmp ? formatNumber(cmp.opened) : "—"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {cmp ? formatNumber(cmp.clicked) : "—"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {cmp ? formatNumber(cmp.submitted) : "—"}
                      </TableCell>
                      <TableCell
                        className="text-right font-medium tabular-nums"
                        title="Доля уникальных получателей, отправивших форму, от общего числа получателей кампании"
                      >
                        {cmp ? formatPercent(cmp.submissionRate) : "—"}
                      </TableCell>
                    </>
                  )}
                  {canManage && (
                    <TableCell className="text-right">
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        {c.archivedAt ? (
                          <>
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 gap-1 px-2 text-xs"
                              title="Вернуть из архива"
                              onClick={() =>
                                actionMutation.mutate({
                                  id: c.id,
                                  action: "unarchive",
                                })
                              }
                            >
                              <RotateCcw className="size-3.5" />
                              Вернуть
                            </Button>
                            <Button
                              variant="outline"
                              size="icon-sm"
                              title="Дублировать"
                              aria-label="Дублировать кампанию"
                              onClick={() => duplicateMutation.mutate(c.id)}
                              disabled={duplicateMutation.isPending}
                            >
                              <Copy className="size-3.5" />
                            </Button>
                          </>
                        ) : (
                          <>
                            {c.status === "DRAFT" && (
                              <>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="h-7 gap-1 px-2 text-xs"
                                  nativeButton={false}
                                  render={
                                    <Link to={`/campaigns/${c.id}/edit`} />
                                  }
                                  title="Редактировать кампанию"
                                >
                                  <Pencil className="size-3.5" />
                                  Редактировать
                                </Button>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="h-7 gap-1 px-2 text-xs"
                                  title="Запустить кампанию"
                                  onClick={() => startCampaign(c)}
                                >
                                  <Play className="size-3.5" />
                                  Запустить
                                </Button>
                              </>
                            )}
                            {c.status === "SCHEDULED" && (
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-7 gap-1 px-2 text-xs"
                                onClick={() =>
                                  actionMutation.mutate({
                                    id: c.id,
                                    action: "draft",
                                  })
                                }
                              >
                                Отменить расписание
                              </Button>
                            )}
                            {c.status === "RUNNING" && (
                              <>
                                <Button
                                  variant="outline"
                                  size="icon-sm"
                                  aria-label="Приостановить кампанию"
                                  title="Приостановить"
                                  onClick={() =>
                                    actionMutation.mutate({
                                      id: c.id,
                                      action: "pause",
                                    })
                                  }
                                >
                                  <Pause className="size-3.5" />
                                </Button>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="h-7 gap-1 px-2 text-xs"
                                  title="Завершить кампанию"
                                  onClick={() => finishCampaign(c)}
                                >
                                  <Square className="size-3.5" />
                                  Завершить
                                </Button>
                              </>
                            )}
                            {c.status === "PAUSED" && (
                              <>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="h-7 gap-1 px-2 text-xs"
                                  onClick={() =>
                                    actionMutation.mutate({
                                      id: c.id,
                                      action: "resume",
                                    })
                                  }
                                >
                                  <Play className="size-3.5" />
                                  Продолжить
                                </Button>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="h-7 gap-1 px-2 text-xs"
                                  title="Завершить кампанию"
                                  onClick={() => finishCampaign(c)}
                                >
                                  <Square className="size-3.5" />
                                  Завершить
                                </Button>
                              </>
                            )}
                            {c.status === "FINISHED" && (
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-7 gap-1 px-2 text-xs"
                                title="Отправить кампанию в архив"
                                onClick={() =>
                                  actionMutation.mutate({
                                    id: c.id,
                                    action: "archive",
                                  })
                                }
                              >
                                <Archive className="size-3.5" />В архив
                              </Button>
                            )}
                            <Button
                              variant="outline"
                              size="icon-sm"
                              title="Дублировать"
                              aria-label="Дублировать кампанию"
                              onClick={() => duplicateMutation.mutate(c.id)}
                              disabled={duplicateMutation.isPending}
                            >
                              <Copy className="size-3.5" />
                            </Button>
                          </>
                        )}
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}
