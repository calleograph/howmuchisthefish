import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { api, downloadFile, errorMessage } from "@/lib/api";
import { useAuth } from "@/hooks/use-auth";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/components/PageHeader";
import { CampaignAnalyticsSection } from "@/components/analytics/CampaignAnalyticsSection";
import type { CampaignAnalytics } from "@/lib/analytics-types";
import { REVIEW_STATUS_LABEL } from "@/lib/analytics-types";
import {
  Download,
  Play,
  Pause,
  Square,
  Archive,
  Trash2,
  Settings2,
  RotateCcw,
  Plus,
  Send,
  Activity,
  Pencil,
  Copy,
  CalendarClock,
  Mail,
  Search,
  MoreHorizontal,
} from "lucide-react";
import { toast } from "sonner";

interface Stats {
  totalTargets: number;
  sent: number;
  opened: number;
  clicked: number;
  submitted: number;
  submittedTargets: number;
  notifiedTargets: number;
  warningViewed: number;
  courseViewed: number;
  notificationsSent: number;
  reportedPhishing: number;
  failedDispatches: number;
  pendingDispatches: number;
  totalDispatches: number;
}

interface CampaignTargetItem {
  id: string;
  reviewStatus?: string | null;
  notifiedAt?: string | null;
  createdAt?: string;
  employee?: {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    department?: string | null;
    position?: string | null;
  } | null;
  activity?: {
    opened: boolean;
    clicked: boolean;
    submitted: boolean;
    reported: boolean;
  };
}

interface CampaignTargetsResponse {
  items: CampaignTargetItem[];
  total: number;
  page: number;
  pageSize: number;
  caughtTotal: number;
}

const TARGETS_PAGE_SIZE = 25;

const DISPATCH_STATE_LABEL: Record<string, string> = {
  PENDING: "Ожидает отправки",
  QUEUED: "В очереди",
  SENDING: "Отправляется",
  SENT: "Отправлено",
  SKIPPED: "Пропущено",
  FAILED: "Ошибка",
  UNCERTAIN: "Неопределённый результат",
};

const ATTEMPT_OUTCOME_LABEL: Record<string, string> = {
  ACTIVE: "Выполняется",
  ACCEPTED: "Принято сервером",
  NOT_ACCEPTED: "Отклонено сервером",
  UNKNOWN: "Неизвестный результат",
  MANUAL_SENT: "Отмечено вручную",
  SKIPPED: "Пропущено",
};

const FOLLOW_UP_STATUS_LABEL: Record<string, string> = {
  PENDING: "Ожидает",
  DONE: "Выполнено",
  CANCELLED: "Отменено",
  FAILED: "Ошибка",
};

const STATUS_LABEL: Record<string, string> = {
  DRAFT: "Черновик",
  SCHEDULED: "Запланирована",
  RUNNING: "Запущена",
  PAUSED: "На паузе",
  FINISHED: "Завершена",
  FAILED: "Ошибка",
};

const EVENT_LABEL: Record<string, string> = {
  EMAIL_SENT: "Отправлено",
  EMAIL_OPENED: "Открыто",
  LINK_CLICKED: "Переход по ссылке",
  FORM_SUBMITTED: "Отправка формы",
  REPORTED_PHISHING: "Сообщил о фишинге",
  COURSE_VIEWED: "Просмотр обучения",
  WARNING_VIEWED: "Страница предупреждения",
  NOTIFICATION_SENT: "Письмо после кампании",
};

const AUDIENCE_LABEL: Record<string, string> = {
  COMPROMISED: "Скомпрометированные (клик/форма)",
  NON_OPENERS: "Не открывшие письмо",
  ALL: "Все получившие письмо",
};

const POST_ACTION_LABEL: Record<string, string> = {
  redirect: "Редирект",
  training: "Обучение",
  warning: "Страница предупреждения",
  blocklist: "В чёрный список",
  tag: "Тег сотруднику",
};

