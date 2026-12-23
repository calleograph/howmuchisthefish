import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  ArrowLeft,
  Copy,
  Download,
  FileWarning,
  GraduationCap,
  Mail,
  MailOpen,
  MousePointerClick,
  Send,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { toast } from "sonner";
import { api, downloadFile, errorMessage } from "@/lib/api";
import { useAuth } from "@/hooks/use-auth";
import { PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { REVIEW_STATUS_HINT, REVIEW_STATUS_LABEL } from "@/lib/analytics-types";

interface TimelineEvent {
  id: string;
  type: string;
  createdAt: string;
  ip: string | null;
  ipMasked: string | null;
  userAgent: string | null;
  isSuspiciousAutomated: boolean;
  geo: {
    internal: boolean;
    country: string | null;
    region: string | null;
    city: string | null;
    timezone: string | null;
    lat?: number;
    lon?: number;
  };
  credentials: { id: string; fieldName: string; createdAt: string }[];
}

interface TimelineResponse {
  participant: {
    targetId: string;
    campaignId: string;
    campaignName: string;
    employeeId: string | null;
    fullName: string;
    email: string | null;
    department: string;
    position: string | null;
    groups: string[];
    reviewStatus: string;
    reviewedAt: string | null;
    notifiedAt: string | null;
    summary: {
      openedAt: string | null;
      clickedAt: string | null;
      submittedAt: string | null;
      warningViewedAt: string | null;
      courseViewedAt: string | null;
      notificationSentAt: string | null;
    };
  };
  events: TimelineEvent[];
  total: number;
  page: number;
  pageSize: number;
  canReveal: boolean;
}

const EVENT_META: Record<
  string,
  { label: string; icon: React.ElementType; tone: string }
> = {
  EMAIL_SENT: {
    label: "Письмо отправлено",
    icon: Mail,
    tone: "text-muted-foreground bg-muted",
  },
  EMAIL_OPENED: {
    label: "Письмо открыто",
    icon: MailOpen,
    tone: "text-chart-1 bg-chart-1/10",
  },
  LINK_CLICKED: {
    label: "Перешёл по ссылке",
    icon: MousePointerClick,
    tone: "text-warning bg-warning/10",
  },
  FORM_SUBMITTED: {
    label: "Ввёл данные в форму",
    icon: FileWarning,
    tone: "text-destructive bg-destructive/10",
  },
  WARNING_VIEWED: {
    label: "Увидел страницу предупреждения",
    icon: ShieldAlert,
    tone: "text-warning bg-warning/10",
  },
  COURSE_VIEWED: {
    label: "Открыл обучение",
    icon: GraduationCap,
    tone: "text-success bg-success/10",
  },
  NOTIFICATION_SENT: {
    label: "Отправлено письмо после кампании",
    icon: Send,
    tone: "text-chart-1 bg-chart-1/10",
  },
  REPORTED_PHISHING: {
    label: "Сообщил о фишинге",
    icon: ShieldCheck,
    tone: "text-success bg-success/10",
  },
};

function fmt(value: string | null | undefined) {
  return value ? new Date(value).toLocaleString("ru-RU") : "—";
}

function geoText(geo: TimelineEvent["geo"]) {
  if (geo.internal) return "Внутренняя сеть";
  const parts = [geo.city, geo.region, geo.country].filter(
    (part, index, arr): part is string => !!part && arr.indexOf(part) === index,
  );
  return parts.length ? parts.join(", ") : "Гео не определено";
}

export default function ParticipantTimelinePage() {
  const { campaignId, targetId } = useParams<{
    campaignId: string;
    targetId: string;
  }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const page = Math.max(1, Number(searchParams.get("page")) || 1);
  const { hasPermission } = useAuth();
  const canManage = hasPermission("campaigns:manage");
  const canExport = hasPermission("reports:export");
  const queryClient = useQueryClient();
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [revealingId, setRevealingId] = useState<string | null>(null);

  const { data, isLoading, isError } = useQuery({
    queryKey: ["timeline", campaignId, targetId, page],
    queryFn: () =>
      api
        .get<TimelineResponse>(
          `/campaigns/${campaignId}/participants/${targetId}/timeline`,
          { params: { page, pageSize: 50 } },
        )
        .then((r) => r.data),
    enabled: !!campaignId && !!targetId,
  });

  const reviewMutation = useMutation({
    mutationFn: (reviewStatus: string) =>
      api
        .patch(`/campaigns/${campaignId}/participants/${targetId}/review`, {
          reviewStatus,
        })
        .then((r) => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ["timeline", campaignId, targetId],
      });
      queryClient.invalidateQueries({ queryKey: ["analytics"] });
      toast.success("Статус проверки сохранён");
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось сохранить статус")),
  });

  async function reveal(credentialId: string) {
    setRevealingId(credentialId);
    try {
      const res = await api.get<{ fieldName: string; value: string }>(
        `/campaigns/${campaignId}/events/credentials/${credentialId}`,
      );
      setRevealed((prev) => ({ ...prev, [credentialId]: res.data.value }));
    } catch (err) {
      toast.error(errorMessage(err, "Не удалось показать значение"));
    } finally {
      setRevealingId(null);
    }
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.success("Скопировано");
    } catch {
      toast.error("Не удалось скопировать");
    }
  }

  function exportTimeline(format: "json" | "csv") {
    if (!campaignId || !targetId) return;
    void downloadFile(
      `/campaigns/${campaignId}/participants/${targetId}/timeline/export?format=${format}`,
      `timeline-${targetId}.${format}`,
    ).catch(() => toast.error("Не удалось выгрузить ленту"));
  }

  if (isLoading) {
    return (
      <div className="flex flex-col gap-6">
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }
  if (isError || !data) {
    return (
      <div className="flex flex-col gap-4">
        <Link
          to={`/campaigns/${campaignId}`}
          className="text-sm text-muted-foreground hover:underline"
        >
          ← К кампании
        </Link>
        <p className="text-sm text-muted-foreground">
          Не удалось загрузить активность участника.
        </p>
      </div>
    );
  }

  const { participant: p, events, total, pageSize, canReveal } = data;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const summaryCards = [
    { label: "Открыл письмо", value: fmt(p.summary.openedAt) },
    { label: "Перешёл по ссылке", value: fmt(p.summary.clickedAt) },
    { label: "Ввёл данные", value: fmt(p.summary.submittedAt) },
    { label: "Страница предупреждения", value: fmt(p.summary.warningViewedAt) },
    { label: "Открыл обучение", value: fmt(p.summary.courseViewedAt) },
    {
      label: "Письмо после кампании",
      value: fmt(p.summary.notificationSentAt),
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          to={`/campaigns/${campaignId}`}
          className="-mx-2 mb-1 inline-flex min-h-11 items-center gap-1 px-2 text-sm text-muted-foreground hover:underline"
        >
          <ArrowLeft className="size-3.5" />К кампании
        </Link>
        <PageHeader
          title={p.fullName}
          description={`${[p.email, p.department, p.position].filter(Boolean).join(" · ")} · Кампания «${p.campaignName}»`}
          actions={
            canExport ? (
              <>
                <Button
                  variant="outline"
                  onClick={() => exportTimeline("json")}
                >
                  <Download className="size-4" /> JSON
                </Button>
                <Button variant="outline" onClick={() => exportTimeline("csv")}>
                  <Download className="size-4" /> CSV
                </Button>
              </>
            ) : undefined
          }
        />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Ключевые моменты</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
            {summaryCards.map((item) => (
              <div key={item.label} className="flex flex-col gap-0.5">
                <span className="text-xs text-muted-foreground">
                  {item.label}
                </span>
                <span className="text-sm font-medium tabular-nums">
                  {item.value}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
        <Card title={REVIEW_STATUS_HINT[p.reviewStatus] ?? ""}>
          <CardHeader className="pb-2">
            <CardTitle
              className="text-base"
              title="Ручная отметка администратора — автоматическая проверка пароля не выполняется"
            >
              Ручная проверка пароля
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <div title={REVIEW_STATUS_HINT[p.reviewStatus] ?? ""}>
              <Select
                value={p.reviewStatus}
                disabled={!canManage || reviewMutation.isPending}
                onValueChange={(v) => v && reviewMutation.mutate(v)}
              >
                <SelectTrigger
                  aria-label="Статус ручной проверки пароля"
                  title={REVIEW_STATUS_HINT[p.reviewStatus] ?? ""}
                >
                  <SelectValue>
                    {(v: string) => REVIEW_STATUS_LABEL[v] ?? v}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="UNREVIEWED">
                    {REVIEW_STATUS_LABEL.UNREVIEWED}
                  </SelectItem>
                  <SelectItem value="ACTIVE">
                    {REVIEW_STATUS_LABEL.ACTIVE}
                  </SelectItem>
                  <SelectItem value="INACTIVE">
                    {REVIEW_STATUS_LABEL.INACTIVE}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <p className="text-xs text-muted-foreground">
              Автоматическая проверка активности паролей не выполняется.
              Проверьте вручную и отметьте статус
              {p.reviewedAt ? ` · обновлён ${fmt(p.reviewedAt)}` : ""}.
            </p>
            <p className="text-xs text-muted-foreground">
              Действующий — введённый пароль совпадает с рабочим; недействующий
              — неверный или сменён.
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Лента активности</CardTitle>
          <CardDescription>
            Все действия участника по порядку: время, геолокация, IP и введённые
            поля
          </CardDescription>
        </CardHeader>
        <CardContent>
          {events.length === 0 ? (
            <p className="text-sm text-muted-foreground">Событий пока нет.</p>
          ) : (
            <ol className="relative flex flex-col gap-5 border-l border-border pl-6">
              {events.map((ev) => {
                const meta = EVENT_META[ev.type] ?? {
                  label: ev.type,
                  icon: Activity,
                  tone: "text-muted-foreground bg-muted",
                };
                const Icon = meta.icon;
                return (
                  <li key={ev.id} className="relative flex flex-col gap-2">
                    <span
                      className={`absolute -left-[38px] flex size-6 items-center justify-center rounded-full ring-4 ring-card ${meta.tone}`}
                    >
                      <Icon className="size-3.5" />
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium">{meta.label}</span>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {fmt(ev.createdAt)}
                      </span>
                      {ev.isSuspiciousAutomated && (
                        <Badge variant="outline">похоже на сканер</Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span>{geoText(ev.geo)}</span>
                      <span className="tabular-nums">IP: {ev.ip ?? "—"}</span>
                      {ev.userAgent && (
                        <span
                          className="max-w-full truncate"
                          title={ev.userAgent}
                        >
                          {ev.userAgent}
                        </span>
                      )}
                    </div>
                    {ev.credentials.length > 0 && (
                      <div className="mt-1 flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/5 p-3">
                        {ev.credentials.map((cred) => (
                          <div
                            key={cred.id}
                            className="flex flex-wrap items-center gap-2 text-sm"
                          >
                            <span className="font-mono text-xs text-muted-foreground">
                              {cred.fieldName}
                            </span>
                            {revealed[cred.id] !== undefined ? (
                              <>
                                <code className="max-w-full break-all rounded bg-background px-2 py-0.5 text-xs">
                                  {revealed[cred.id]}
                                </code>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => void copy(revealed[cred.id])}
                                  aria-label="Скопировать значение"
                                >
                                  <Copy className="size-4" /> Копировать
                                </Button>
                              </>
                            ) : canReveal ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={revealingId === cred.id}
                                onClick={() => void reveal(cred.id)}
                              >
                                {revealingId === cred.id
                                  ? "Загрузка…"
                                  : "Показать"}
                              </Button>
                            ) : (
                              <span className="text-xs text-muted-foreground">
                                •••••••• — доступно только роли с правом
                                secrets:reveal
                              </span>
                            )}
                          </div>
                        ))}
                        <p className="text-xs text-muted-foreground">
                          Проверьте вручную — автоматическая проверка активности
                          пароля не выполняется.
                        </p>
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
          {totalPages > 1 && (
            <div className="mt-4 flex items-center justify-between text-sm">
              <span className="text-muted-foreground">
                Всего событий: {total}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => setSearchParams({ page: String(page - 1) })}
                >
                  Назад
                </Button>
                <span className="tabular-nums">
                  {page} / {totalPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page >= totalPages}
                  onClick={() => setSearchParams({ page: String(page + 1) })}
                >
                  Вперёд
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
