import { useMemo, useState } from "react";
import { useParams, Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/hooks/use-auth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  EmployeeDialog,
  type CustomFieldDef,
  type EmployeeFormValues,
} from "./employees/EmployeeDialog";
import {
  CheckCircle2,
  XCircle,
  ArrowLeft,
  Eye,
  EyeOff,
  Pencil,
  UserX,
  UserCheck,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { toast } from "sonner";
import { REVIEW_STATUS_HINT, REVIEW_STATUS_LABEL } from "@/lib/analytics-types";

const CAMPAIGN_STATUS_LABEL: Record<string, string> = {
  DRAFT: "Черновик",
  SCHEDULED: "Запланирована",
  RUNNING: "Запущена",
  PAUSED: "На паузе",
  FINISHED: "Завершена",
  FAILED: "Ошибка",
};

type ActionType =
  | "EMAIL_SENT"
  | "EMAIL_OPENED"
  | "LINK_CLICKED"
  | "FORM_SUBMITTED"
  | "WARNING_VIEWED"
  | "COURSE_VIEWED"
  | "NOTIFICATION_SENT"
  | "REPORTED_PHISHING";

interface Action {
  type: ActionType;
  occurred: boolean;
  at: string | null;
  ipAddress: string | null;
  ipMasked?: string | null;
  userAgent: string | null;
  isSuspiciousAutomated: boolean | null;
  geo?: {
    internal: boolean;
    country: string | null;
    region: string | null;
    city: string | null;
  } | null;
}

interface CapturedVariant {
  fieldName: string;
  valueHash: string;
  firstSeenAt: string;
  credentialId: string;
}

interface CampaignHistory {
  targetId: string;
  campaignId: string;
  campaignName: string;
  campaignStatus: string;
  reviewStatus: string;
  notifiedAt: string | null;
  actions: Action[];
  capturedVariants: CapturedVariant[];
}

interface EmployeeDetail {
  employeeId: string;
  email: string;
  firstName: string;
  lastName: string;
  fullName: string;
  department: string | null;
  position: string | null;
  isActive: boolean;
  source: string;
  sourceId: string | null;
  customFields: Record<string, unknown> | null;
  tags?: string[];
  importedAt: string;
  updatedAt: string;
  groups: string[];
  groupIds: string[];
  campaigns: CampaignHistory[];
}

interface EmployeeHistoryEntry {
  id: string;
  changedBy: string | null;
  changeType: string;
  diff: unknown;
  createdAt: string;
}

const SOURCE_LABEL: Record<string, string> = {
  manual: "Вручную",
  csv: "Импорт из CSV",
  ldap: "LDAP",
  odata: "OData",
};

const CHANGE_TYPE_LABEL: Record<string, string> = {
  created: "Создан",
  updated: "Обновлён",
  deactivated: "Деактивирован",
  reactivated: "Активирован",
  imported: "Импортирован",
};

function formatDiff(diff: unknown): string | null {
  if (!diff || typeof diff !== "object" || Array.isArray(diff)) return null;
  const entries = Object.entries(diff as Record<string, unknown>).filter(
    ([, value]) => value !== undefined,
  );
  if (entries.length === 0) return null;
  return entries
    .map(([key, value]) => {
      if (value === null) return `${key}: —`;
      if (typeof value === "object") return `${key}: ${JSON.stringify(value)}`;
      return `${key}: ${String(value)}`;
    })
    .join("; ");
}

function formatFieldValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "Да" : "Нет";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

const ACTION_LABEL: Record<ActionType, string> = {
  EMAIL_SENT: "Письмо отправлено",
  EMAIL_OPENED: "Письмо открыто",
  LINK_CLICKED: "Переход по ссылке",
  FORM_SUBMITTED: "Форма отправлена",
  WARNING_VIEWED: "Страница предупреждения",
  COURSE_VIEWED: "Обучение открыто",
  NOTIFICATION_SENT: "Письмо после кампании",
  REPORTED_PHISHING: "Сообщил о фишинге",
};

interface EmployeeTimelineEvent {
  id: string;
  type: string;
  createdAt: string;
  ip: string | null;
  geo: {
    internal: boolean;
    country: string | null;
    region: string | null;
    city: string | null;
  };
  campaignId: string;
  campaignName: string;
  targetId: string;
  credentials: { id: string; fieldName: string }[];
}

interface EmployeeTimelineResponse {
  events: EmployeeTimelineEvent[];
  total: number;
  page?: number;
  pageSize?: number;
  campaigns: {
    targetId: string;
    campaignId: string;
    campaignName: string;
    campaignStatus: string;
    reviewStatus: string;
    notifiedAt: string | null;
  }[];
}

export default function EmployeeDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("employees:manage");
  const queryClient = useQueryClient();
  const [editOpen, setEditOpen] = useState(false);
  const [timelineState, setTimelineState] = useState<{
    id?: string;
    open: boolean;
    page: number;
  }>({
    open: false,
    page: 1,
  });
  const timelineOpen = !!id && timelineState.id === id && timelineState.open;
  const timelinePage = timelineState.id === id ? timelineState.page : 1;

  function toggleTimeline() {
    setTimelineState({ id, open: !timelineOpen, page: 1 });
  }

  function changeTimelinePage(next: number) {
    setTimelineState({ id, open: true, page: Math.max(1, next) });
  }

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["employees", id, "detail"],
    queryFn: () =>
      api
        .get<EmployeeDetail>(`/reports/employees/${id}/detail`)
        .then((r) => r.data),
    enabled: !!id,
  });
  const {
    data: timeline,
    isLoading: timelineLoading,
    error: timelineError,
  } = useQuery({
    queryKey: ["employees", id, "timeline", timelinePage],
    queryFn: () =>
      api
        .get<EmployeeTimelineResponse>(`/employees/${id}/timeline`, {
          params: { page: timelinePage, pageSize: 25 },
        })
        .then((r) => r.data),
    enabled: !!id && !isError && timelineOpen,
  });
  const { data: fieldDefs = [] } = useQuery({
    queryKey: ["custom-fields"],
    queryFn: () =>
      api.get<CustomFieldDef[]>("/custom-fields").then((r) => r.data),
  });
  const { data: history = [] } = useQuery({
    queryKey: ["employees", id, "history"],
    queryFn: () =>
      api
        .get<EmployeeHistoryEntry[]>(`/employees/${id}/history`)
        .then((r) => r.data),
    enabled: !!id && !isError,
  });

  const canReadUsers = hasPermission("users:read");
  const { data: users = [] } = useQuery({
    queryKey: ["users"],
    queryFn: () =>
      api
        .get<
          { id: string; email: string; firstName: string; lastName: string }[]
        >("/users")
        .then((r) => r.data),
    enabled: canReadUsers && history.some((h) => !!h.changedBy),
  });
  const userNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of users) {
      const name = `${u.firstName} ${u.lastName}`.trim();
      map.set(u.id, name ? `${name} (${u.email})` : u.email);
    }
    return map;
  }, [users]);

  const deactivateMutation = useMutation({
    mutationFn: () => api.post(`/employees/${id}/deactivate`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["employees"] });
      toast.success("Сотрудник деактивирован");
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось деактивировать сотрудника")),
  });

  const activateMutation = useMutation({
    mutationFn: () => api.patch(`/employees/${id}`, { isActive: true }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["employees"] });
      toast.success("Сотрудник активирован");
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось активировать сотрудника")),
  });

  const timelineCurrentPage = timeline?.page ?? timelinePage;
  const timelinePageSize = timeline?.pageSize ?? 25;
  const timelineFrom = timeline
    ? (timelineCurrentPage - 1) * timelinePageSize + 1
    : 0;
  const timelineTo = timeline
    ? Math.min(timelineCurrentPage * timelinePageSize, timeline.total)
    : 0;

  const editEmployee = useMemo<EmployeeFormValues | null>(() => {
    if (!data) return null;
    return {
      id: data.employeeId,
      email: data.email,
      firstName: data.firstName,
      lastName: data.lastName,
      department: data.department,
      position: data.position,
      groupIds: data.groupIds ?? [],
      customFields:
        data.customFields &&
        typeof data.customFields === "object" &&
        !Array.isArray(data.customFields)
          ? data.customFields
          : {},
    };
  }, [data]);

  const customFields =
    data?.customFields &&
    typeof data.customFields === "object" &&
    !Array.isArray(data.customFields)
      ? data.customFields
      : {};
  const customEntries = Object.entries(customFields)
    .filter(
      ([, value]) => value !== undefined && value !== null && value !== "",
    )
    .map(([key, value]) => ({
      key,
      label: fieldDefs.find((def) => def.key === key)?.label ?? key,
      value,
    }));

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          {/* -mx-2 компенсирует px-2, чтобы текст остался на исходном месте,
              а тап-зона выросла до стандартных 44px (было 20px по высоте). */}
          <Link
            to="/employees"
            className="-mx-2 mb-1 inline-flex min-h-11 items-center gap-1 px-2 text-sm text-muted-foreground hover:underline"
          >
            <ArrowLeft className="size-3.5" />
            Назад к сотрудникам
          </Link>
          {isLoading ? (
            <Skeleton className="h-8 w-64" />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-2xl leading-tight font-semibold tracking-tight">
                  {data?.fullName ?? "Карточка сотрудника"}
                </h1>
                {data && (
                  <Badge variant={data.isActive ? "default" : "outline"}>
                    {data.isActive ? "Активен" : "Неактивен"}
                  </Badge>
                )}
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                {data?.email}
                {data?.department ? ` · ${data.department}` : ""}
                {data?.position ? ` · ${data.position}` : ""}
              </p>
              {data && data.groups.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {data.groups.map((g) => (
                    <Badge key={g} variant="secondary">
                      {g}
                    </Badge>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
        {canManage && data && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              className="min-h-11"
              onClick={() => setEditOpen(true)}
            >
              <Pencil className="size-4" />
              Редактировать
            </Button>
            {data.isActive ? (
              <Button
                variant="destructive"
                className="min-h-11"
                disabled={deactivateMutation.isPending}
                onClick={() => {
                  if (confirm(`Деактивировать сотрудника ${data.fullName}?`)) {
                    deactivateMutation.mutate();
                  }
                }}
              >
                <UserX className="size-4" />
                Деактивировать
              </Button>
            ) : (
              <Button
                className="min-h-11"
                disabled={activateMutation.isPending}
                onClick={() => activateMutation.mutate()}
              >
                <UserCheck className="size-4" />
                Активировать
              </Button>
            )}
          </div>
        )}
      </div>

      {error && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              {(error as { response?: { status?: number } })?.response?.status === 404
                ? "Сотрудник не найден"
                : "Не удалось загрузить сотрудника"}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col items-start gap-3">
            <p className="text-sm text-muted-foreground">
              {errorMessage(error, "Проверьте соединение и повторите попытку")}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" className="min-h-11" onClick={() => refetch()}>
                Повторить
              </Button>
              <Button
                variant="outline"
                className="min-h-11"
                nativeButton={false}
                render={<Link to="/employees" />}
              >
                К списку сотрудников
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {data && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Профиль</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-3">
            <div>
              <div className="text-xs text-muted-foreground">Источник</div>
              <div className="mt-1 text-sm">
                {SOURCE_LABEL[data.source] ?? data.source}
                {data.sourceId ? ` · ${data.sourceId}` : ""}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Добавлен</div>
              <div className="mt-1 text-sm tabular-nums">
                {data.importedAt
                  ? new Date(data.importedAt).toLocaleString("ru-RU")
                  : "—"}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Обновлён</div>
              <div className="mt-1 text-sm tabular-nums">
                {data.updatedAt
                  ? new Date(data.updatedAt).toLocaleString("ru-RU")
                  : "—"}
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {data && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Доп. поля</CardTitle>
          </CardHeader>
          <CardContent>
            {customEntries.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Доп. поля не заполнены.
              </p>
            ) : (
              <dl className="grid gap-3 sm:grid-cols-2">
                {customEntries.map((entry) => (
                  <div key={entry.key}>
                    <dt className="text-xs text-muted-foreground">
                      {entry.label}
                    </dt>
                    <dd className="mt-1 text-sm">
                      {formatFieldValue(entry.value)}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </CardContent>
        </Card>
      )}

      {id && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">История изменений</CardTitle>
          </CardHeader>
          <CardContent>
            {history.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Изменений пока нет.
              </p>
            ) : (
              <ul className="flex flex-col divide-y">
                {history.map((entry) => {
                  const diff = formatDiff(entry.diff);
                  return (
                    <li
                      key={entry.id}
                      className="flex flex-col gap-1 py-2.5 first:pt-0 last:pb-0"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline">
                          {CHANGE_TYPE_LABEL[entry.changeType] ??
                            entry.changeType}
                        </Badge>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {new Date(entry.createdAt).toLocaleString("ru-RU")}
                        </span>
                        {(() => {
                          const actor = entry.changedBy
                            ? userNameById.get(entry.changedBy)
                            : undefined;
                          return actor ? (
                            <span className="text-xs text-muted-foreground">
                              кто: {actor}
                            </span>
                          ) : null;
                        })()}
                      </div>
                      {diff && (
                        <code className="block break-words whitespace-pre-wrap rounded bg-muted px-2 py-1 text-xs text-muted-foreground">
                          {diff}
                        </code>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      )}

      {id && (
        <Card>
          <CardHeader>
            <button
              type="button"
              className="flex w-full min-h-11 items-center justify-between gap-2 text-left"
              aria-expanded={timelineOpen}
              onClick={toggleTimeline}
            >
              <CardTitle className="text-base">
                Лента активности по всем кампаниям
              </CardTitle>
              {timelineOpen ? (
                <ChevronUp className="size-4 shrink-0 text-muted-foreground" />
              ) : (
                <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
              )}
            </button>
          </CardHeader>
          {timelineOpen && (
            <CardContent>
              {timelineLoading && (
                <p className="text-sm text-muted-foreground">Загрузка…</p>
              )}
              {timelineError && (
                <p className="text-sm text-destructive">
                  {errorMessage(
                    timelineError,
                    "Не удалось загрузить ленту активности",
                  )}
                </p>
              )}
              {!timelineLoading && !timelineError && timeline && (
                <>
                  {timeline.total === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      Активности пока нет.
                    </p>
                  ) : (
                    <ul className="flex flex-col divide-y">
                      {timeline.events.map((ev) => (
                        <li
                          key={ev.id}
                          className="flex flex-col gap-1 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="text-sm font-medium">
                              {ACTION_LABEL[ev.type as ActionType] ?? ev.type}
                            </span>
                            <Link
                              to={`/campaigns/${ev.campaignId}`}
                              className="max-w-[260px] truncate text-xs text-muted-foreground hover:underline"
                            >
                              {ev.campaignName}
                            </Link>
                            {ev.credentials.length > 0 && (
                              <Badge variant="outline">
                                полей:{" "}
                                {ev.credentials
                                  .map((c) => c.fieldName)
                                  .join(", ")}
                              </Badge>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                            <span className="tabular-nums">
                              {new Date(ev.createdAt).toLocaleString("ru-RU")}
                            </span>
                            <span>
                              {ev.geo.internal
                                ? "Внутренняя сеть"
                                : [ev.geo.city, ev.geo.country]
                                    .filter(Boolean)
                                    .join(", ") || "Гео нет"}
                            </span>
                            {ev.ip && (
                              <span className="tabular-nums">{ev.ip}</span>
                            )}
                            <Link
                              to={`/campaigns/${ev.campaignId}/participants/${ev.targetId}`}
                              className="text-primary hover:underline"
                            >
                              Активность
                            </Link>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                  {timeline.total > 0 && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="tabular-nums">
                        Показаны {timelineFrom}–{timelineTo} из {timeline.total}
                      </span>
                      <div className="flex items-center gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={timelineCurrentPage <= 1}
                          onClick={() =>
                            changeTimelinePage(timelineCurrentPage - 1)
                          }
                        >
                          Назад
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={timelineTo >= timeline.total}
                          onClick={() =>
                            changeTimelinePage(timelineCurrentPage + 1)
                          }
                        >
                          Вперёд
                        </Button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </CardContent>
          )}
        </Card>
      )}

      {isLoading && <Skeleton className="h-64 w-full" />}
      {!isLoading && data?.campaigns.length === 0 && (
        <p className="text-muted-foreground">
          Этот сотрудник ещё не участвовал в кампаниях.
        </p>
      )}
      {data?.campaigns.map((campaign) => (
        <CampaignHistoryCard key={campaign.targetId} campaign={campaign} />
      ))}
      {canManage && editOpen && (
        <EmployeeDialog
          open={editOpen}
          onOpenChange={setEditOpen}
          employee={editEmployee}
        />
      )}
    </div>
  );
}

function CampaignHistoryCard({ campaign }: { campaign: CampaignHistory }) {
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            <Link
              to={`/campaigns/${campaign.campaignId}`}
              className="hover:underline"
            >
              {campaign.campaignName}
            </Link>
            <Badge variant="outline">
              {CAMPAIGN_STATUS_LABEL[campaign.campaignStatus] ??
                campaign.campaignStatus}
            </Badge>
            <Badge
              variant={
                campaign.reviewStatus === "ACTIVE"
                  ? "destructive"
                  : campaign.reviewStatus === "INACTIVE"
                    ? "outline"
                    : "secondary"
              }
              title={REVIEW_STATUS_HINT[campaign.reviewStatus] ?? ""}
            >
              {REVIEW_STATUS_LABEL[campaign.reviewStatus] ??
                campaign.reviewStatus}
            </Badge>
          </CardTitle>
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={
              <Link
                to={`/campaigns/${campaign.campaignId}/participants/${campaign.targetId}`}
              />
            }
          >
            Лента активности
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div
          className="grid grid-cols-2 gap-x-2 gap-y-1.5 sm:grid-cols-3"
          title="Кратко: время наведения — в подсказке каждой строки; полная лента с IP и браузером — по кнопке «Лента активности»"
        >
          {campaign.actions.map((action) => (
            <ActionChip key={action.type} action={action} />
          ))}
        </div>

        {campaign.capturedVariants.length > 0 && (
          <div className="mt-2 rounded-lg border border-warning/40 bg-warning/5 p-3">
            <div className="mb-2 text-sm font-medium">
              Введено уникальных вариантов: {campaign.capturedVariants.length}
            </div>
            <div className="flex flex-col gap-2">
              {campaign.capturedVariants.map((variant) => (
                <CredentialRevealRow
                  key={variant.valueHash}
                  campaignId={campaign.campaignId}
                  variant={variant}
                />
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ActionChip({ action }: { action: Action }) {
  const occurred = action.occurred && !!action.at;
  const label = ACTION_LABEL[action.type];
  const geoText = action.geo
    ? action.geo.internal
      ? "Внутренняя сеть"
      : [action.geo.city, action.geo.country].filter(Boolean).join(", ") ||
        "Гео нет"
    : "";
  const fullAt = occurred ? new Date(action.at!).toLocaleString("ru-RU") : "";
  const title = occurred
    ? [
        `${label}: ${fullAt}`,
        geoText,
        action.ipMasked
          ? `IP: ${action.ipMasked}`
          : action.ipAddress
            ? `IP: ${action.ipAddress}`
            : "",
        action.userAgent ? `Браузер: ${action.userAgent}` : "",
        action.isSuspiciousAutomated ? "похоже на сканер" : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : `${label}: не происходило`;
  const shortAt = occurred
    ? new Date(action.at!).toLocaleString("ru-RU", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;
  return (
    <div
      className={`flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-xs ${
        occurred ? "bg-muted/50" : "text-muted-foreground/70"
      }`}
      title={title}
    >
      {occurred ? (
        <CheckCircle2 className="size-3.5 shrink-0 text-success" />
      ) : (
        <XCircle className="size-3.5 shrink-0 text-muted-foreground/40" />
      )}
      <span
        className={`min-w-0 truncate ${occurred ? "font-medium text-foreground" : ""}`}
      >
        {label}
      </span>
      {shortAt && (
        <span className="ml-auto shrink-0 text-[11px] text-muted-foreground tabular-nums">
          {shortAt}
        </span>
      )}
      {occurred && action.isSuspiciousAutomated && (
        <Badge variant="outline" className="shrink-0 text-[10px]">
          бот?
        </Badge>
      )}
    </div>
  );
}

function CredentialRevealRow({
  campaignId,
  variant,
}: {
  campaignId: string;
  variant: CapturedVariant;
}) {
  const [revealed, setRevealed] = useState<string | null>(null);
  const { hasPermission } = useAuth();
  const canReveal = hasPermission("secrets:reveal");

  const revealMutation = useMutation({
    mutationFn: () =>
      api
        .get<{ fieldName: string; value: string }>(
          `/campaigns/${campaignId}/events/credentials/${variant.credentialId}`,
        )
        .then((r) => r.data),
    onSuccess: (result) => setRevealed(result.value),
    onError: (err: any) =>
      toast.error(
        err.response?.data?.message ?? "Не удалось расшифровать значение",
      ),
  });

  return (
    <div className="flex items-center justify-between gap-2 rounded-md bg-background px-3 py-2 text-sm">
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground">{variant.fieldName}:</span>
        {revealed !== null ? (
          <code className="rounded bg-muted px-1.5 py-0.5">{revealed}</code>
        ) : (
          <span className="text-muted-foreground">••••••••</span>
        )}
      </div>
      <div className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground">
          {new Date(variant.firstSeenAt).toLocaleString("ru-RU")}
        </span>
        {canReveal ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              revealed !== null ? setRevealed(null) : revealMutation.mutate()
            }
            disabled={revealMutation.isPending}
          >
            {revealed !== null ? (
              <EyeOff className="size-3.5" />
            ) : (
              <Eye className="size-3.5" />
            )}
            {revealed !== null ? "Скрыть" : "Показать"}
          </Button>
        ) : (
          <span
            className="text-xs text-muted-foreground"
            title="Раскрытие требует права secrets:reveal (только ADMIN)"
          >
            Скрыто (нужно право secrets:reveal)
          </span>
        )}
      </div>
    </div>
  );
}