export default function CampaignDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("campaigns:manage");
  const canRetry = hasPermission("delivery:manage");
  const queryClient = useQueryClient();

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [trainingCourseId, setTrainingCourseId] = useState("");
  const [redirectUrl, setRedirectUrl] = useState("");
  const [tag, setTag] = useState("");
  const [blocklistOnSubmit, setBlocklistOnSubmit] = useState(false);
  const [trainingCourseUrl, setTrainingCourseUrl] = useState("");
  const [warningTemplateId, setWarningTemplateId] = useState("");
  const [postCampaignNotify, setPostCampaignNotify] = useState(true);
  const [postCampaignAudience, setPostCampaignAudience] = useState("SUBMITTED");
  const [followUpAudience, setFollowUpAudience] = useState("COMPROMISED");
  const [followUpDelay, setFollowUpDelay] = useState("24");
  const [followUpAutoStart, setFollowUpAutoStart] = useState(false);
  const [dispatchFilter, setDispatchFilter] = useState("ALL");
  const [dispatchSearch, setDispatchSearch] = useState("");
  const [dispatchPage, setDispatchPage] = useState(1);
  const [selectedDispatchIds, setSelectedDispatchIds] = useState<Set<string>>(
    new Set(),
  );
  const [reconcileDispatchId, setReconcileDispatchId] = useState<string | null>(
    null,
  );
  const [reconcileEvidence, setReconcileEvidence] = useState("");
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleAt, setScheduleAt] = useState("");
  const [testOpen, setTestOpen] = useState(false);
  const [testEmail, setTestEmail] = useState("");
  const [onlyCaught, setOnlyCaught] = useState(false);
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [targetSearch, setTargetSearch] = useState("");
  const [targetDebouncedSearch, setTargetDebouncedSearch] = useState("");
  const [targetPage, setTargetPage] = useState(1);
  const [eventsExpanded, setEventsExpanded] = useState(false);

  useEffect(() => {
    const next = targetSearch.trim();
    if (next === targetDebouncedSearch) return;
    const timer = window.setTimeout(() => {
      setTargetDebouncedSearch(next);
      setTargetPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [targetSearch, targetDebouncedSearch]);

  const { data: campaign } = useQuery({
    queryKey: ["campaigns", id],
    queryFn: () =>
      api.get(`/campaigns/${id}?includeTargets=false`).then((r) => r.data),
  });
  const { data: stats } = useQuery({
    queryKey: ["campaigns", id, "stats"],
    queryFn: () => api.get<Stats>(`/campaigns/${id}/stats`).then((r) => r.data),
    refetchInterval: () => (campaign?.status === "RUNNING" ? 5000 : false),
  });
  const { data: dispatches } = useQuery({
    queryKey: [
      "campaigns",
      id,
      "dispatches",
      dispatchFilter,
      dispatchSearch,
      dispatchPage,
    ],
    queryFn: () =>
      api
        .get(`/campaigns/${id}/dispatches`, {
          params: {
            pageSize: 20,
            page: dispatchPage,
            ...(dispatchFilter !== "ALL" ? { state: dispatchFilter } : {}),
            ...(dispatchSearch.trim() ? { search: dispatchSearch.trim() } : {}),
          },
        })
        .then((r) => r.data),
  });
  const {
    data: targetsData,
    isLoading: targetsLoading,
    isError: targetsError,
    error: targetsErrorValue,
  } = useQuery({
    queryKey: [
      "campaigns",
      id,
      "targets",
      targetDebouncedSearch,
      onlyCaught,
      targetPage,
    ],
    queryFn: () =>
      api
        .get<CampaignTargetsResponse>(`/campaigns/${id}/targets`, {
          params: {
            search: targetDebouncedSearch || undefined,
            onlyCaught: onlyCaught ? "true" : undefined,
            page: targetPage,
            pageSize: TARGETS_PAGE_SIZE,
          },
        })
        .then((r) => r.data),
    enabled: !!id,
    placeholderData: keepPreviousData,
  });
  const { data: events } = useQuery({
    queryKey: ["campaigns", id, "events"],
    queryFn: () =>
      api
        .get(`/campaigns/${id}/events`, { params: { limit: 50 } })
        .then((r) => r.data),
  });
  const { data: courses } = useQuery({
    queryKey: ["training-courses"],
    queryFn: () =>
      api
        .get<{ id: string; name: string; type: string }[]>("/training-courses")
        .then((r) => r.data),
  });
  const { data: warningTemplates } = useQuery({
    queryKey: ["warning-templates"],
    queryFn: () =>
      api
        .get<
          {
            id: string;
            name: string;
            isDefault: boolean;
            isArchived: boolean;
          }[]
        >("/warning-templates")
        .then((r) => r.data),
  });
  const { data: analytics, isLoading: analyticsLoading } = useQuery({
    queryKey: ["analytics", "campaign", id],
    queryFn: () =>
      api
        .get<CampaignAnalytics>(`/analytics/campaigns/${id}`)
        .then((r) => r.data),
    enabled: !!id,
  });

  const targetItems = targetsData?.items ?? [];
  const caughtTotal = targetsData?.caughtTotal ?? 0;
  const targetsTotal = targetsData?.total ?? 0;
  const targetsPageSize = targetsData?.pageSize ?? TARGETS_PAGE_SIZE;
  const currentTargetPage = targetsData?.page ?? targetPage;
  const eventsList: any[] = Array.isArray(events) ? events : [];
  const visibleEvents = eventsExpanded ? eventsList : eventsList.slice(0, 10);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["campaigns"] });
    queryClient.invalidateQueries({ queryKey: ["campaigns", id] });
    queryClient.invalidateQueries({
      queryKey: ["campaigns", id, "targets"],
    });
    queryClient.invalidateQueries({ queryKey: ["analytics"] });
  };

  const action = useMutation({
    mutationFn: (act: string) =>
      api.post(`/campaigns/${id}/${act}`).then((r) => r.data),
    onSuccess: (_data, act) => {
      invalidate();
      toast.success(`Действие выполнено: ${act}`);
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось выполнить действие")),
  });

  const scheduleCampaign = useMutation({
    mutationFn: async () => {
      const iso = new Date(scheduleAt).toISOString();
      if (status === "SCHEDULED") {
        await api.post(`/campaigns/${id}/draft`);
      }
      return api
        .post(`/campaigns/${id}/schedule`, { scheduledAt: iso })
        .then((r) => r.data);
    },
    onSuccess: () => {
      setScheduleOpen(false);
      setScheduleAt("");
      invalidate();
      toast.success(
        status === "SCHEDULED"
          ? "Расписание перенесено"
          : "Кампания запланирована",
      );
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось запланировать кампанию")),
  });

  const duplicateCampaign = useMutation({
    mutationFn: () =>
      api
        .post<{ id: string }>(`/campaigns/${id}/duplicate`)
        .then((r) => r.data),
    onSuccess: (copy) => {
      invalidate();
      toast.success("Создана копия кампании (черновик)");
      navigate(`/campaigns/${copy.id}`);
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось дублировать кампанию")),
  });

  const testSend = useMutation({
    mutationFn: () =>
      api
        .post<{ ok: boolean; attachments: number }>("/campaigns/test/send", {
          campaignId: id,
          toAddress: testEmail.trim(),
        })
        .then((r) => r.data),
    onSuccess: (res) => {
      setTestOpen(false);
      toast.success(
        `Тестовое письмо отправлено${res.attachments ? ` (вложений: ${res.attachments})` : ""} — проверьте почту и ссылки`,
      );
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось отправить тестовое письмо")),
  });

  const removeCampaign = useMutation({
    mutationFn: () => api.delete(`/campaigns/${id}`),
    onSuccess: () => {
      toast.success("Кампания удалена");
      window.location.href = "/campaigns";
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const saveSettings = useMutation({
    mutationFn: () => {
      const actions: Record<string, unknown>[] = [];
      if (redirectUrl.trim())
        actions.push({
          trigger: "click",
          type: "redirect",
          url: redirectUrl.trim(),
        });
      if (trainingCourseId)
        actions.push({
          trigger: "submit",
          type: "training",
          courseId: trainingCourseId,
        });
      if (tag.trim())
        actions.push({ trigger: "click", type: "tag", tag: tag.trim() });
      if (blocklistOnSubmit)
        actions.push({ trigger: "submit", type: "blocklist" });
      return api.patch(`/campaigns/${id}`, {
        trainingCourseId: trainingCourseId || null,
        trainingCourseUrl: trainingCourseUrl.trim() || null,
        warningTemplateId: warningTemplateId || null,
        postCampaignNotify,
        postCampaignAudience,
        postActions: actions,
      });
    },
    onSuccess: () => {
      setSettingsOpen(false);
      invalidate();
      toast.success("Действия после кампании сохранены");
    },
    onError: (err) =>
      toast.error(
        errorMessage(err, "Не удалось сохранить (только для черновика)"),
      ),
  });

  const sendNotifications = useMutation({
    mutationFn: () =>
      api
        .post<{ queued: number; total: number }>(
          `/campaigns/${id}/notifications`,
        )
        .then((r) => r.data),
    onSuccess: (res) => {
      invalidate();
      toast.success(
        res.queued > 0
          ? `Уведомления поставлены в очередь: ${res.queued}`
          : "Новых получателей для уведомления нет — все уже уведомлены",
      );
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось запустить уведомления")),
  });

  const createFollowUp = useMutation({
    mutationFn: () =>
      api.post(`/campaigns/${id}/follow-up`, {
        audience: followUpAudience,
        delayHours: Number(followUpDelay) || 0,
        autoStart: followUpAutoStart,
      }),
    onSuccess: () => {
      invalidate();
      toast.success("Правило последующей кампании создано");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const cancelFollowUp = useMutation({
    mutationFn: (ruleId: string) =>
      api.delete(`/campaigns/follow-ups/${ruleId}`),
    onSuccess: () => {
      invalidate();
      toast.success("Правило отменено");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const retryDispatch = useMutation({
    mutationFn: (dispatchId: string) =>
      api.post(`/campaigns/${id}/dispatches/${dispatchId}/retry`),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ["campaigns", id, "dispatches"],
      });
      invalidate();
      toast.success("Повтор поставлен в очередь");
    },
    onError: (err) => toast.error(errorMessage(err, "Не удалось повторить")),
  });

  const batchRetry = useMutation({
    mutationFn: (ids: string[]) =>
      api
        .post<{ retried: number; skipped: number; requested: number }>(
          `/campaigns/${id}/dispatches/retry`,
          {
            requestId: crypto.randomUUID(),
            ...(ids.length > 0 ? { dispatchIds: ids } : {}),
          },
        )
        .then((r) => r.data),
    onSuccess: (res) => {
      setSelectedDispatchIds(new Set());
      queryClient.invalidateQueries({
        queryKey: ["campaigns", id, "dispatches"],
      });
      invalidate();
      toast.success(
        res.retried > 0
          ? `Повтор поставлен в очередь: ${res.retried}${res.skipped ? `, пропущено: ${res.skipped}` : ""}`
          : "Нет доставок для повтора",
      );
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось выполнить пакетный повтор")),
  });

  const reconcileSent = useMutation({
    mutationFn: ({
      dispatchId,
      evidence,
    }: {
      dispatchId: string;
      evidence: string;
    }) =>
      api.post(`/campaigns/${id}/dispatches/${dispatchId}/reconcile`, {
        outcome: "sent",
        evidence,
      }),
    onSuccess: () => {
      setReconcileDispatchId(null);
      setReconcileEvidence("");
      queryClient.invalidateQueries({
        queryKey: ["campaigns", id, "dispatches"],
      });
      invalidate();
      toast.success("Доставка отмечена отправленной; аудит записан");
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось отметить доставку")),
  });

  function toggleDispatch(id: string) {
    setSelectedDispatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function openSettings() {
    const actions: Record<string, any>[] = Array.isArray(campaign?.postActions)
      ? campaign.postActions
      : [];
    setTrainingCourseId(campaign?.trainingCourseId ?? "");
    setRedirectUrl(actions.find((a) => a.type === "redirect")?.url ?? "");
    setTag(actions.find((a) => a.type === "tag")?.tag ?? "");
    setBlocklistOnSubmit(actions.some((a) => a.type === "blocklist"));
    setTrainingCourseUrl(campaign?.trainingCourseUrl ?? "");
    setWarningTemplateId(campaign?.warningTemplateId ?? "");
    setPostCampaignNotify(campaign?.postCampaignNotify ?? true);
    setPostCampaignAudience(campaign?.postCampaignAudience ?? "SUBMITTED");
    setSettingsOpen(true);
  }

  const total = stats?.totalTargets ?? 0;
  const status = campaign?.status as string | undefined;
  const postActions: Record<string, any>[] = Array.isArray(
    campaign?.postActions,
  )
    ? campaign.postActions
    : [];
  const dispatchHasProblems = (stats?.failedDispatches ?? 0) > 0;
  const dispatchVisible = dispatchOpen || dispatchHasProblems;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {campaign?.name ?? "Кампания"}
            {status && (
              <Badge variant={status === "RUNNING" ? "default" : "secondary"}>
                {STATUS_LABEL[status] ?? status}
              </Badge>
            )}
            {campaign?.archivedAt && <Badge variant="outline">Архив</Badge>}
          </span>
        }
        description={
          campaign
            ? `Получателей: ${campaign.targetsCount ?? stats?.totalTargets ?? 0} · Шаблон: ${campaign.template?.name} · Страница: ${campaign.page?.name}`
            : undefined
        }
        actions={
          <>
            {canManage && status === "DRAFT" && (
              <>
                <Button
                  variant="outline"
                  nativeButton={false}
                  render={<Link to={`/campaigns/${id}/edit`} />}
                >
                  <Pencil className="size-4" /> Редактировать
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setScheduleAt("");
                    setScheduleOpen(true);
                  }}
                >
                  <CalendarClock className="size-4" /> Запланировать
                </Button>
                <Button
                  onClick={() => action.mutate("start")}
                  disabled={action.isPending}
                >
                  <Play className="size-4" /> Запустить
                </Button>
              </>
            )}
            {canManage && status === "SCHEDULED" && (
              <>
                <Button
                  variant="outline"
                  onClick={() => action.mutate("draft")}
                  disabled={action.isPending}
                >
                  Отменить расписание
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setScheduleAt("");
                    setScheduleOpen(true);
                  }}
                >
                  <CalendarClock className="size-4" /> Перенести
                </Button>
              </>
            )}
            {canManage && status === "RUNNING" && (
              <Button
                variant="outline"
                onClick={() => action.mutate("pause")}
                disabled={action.isPending}
              >
                <Pause className="size-4" /> Пауза
              </Button>
            )}
            {canManage && status === "PAUSED" && (
              <Button
                onClick={() => action.mutate("resume")}
                disabled={action.isPending}
              >
                <Play className="size-4" /> Возобновить
              </Button>
            )}
            {canManage && (status === "RUNNING" || status === "PAUSED") && (
              <Button
                variant="outline"
                onClick={() => action.mutate("finish")}
                disabled={action.isPending}
              >
                <Square className="size-4" /> Завершить
              </Button>
            )}
            {canManage && status === "FINISHED" && !campaign?.archivedAt && (
              <Button
                variant="outline"
                onClick={() => action.mutate("archive")}
                disabled={action.isPending}
              >
                <Archive className="size-4" /> В архив
              </Button>
            )}
            {canManage && status === "DRAFT" && (
              <Dialog
                open={settingsOpen}
                onOpenChange={(o) =>
                  o ? openSettings() : setSettingsOpen(false)
                }
              >
                <DialogContent className="sm:max-w-[520px]">
                  <DialogHeader>
                    <DialogTitle>Действия после кампании</DialogTitle>
                  </DialogHeader>
                  <div className="flex flex-col gap-3">
                    <div className="flex flex-col gap-2">
                      <Label>Обучающая страница (после отправки формы)</Label>
                      <Select
                        value={trainingCourseId || "none"}
                        onValueChange={(v) =>
                          setTrainingCourseId(v === "none" ? "" : (v ?? ""))
                        }
                      >
                        <SelectTrigger>
                          <SelectValue>
                            {(v: string) =>
                              v === "none"
                                ? "Не назначать"
                                : (courses?.find((c) => c.id === v)?.name ??
                                  "Не назначать")
                            }
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">Не назначать</SelectItem>
                          {courses?.map((c) => (
                            <SelectItem key={c.id} value={c.id}>
                              {c.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="flex flex-col gap-2">
                      <Label htmlFor="pa-redirect">
                        Редирект после клика (URL, https://…)
                      </Label>
                      <Input
                        id="pa-redirect"
                        value={redirectUrl}
                        onChange={(e) => setRedirectUrl(e.target.value)}
                        placeholder="https://portal.example.org"
                      />
                    </div>
                    <div className="flex flex-col gap-2">
                      <Label htmlFor="pa-tag">Тег сотруднику после клика</Label>
                      <Input
                        id="pa-tag"
                        value={tag}
                        onChange={(e) => setTag(e.target.value)}
                        placeholder="clicked"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <Switch
                        checked={blocklistOnSubmit}
                        onCheckedChange={setBlocklistOnSubmit}
                      />
                      <Label>
                        Добавлять в чёрный список после отправки формы
                      </Label>
                    </div>
                    <div className="flex flex-col gap-2">
                      <Label htmlFor="pa-course-url">
                        Ссылка на курс обучения (переопределяет настройку
                        системы)
                      </Label>
                      <Input
                        id="pa-course-url"
                        value={trainingCourseUrl}
                        onChange={(e) => setTrainingCourseUrl(e.target.value)}
                        placeholder="https://lms.company.com/course/phishing-101"
                      />
                    </div>
                    <div className="flex flex-col gap-2">
                      <Label>Шаблон страницы предупреждения</Label>
                      <Select
                        value={warningTemplateId || "default"}
                        onValueChange={(v) =>
                          setWarningTemplateId(v === "default" ? "" : (v ?? ""))
                        }
                      >
                        <SelectTrigger>
                          <SelectValue>
                            {(v: string) =>
                              v === "default"
                                ? "По умолчанию"
                                : (warningTemplates?.find((t) => t.id === v)
                                    ?.name ?? "По умолчанию")
                            }
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="default">По умолчанию</SelectItem>
                          {warningTemplates
                            ?.filter((t) => !t.isArchived)
                            .map((t) => (
                              <SelectItem key={t.id} value={t.id}>
                                {t.name}
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="flex items-center gap-2">
                      <Switch
                        checked={postCampaignNotify}
                        onCheckedChange={setPostCampaignNotify}
                      />
                      <Label>Отправлять письмо после завершения кампании</Label>
                    </div>
                    {postCampaignNotify && (
                      <div className="flex flex-col gap-2">
                        <Label>Кому отправлять письмо</Label>
                        <Select
                          value={postCampaignAudience}
                          onValueChange={(v) =>
                            setPostCampaignAudience(v ?? "SUBMITTED")
                          }
                        >
                          <SelectTrigger>
                            <SelectValue>
                              {(v: string) =>
                                v === "CLICKED"
                                  ? "Введшие данные или перешедшие по ссылке"
                                  : "Только введшие данные"
                              }
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="SUBMITTED">
                              Только введшие данные
                            </SelectItem>
                            <SelectItem value="CLICKED">
                              Введшие данные или перешедшие по ссылке
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                    <Button
                      onClick={() => saveSettings.mutate()}
                      disabled={saveSettings.isPending}
                    >
                      Сохранить
                    </Button>
                  </div>
                </DialogContent>
              </Dialog>
            )}
            {canManage && campaign && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="outline"
                      size="icon"
                      aria-label="Дополнительные действия"
                      title="Ещё"
                    >
                      <MoreHorizontal className="size-4" />
                    </Button>
                  }
                />
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onClick={() => duplicateCampaign.mutate()}
                    disabled={duplicateCampaign.isPending}
                  >
                    <Copy className="size-4" /> Дублировать
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => {
                      setTestEmail("");
                      setTestOpen(true);
                    }}
                    disabled={testSend.isPending}
                  >
                    <Mail className="size-4" /> Тестовая отправка
                  </DropdownMenuItem>
                  {status === "DRAFT" && (
                    <DropdownMenuItem
                      onClick={() => openSettings()}
                      disabled={saveSettings.isPending}
                    >
                      <Settings2 className="size-4" /> Действия после кампании
                    </DropdownMenuItem>
                  )}
                  {["DRAFT", "SCHEDULED", "FAILED", "FINISHED"].includes(
                    status ?? "",
                  ) && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => {
                          if (confirm("Удалить кампанию (мягко)?"))
                            removeCampaign.mutate();
                        }}
                        disabled={removeCampaign.isPending}
                      >
                        <Trash2 className="size-4" /> Удалить
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        }
      />

      <div className="order-1 grid grid-cols-2 gap-4 sm:grid-cols-3">
        <RingMetric label="Получателей" value={stats?.totalTargets} plain />
        <RingMetric label="Отправлено" value={stats?.sent} total={total} />
        <RingMetric label="Открыто" value={stats?.opened} total={total} />
        <RingMetric label="Переходов" value={stats?.clicked} total={total} />
        <RingMetric
          label="Отправлено форм"
          value={stats?.submitted}
          total={total}
          tone="warning"
        />
        <RingMetric
          label="Сообщили о фишинге"
          value={stats?.reportedPhishing}
          total={total}
          tone="success"
        />
      </div>

      <div className="order-2 flex flex-wrap gap-2">
        <Button
          variant="outline"
          onClick={() =>
            downloadFile(
              `/reports/campaigns/${id}/export-users.csv`,
              `campaign-${id}-users.csv`,
            )
          }
        >
          <Download className="size-4" /> Сводка по сотрудникам (CSV)
        </Button>
        <Button
          variant="outline"
          onClick={() =>
            downloadFile(
              `/reports/campaigns/${id}/export.csv`,
              `campaign-${id}-events.csv`,
            )
          }
        >
          <Download className="size-4" /> Журнал событий (CSV)
        </Button>
      </div>

      <div className="order-5">
        <CampaignAnalyticsSection
          campaignId={id ?? ""}
          analytics={analytics}
          loading={analyticsLoading}
        />
      </div>

      <Card className="order-6">
        <CardHeader className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex flex-col gap-1">
            <CardTitle className="flex items-center gap-2 text-base">
              <Send className="size-4" /> Уведомления после кампании
            </CardTitle>
            <CardDescription>
              Письмо «вы попали на фишинг» со ссылкой на курс после завершения
              кампании.
              {campaign
                ? ` ${campaign.postCampaignNotify ? "Включены" : "Выключены"} · аудитория: ${
                    campaign.postCampaignAudience === "CLICKED"
                      ? "введшие данные или перешедшие по ссылке"
                      : "только введшие данные"
                  }.`
                : ""}
              {stats
                ? campaign?.postCampaignAudience === "CLICKED"
                  ? ` Уведомлено получателей: ${stats.notifiedTargets}.`
                  : ` Уведомлено: ${stats.notifiedTargets} из ${stats.submittedTargets} введших данные.`
                : ""}
            </CardDescription>
          </div>
          {canManage && status === "FINISHED" && (
            <Button
              variant="outline"
              onClick={() => sendNotifications.mutate()}
              disabled={sendNotifications.isPending}
              title="Отправить письмо тем, кому оно ещё не отправлено"
            >
              <Send className="size-4" />{" "}
              {sendNotifications.isPending
                ? "Постановка…"
                : "Отправить уведомления"}
            </Button>
          )}
        </CardHeader>
        {campaign?.notificationsSentAt && (
          <CardContent>
            <p className="text-xs text-muted-foreground">
              Последний запуск рассылки:{" "}
              {new Date(campaign.notificationsSentAt).toLocaleString("ru-RU")}
            </p>
          </CardContent>
        )}
      </Card>

      {postActions.length > 0 && (
        <Card className="order-7">
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Действия после кампании</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {postActions.map((a, i) => (
              <Badge key={i} variant="secondary">
                {POST_ACTION_LABEL[a.type] ?? a.type}
                {a.type === "redirect" ? `: ${a.url}` : ""}
                {a.type === "tag" ? `: ${a.tag}` : ""}
                {a.trigger
                  ? ` (${a.trigger === "click" ? "клик" : a.trigger === "submit" ? "форма" : "любое"})`
                  : ""}
              </Badge>
            ))}
          </CardContent>
        </Card>
      )}

      <Card className="order-9">
        <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex flex-col gap-1">
            <CardTitle className="flex flex-wrap items-center gap-2 text-base">
              Доставка писем · восстановление отправки
              {stats && stats.pendingDispatches > 0 && (
                <Badge variant="secondary">
                  В очереди: {stats.pendingDispatches}
                </Badge>
              )}
            </CardTitle>
            <CardDescription>
              Ошибки и неопределённые отправки можно повторить или сверить
              вручную (с подтверждением и аудитом)
              {stats
                ? ` · всего: ${stats.totalDispatches} · в очереди: ${stats.pendingDispatches} · ошибки: ${stats.failedDispatches}`
                : ""}
            </CardDescription>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="min-h-11 shrink-0"
            aria-expanded={dispatchVisible}
            onClick={() => setDispatchOpen((v) => !v)}
          >
            {dispatchVisible ? "Скрыть" : "Показать"}
          </Button>
        </CardHeader>
        {dispatchVisible && (
          <CardContent className="flex flex-col gap-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
              <Select
                value={dispatchFilter}
                onValueChange={(v) => {
                  setDispatchFilter(v ?? "ALL");
                  setDispatchPage(1);
                  setSelectedDispatchIds(new Set());
                }}
              >
                <SelectTrigger
                  className="w-full sm:w-[190px]"
                  aria-label="Фильтр статуса доставки"
                >
                  <SelectValue>
                    {(v: string) =>
                      v === "ALL"
                        ? "Все статусы"
                        : (DISPATCH_STATE_LABEL[v] ?? v)
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">Все статусы</SelectItem>
                  {Object.entries(DISPATCH_STATE_LABEL).map(
                    ([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ),
                  )}
                </SelectContent>
              </Select>
              <Input
                value={dispatchSearch}
                onChange={(e) => {
                  setDispatchSearch(e.target.value);
                  setDispatchPage(1);
                  setSelectedDispatchIds(new Set());
                }}
                placeholder="Поиск по email или ФИО"
                aria-label="Поиск по доставкам"
                className="w-full sm:max-w-[260px]"
              />
              {canRetry && status === "RUNNING" && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => batchRetry.mutate([...selectedDispatchIds])}
                    disabled={
                      selectedDispatchIds.size === 0 || batchRetry.isPending
                    }
                  >
                    <RotateCcw className="size-3.5" /> Повторить выбранные (
                    {selectedDispatchIds.size})
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => batchRetry.mutate([])}
                    disabled={batchRetry.isPending}
                  >
                    Повторить все ошибки/неопределённые
                  </Button>
                </>
              )}
            </div>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-8" />
                    <TableHead>Получатель</TableHead>
                    <TableHead>Статус</TableHead>
                    <TableHead>Попыток</TableHead>
                    <TableHead>Ошибка</TableHead>
                    <TableHead>Отправлено</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {dispatches?.rows?.map((d: any) => {
                    const selectable =
                      canRetry &&
                      status === "RUNNING" &&
                      ["FAILED", "UNCERTAIN"].includes(d.state);
                    const lastAttempt = d.attempts?.[0];
                    return (
                      <TableRow key={d.id}>
                        <TableCell>
                          <input
                            type="checkbox"
                            className="size-4 accent-primary"
                            aria-label={`Выбрать доставку ${d.target?.employee?.email ?? d.id}`}
                            checked={selectedDispatchIds.has(d.id)}
                            disabled={!selectable}
                            onChange={() => toggleDispatch(d.id)}
                          />
                        </TableCell>
                        <TableCell className="text-sm">
                          {d.target?.employee?.email ?? "—"}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              d.state === "SENT"
                                ? "secondary"
                                : d.state === "FAILED" ||
                                    d.state === "UNCERTAIN"
                                  ? "destructive"
                                  : "outline"
                            }
                            title={d.state}
                          >
                            {DISPATCH_STATE_LABEL[d.state] ?? d.state}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <span className="tabular-nums">{d.attemptCount}</span>
                          {lastAttempt && (
                            <span
                              className="block text-[11px] text-muted-foreground"
                              title={lastAttempt.outcome}
                            >
                              {ATTEMPT_OUTCOME_LABEL[lastAttempt.outcome] ??
                                lastAttempt.outcome}
                              {lastAttempt.comment
                                ? `: ${lastAttempt.comment}`
                                : ""}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="max-w-[240px] truncate text-xs text-muted-foreground">
                          {d.lastError ?? "—"}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {d.sentAt
                            ? new Date(d.sentAt).toLocaleString("ru-RU")
                            : "—"}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex flex-wrap justify-end gap-1.5">
                            {canRetry &&
                              status === "RUNNING" &&
                              ["FAILED", "UNCERTAIN"].includes(d.state) && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => retryDispatch.mutate(d.id)}
                                  disabled={retryDispatch.isPending}
                                >
                                  <RotateCcw className="size-3.5" /> Повторить
                                </Button>
                              )}
                            {canRetry &&
                              ["FAILED", "UNCERTAIN"].includes(d.state) && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => {
                                    setReconcileDispatchId(d.id);
                                    setReconcileEvidence("");
                                  }}
                                >
                                  Отметить отправленной
                                </Button>
                              )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {dispatches?.rows?.length === 0 && (
                    <TableRow>
                      <TableCell
                        colSpan={7}
                        className="text-center text-muted-foreground"
                      >
                        Доставок не найдено
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                Всего: {dispatches?.total ?? 0} · страница{" "}
                {dispatches?.page ?? dispatchPage}
                {dispatches?.pageSize ? ` · по ${dispatches.pageSize}` : ""}
              </span>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={dispatchPage <= 1}
                  onClick={() => {
                    setDispatchPage((p) => Math.max(1, p - 1));
                    setSelectedDispatchIds(new Set());
                  }}
                >
                  Назад
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={
                    !dispatches ||
                    (dispatches.page ?? dispatchPage) *
                      (dispatches.pageSize ?? 20) >=
                      (dispatches.total ?? 0)
                  }
                  onClick={() => {
                    setDispatchPage((p) => p + 1);
                    setSelectedDispatchIds(new Set());
                  }}
                >
                  Вперёд
                </Button>
              </div>
            </div>
          </CardContent>
        )}
      </Card>

      <Dialog
        open={!!reconcileDispatchId}
        onOpenChange={(o) => !o && setReconcileDispatchId(null)}
      >
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>Отметить доставку отправленной</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
              Действие идемпотентно запишет событие EMAIL_SENT (если его нет),
              сохранит попытку MANUAL_SENT и аудит. Укажите подтверждение
              (например, лог SMTP/квитанция).
            </p>
            <Textarea
              value={reconcileEvidence}
              onChange={(e) => setReconcileEvidence(e.target.value)}
              placeholder="Основание/подтверждение (минимум 3 символа)"
              rows={3}
              aria-label="Подтверждение ручной сверки"
            />
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => setReconcileDispatchId(null)}
              >
                Отмена
              </Button>
              <Button
                onClick={() => {
                  if (!reconcileDispatchId) return;
                  reconcileSent.mutate({
                    dispatchId: reconcileDispatchId,
                    evidence: reconcileEvidence,
                  });
                }}
                disabled={
                  reconcileSent.isPending || reconcileEvidence.trim().length < 3
                }
              >
                Подтвердить отправку
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Card className="order-8">
        <CardHeader>
          <CardTitle className="text-base">
            Цепочки последующих кампаний
          </CardTitle>
          <CardDescription>
            Автоматическая дочерняя кампания по результатам этой кампании
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {canManage && (
            <div className="flex flex-col gap-3 rounded-md border p-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="flex flex-col gap-1">
                  <Label>Аудитория</Label>
                  <Select
                    value={followUpAudience}
                    onValueChange={(v) => v && setFollowUpAudience(v)}
                  >
                    <SelectTrigger>
                      <SelectValue>
                        {(v: string) => AUDIENCE_LABEL[v] ?? v}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(AUDIENCE_LABEL).map(([k, v]) => (
                        <SelectItem key={k} value={k}>
                          {v}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="fu-delay">Задержка, часов</Label>
                  <Input
                    id="fu-delay"
                    type="number"
                    min={0}
                    max={720}
                    value={followUpDelay}
                    onChange={(e) => setFollowUpDelay(e.target.value)}
                  />
                </div>
                <div className="flex items-end gap-2 pb-1">
                  <Switch
                    checked={followUpAutoStart}
                    onCheckedChange={setFollowUpAutoStart}
                  />
                  <Label>Запустить автоматически</Label>
                </div>
              </div>
              <div>
                <Button
                  size="sm"
                  onClick={() => createFollowUp.mutate()}
                  disabled={createFollowUp.isPending}
                >
                  <Plus className="size-4" /> Добавить правило
                </Button>
              </div>
            </div>
          )}
          <div className="flex flex-col gap-2">
            {campaign?.followUps?.map((r: any) => (
              <div
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm"
              >
                <div>
                  <span className="font-medium">
                    {AUDIENCE_LABEL[r.audience] ?? r.audience}
                  </span>
                  <span className="text-muted-foreground">
                    {" "}
                    · через {r.delayHours} ч ·{" "}
                    {r.autoStart ? "автозапуск" : "без автозапуска"} ·{" "}
                  </span>
                  <Badge variant="outline" title={r.status}>
                    {FOLLOW_UP_STATUS_LABEL[r.status] ?? r.status}
                  </Badge>
                  {r.lastError && (
                    <div className="text-xs text-destructive">
                      {r.lastError}
                    </div>
                  )}
                  {r.createdCampaignId && (
                    <Link
                      to={`/campaigns/${r.createdCampaignId}`}
                      className="ml-2 text-primary hover:underline"
                    >
                      Дочерняя кампания →
                    </Link>
                  )}
                </div>
                {canManage && r.status === "PENDING" && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => cancelFollowUp.mutate(r.id)}
                  >
                    Отменить
                  </Button>
                )}
              </div>
            ))}
            {campaign?.followUps?.length === 0 && (
              <p className="text-sm text-muted-foreground">
                Правил последующих кампаний нет.
              </p>
            )}
          </div>
        </CardContent>
      </Card>

      <Card className="order-3">
        <CardHeader className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <CardTitle className="text-base">Участники и активность</CardTitle>
            <CardDescription>
              Кто перешёл по ссылке и кто ввёл данные. Откройте ленту действий
              участника: время, гео, IP, введённые поля.
            </CardDescription>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <div className="relative w-full sm:max-w-xs">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={targetSearch}
                onChange={(e) => setTargetSearch(e.target.value)}
                placeholder="Поиск по имени или email"
                aria-label="Поиск участников по имени или email"
                className="min-h-11 pl-9"
              />
            </div>
            <Button
              variant={onlyCaught ? "default" : "outline"}
              size="sm"
              className="min-h-11 w-full shrink-0 sm:w-auto"
              aria-pressed={onlyCaught}
              onClick={() => {
                setOnlyCaught((v) => !v);
                setTargetPage(1);
              }}
            >
              Только попавшиеся: {caughtTotal}
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Сотрудник</TableHead>
                <TableHead>Подразделение</TableHead>
                <TableHead>Что сделал</TableHead>
                <TableHead>Проверка пароля</TableHead>
                <TableHead>Уведомление</TableHead>
                <TableHead className="text-right">Активность</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {targetsLoading ? (
                <TableRow>
                  <TableCell
                    colSpan={6}
                    className="text-center text-muted-foreground"
                  >
                    Загрузка участников…
                  </TableCell>
                </TableRow>
              ) : targetsError ? (
                <TableRow>
                  <TableCell
                    colSpan={6}
                    className="text-center text-destructive"
                  >
                    {errorMessage(
                      targetsErrorValue,
                      "Не удалось загрузить участников",
                    )}
                  </TableCell>
                </TableRow>
              ) : (
                <>
                  {targetItems.map((t) => {
                    const submitted = !!t.activity?.submitted;
                    const clicked = !!t.activity?.clicked;
                    const opened = !!t.activity?.opened;
                    const reported = !!t.activity?.reported;
                    return (
                      <TableRow
                        key={t.id}
                        className={
                          submitted
                            ? "bg-destructive/5"
                            : clicked
                              ? "bg-warning/5"
                              : undefined
                        }
                      >
                        <TableCell>
                          <div className="font-medium">
                            {t.employee
                              ? `${t.employee.firstName} ${t.employee.lastName}`
                              : "—"}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {t.employee?.email ?? "—"}
                          </div>
                        </TableCell>
                        <TableCell className="text-sm">
                          {t.employee?.department ?? "Не определено"}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            {submitted && (
                              <Badge variant="destructive">Ввёл данные</Badge>
                            )}
                            {clicked && (
                              <Badge variant="secondary">
                                Перешёл по ссылке
                              </Badge>
                            )}
                            {opened && !clicked && !submitted && (
                              <Badge variant="outline">Открыл письмо</Badge>
                            )}
                            {reported && (
                              <Badge className="bg-success text-success-foreground">
                                Сообщил о фишинге
                              </Badge>
                            )}
                            {!submitted && !clicked && !opened && !reported && (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              t.reviewStatus === "ACTIVE"
                                ? "destructive"
                                : t.reviewStatus === "INACTIVE"
                                  ? "secondary"
                                  : "outline"
                            }
                          >
                            {REVIEW_STATUS_LABEL[
                              t.reviewStatus ?? "UNREVIEWED"
                            ] ??
                              t.reviewStatus ??
                              "Не проверен"}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {t.notifiedAt
                            ? new Date(t.notifiedAt).toLocaleString("ru-RU")
                            : "—"}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            variant="outline"
                            size="sm"
                            className="min-h-11"
                            nativeButton={false}
                            render={
                              <Link
                                to={`/campaigns/${id}/participants/${t.id}`}
                              />
                            }
                          >
                            Активность
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {targetItems.length === 0 && (
                    <TableRow>
                      <TableCell
                        colSpan={6}
                        className="text-center text-muted-foreground"
                      >
                        {targetSearch.trim()
                          ? "Ничего не найдено"
                          : onlyCaught
                            ? "Пока никто не перешёл по ссылке и не ввёл данные"
                            : "Участников нет"}
                      </TableCell>
                    </TableRow>
                  )}
                </>
              )}
            </TableBody>
          </Table>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              {targetsTotal > 0 && targetItems.length > 0
                ? `Показаны ${(currentTargetPage - 1) * targetsPageSize + 1}–${(currentTargetPage - 1) * targetsPageSize + targetItems.length} из ${targetsTotal}`
                : `Всего: ${targetsTotal}`}
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                className="min-h-11"
                aria-label="Предыдущая страница участников"
                disabled={targetPage <= 1}
                onClick={() => setTargetPage((p) => Math.max(1, p - 1))}
              >
                Назад
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="min-h-11"
                aria-label="Следующая страница участников"
                disabled={targetPage * targetsPageSize >= targetsTotal}
                onClick={() => setTargetPage((p) => p + 1)}
              >
                Вперёд
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="order-4">
        <CardHeader>
          <CardTitle className="text-base">Последние события</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Тип</TableHead>
                <TableHead>Сотрудник</TableHead>
                <TableHead>Гео</TableHead>
                <TableHead>IP</TableHead>
                <TableHead>Данные</TableHead>
                <TableHead>Время</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleEvents.map((e: any) => (
                <TableRow key={e.id}>
                  <TableCell>
                    {EVENT_LABEL[e.type] ?? e.type}
                    {e.isSuspiciousAutomated && (
                      <Badge variant="outline" className="ml-1">
                        бот?
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-sm">
                    {e.target?.employee?.email ?? "—"}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {e.geo?.internal
                      ? "Внутренняя сеть"
                      : [e.geo?.city, e.geo?.country]
                          .filter(Boolean)
                          .join(", ") || "—"}
                  </TableCell>
                  <TableCell className="text-xs tabular-nums">
                    {e.ipAddress ?? "—"}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {e.credentials?.length > 0
                      ? `перехвачено полей: ${e.credentials.length} (${e.credentials.map((c: any) => c.fieldName).join(", ")})`
                      : ""}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {new Date(e.createdAt).toLocaleString("ru-RU")}
                  </TableCell>
                  <TableCell className="text-right">
                    {e.targetId && (
                      <Button
                        variant="ghost"
                        size="sm"
                        nativeButton={false}
                        render={
                          <Link
                            to={`/campaigns/${id}/participants/${e.targetId}`}
                          />
                        }
                        title="Открыть ленту активности"
                        aria-label="Открыть ленту активности"
                      >
                        <Activity className="size-4" />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {Array.isArray(events) && events.length === 0 && (
                <TableRow>
                  <TableCell
                    colSpan={7}
                    className="text-center text-muted-foreground"
                  >
                    Событий пока нет
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          {eventsList.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                Показаны последние {visibleEvents.length} из {eventsList.length}{" "}
                загруженных событий
              </span>
              {eventsList.length > 10 && (
                <Button
                  variant="outline"
                  size="sm"
                  className="min-h-11"
                  aria-expanded={eventsExpanded}
                  onClick={() => setEventsExpanded((v) => !v)}
                >
                  {eventsExpanded
                    ? "Свернуть"
                    : `Показать ещё ${eventsList.length - 10}`}
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={scheduleOpen} onOpenChange={setScheduleOpen}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>
              {status === "SCHEDULED"
                ? "Перенести запуск кампании"
                : "Запланировать запуск кампании"}
            </DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
              Укажите дату и время запуска в вашем локальном часовом поясе.
              Запланированную кампанию можно отменить или перенести.
            </p>
            <div className="flex flex-col gap-2">
              <Label htmlFor="detail-schedule-at">Дата и время запуска</Label>
              <Input
                id="detail-schedule-at"
                type="datetime-local"
                value={scheduleAt}
                onChange={(e) => setScheduleAt(e.target.value)}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setScheduleOpen(false)}>
                Отмена
              </Button>
              <Button
                onClick={() => scheduleCampaign.mutate()}
                disabled={!scheduleAt || scheduleCampaign.isPending}
              >
                {scheduleCampaign.isPending
                  ? "Сохранение…"
                  : status === "SCHEDULED"
                    ? "Перенести"
                    : "Запланировать"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={testOpen} onOpenChange={setTestOpen}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>Тестовая отправка письма</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
              Письмо уйдёт через SMTP-профиль кампании с её шаблоном,
              вложениями, персональными данными и подписанными ссылками
              (лендинг/жалоба).
            </p>
            <div className="flex flex-col gap-2">
              <Label htmlFor="detail-test-email">Email получателя теста</Label>
              <Input
                id="detail-test-email"
                type="email"
                value={testEmail}
                onChange={(e) => setTestEmail(e.target.value)}
                placeholder="security@example.org"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setTestOpen(false)}>
                Отмена
              </Button>
              <Button
                onClick={() => testSend.mutate()}
                disabled={!testEmail.trim() || testSend.isPending}
              >
                {testSend.isPending ? "Отправка…" : "Отправить тест"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const TONE_STROKE: Record<"default" | "warning" | "success", string> = {
  default: "var(--color-primary)",
  warning: "var(--color-warning)",
  success: "var(--color-success)",
};

function RingMetric({
  label,
  value,
  total,
  tone = "default",
  plain = false,
}: {
  label: string;
  value?: number;
  total?: number;
  tone?: "default" | "warning" | "success";
  plain?: boolean;
}) {
  const v = value ?? 0;
  const pct =
    total && total > 0 ? Math.min(100, Math.round((v / total) * 100)) : 0;
  const radius = 28;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - pct / 100);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">
          {label}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex items-center gap-4">
        {plain ? (
          <div className="size-16 shrink-0" aria-hidden="true" />
        ) : (
          <svg
            width="64"
            height="64"
            viewBox="0 0 64 64"
            className="shrink-0 -rotate-90"
          >
            <circle
              cx="32"
              cy="32"
              r={radius}
              fill="none"
              strokeWidth="6"
              className="stroke-muted"
            />
            <circle
              cx="32"
              cy="32"
              r={radius}
              fill="none"
              strokeWidth="6"
              strokeLinecap="round"
              stroke={TONE_STROKE[tone]}
              strokeDasharray={circumference}
              strokeDashoffset={offset}
            />
            <text
              x="32"
              y="32"
              textAnchor="middle"
              dominantBaseline="central"
              className="rotate-90 fill-foreground text-[13px] font-semibold"
              style={{ transformOrigin: "32px 32px" }}
            >
              {pct}%
            </text>
          </svg>
        )}
        <div className="text-2xl font-semibold tabular-nums">{v}</div>
      </CardContent>
    </Card>
  );
}
