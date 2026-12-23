import { Fragment, useEffect, useState } from "react";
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
import { REVIEW_STATUS_HINT, REVIEW_STATUS_LABEL } from "@/lib/analytics-types";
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
  Users,
} from "lucide-react";
import { toast } from "sonner";

interface Stats {
  totalTargets: number;
  sent: number;
  opened: number;
  openedTargets: number;
  clicked: number;
  clickedTargets: number;
  submitted: number;
  submittedTargets: number;
  notifiedTargets: number;
  warningViewed: number;
  courseViewed: number;
  notificationsSent: number;
  reportedPhishing: number;
  reportedPhishingTargets: number;
  failedDispatches: number;
  pendingDispatches: number;
  totalDispatches: number;
}

interface CampaignEventRow {
  id: string;
  type: string;
  createdAt: string;
  ipAddress?: string | null;
  ipMasked?: string | null;
  isSuspiciousAutomated?: boolean;
  geo?: {
    internal?: boolean;
    city?: string | null;
    country?: string | null;
  } | null;
  targetId?: string | null;
  target?: {
    employee?: { email?: string | null } | null;
  } | null;
  credentials?: { fieldName: string }[] | null;
}

interface CampaignEventsPage {
  items: CampaignEventRow[];
  total: number;
  limit: number;
  offset: number;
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
    sent?: boolean;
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
  submittedTotal: number;
}

const TARGETS_PAGE_SIZE = 25;
const EVENTS_PAGE_SIZE = 20;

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
  SUBMITTED: "Ввели данные (форма)",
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

function describePostAction(
  a: Record<string, any>,
  courseName?: string,
): string {
  const trigger =
    a.trigger === "click"
      ? "После перехода по ссылке"
      : a.trigger === "submit"
        ? "После отправки формы"
        : "После клика или формы";
  switch (a.type) {
    case "redirect":
      return `${trigger}: переход на URL ${a.url ?? ""}`;
    case "training":
      return `${trigger}: открыть обучение${courseName ? ` «${courseName}»` : ""}`;
    case "warning":
      return `${trigger}: страница предупреждения`;
    case "blocklist":
      return `${trigger}: добавить в чёрный список`;
    case "tag":
      return `${trigger}: присвоить тег «${a.tag ?? ""}»`;
    default:
      return `${trigger}: ${POST_ACTION_LABEL[a.type] ?? a.type}`;
  }
}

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
  const [onlySubmitted, setOnlySubmitted] = useState(false);
  const [dispatchView, setDispatchView] = useState<"auto" | "open" | "closed">(
    "auto",
  );
  const [expandedDispatchId, setExpandedDispatchId] = useState<string | null>(
    null,
  );
  const [targetSearch, setTargetSearch] = useState("");
  const [targetDebouncedSearch, setTargetDebouncedSearch] = useState("");
  const [targetPage, setTargetPage] = useState(1);
  const [eventsPage, setEventsPage] = useState(1);
  const [eventsTypeFilter, setEventsTypeFilter] = useState("ALL");
  const [dispatchDebouncedSearch, setDispatchDebouncedSearch] = useState("");

  useEffect(() => {
    const next = targetSearch.trim();
    if (next === targetDebouncedSearch) return;
    const timer = window.setTimeout(() => {
      setTargetDebouncedSearch(next);
      setTargetPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [targetSearch, targetDebouncedSearch]);

  useEffect(() => {
    const next = dispatchSearch.trim();
    if (next === dispatchDebouncedSearch) return;
    const timer = window.setTimeout(() => {
      setDispatchDebouncedSearch(next);
      setDispatchPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [dispatchSearch, dispatchDebouncedSearch, setDispatchPage]);

  const {
    data: campaign,
    isLoading: campaignLoading,
    isError: campaignError,
    error: campaignErrorValue,
  } = useQuery({
    queryKey: ["campaigns", id],
    queryFn: () =>
      api.get(`/campaigns/${id}?includeTargets=false`).then((r) => r.data),
  });
  const { data: stats, isLoading: statsLoading } = useQuery({
    queryKey: ["campaigns", id, "stats"],
    queryFn: () => api.get<Stats>(`/campaigns/${id}/stats`).then((r) => r.data),
    refetchInterval: () => (campaign?.status === "RUNNING" ? 5000 : false),
    refetchIntervalInBackground: false,
  });
  const { data: dispatches } = useQuery({
    queryKey: [
      "campaigns",
      id,
      "dispatches",
      dispatchFilter,
      dispatchDebouncedSearch,
      dispatchPage,
    ],
    queryFn: () =>
      api
        .get(`/campaigns/${id}/dispatches`, {
          params: {
            pageSize: 20,
            page: dispatchPage,
            ...(dispatchFilter !== "ALL" ? { state: dispatchFilter } : {}),
            ...(dispatchDebouncedSearch
              ? { search: dispatchDebouncedSearch }
              : {}),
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
      onlySubmitted,
      targetPage,
    ],
    queryFn: () =>
      api
        .get<CampaignTargetsResponse>(`/campaigns/${id}/targets`, {
          params: {
            search: targetDebouncedSearch || undefined,
            onlyCaught: onlyCaught ? "true" : undefined,
            onlySubmitted: onlySubmitted ? "true" : undefined,
            page: targetPage,
            pageSize: TARGETS_PAGE_SIZE,
          },
        })
        .then((r) => r.data),
    enabled: !!id,
    placeholderData: keepPreviousData,
  });
  const {
    data: eventsData,
    isLoading: eventsLoading,
    isFetching: eventsFetching,
    isError: eventsError,
    error: eventsErrorValue,
    refetch: refetchEvents,
  } = useQuery({
    queryKey: ["campaigns", id, "events-page", eventsPage, eventsTypeFilter],
    queryFn: () =>
      api
        .get<CampaignEventsPage>(`/campaigns/${id}/events/page`, {
          params: {
            limit: EVENTS_PAGE_SIZE,
            offset: (eventsPage - 1) * EVENTS_PAGE_SIZE,
            ...(eventsTypeFilter !== "ALL" ? { type: eventsTypeFilter } : {}),
          },
        })
        .then((r) => r.data),
    enabled: !!id,
    placeholderData: keepPreviousData,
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
  const submittedTotal = targetsData?.submittedTotal ?? 0;
  const targetsTotal = targetsData?.total ?? 0;
  const targetsPageSize = targetsData?.pageSize ?? TARGETS_PAGE_SIZE;
  const currentTargetPage = targetsData?.page ?? targetPage;
  const eventsItems = eventsData?.items ?? [];
  const eventsTotal = eventsData?.total ?? 0;
  const eventsTotalPages = Math.max(
    1,
    Math.ceil(eventsTotal / EVENTS_PAGE_SIZE),
  );
  const eventsStart =
    eventsTotal > 0 ? (eventsPage - 1) * EVENTS_PAGE_SIZE + 1 : 0;
  const eventsEnd = Math.min(eventsTotal, eventsPage * EVENTS_PAGE_SIZE);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["campaigns"] });
    queryClient.invalidateQueries({ queryKey: ["campaigns", id] });
    queryClient.invalidateQueries({
      queryKey: ["campaigns", id, "targets"],
    });
    queryClient.invalidateQueries({ queryKey: ["analytics"] });
  };

  const ACTION_TOAST: Record<string, string> = {
    start: "Кампания запущена",
    pause: "Кампания поставлена на паузу",
    resume: "Кампания возобновлена",
    finish: "Кампания завершена",
    archive: "Кампания отправлена в архив",
    draft: "Кампания возвращена в черновики",
    unarchive: "Кампания возвращена из архива",
  };

  const action = useMutation({
    mutationFn: (act: string) =>
      api.post(`/campaigns/${id}/${act}`).then((r) => r.data),
    onSuccess: (_data, act) => {
      invalidate();
      toast.success(ACTION_TOAST[act] ?? "Действие выполнено");
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось выполнить действие")),
  });

  function requestAction(act: string) {
    if (act === "start") {
      if (
        !confirm(
          `Запустить кампанию «${campaign?.name ?? ""}»? Письма будут поставлены в очередь отправки.`,
        )
      )
        return;
    } else if (act === "finish") {
      if (
        !confirm(
          "Завершить кампанию? Незавершённые отправки будут остановлены.",
        )
      )
        return;
    }
    action.mutate(act);
  }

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
        .post<{
          retried: number;
          skipped: number;
          requested: number;
          remaining: number;
        }>(`/campaigns/${id}/dispatches/retry`, {
          requestId: crypto.randomUUID(),
          ...(ids.length > 0 ? { dispatchIds: ids } : {}),
        })
        .then((r) => r.data),
    onSuccess: (res) => {
      setSelectedDispatchIds(new Set());
      queryClient.invalidateQueries({
        queryKey: ["campaigns", id, "dispatches"],
      });
      invalidate();
      const remaining = res.remaining;
      if (res.retried > 0) {
        const base = `Поставлено в очередь: ${res.retried}${res.skipped ? `, пропущено: ${res.skipped}` : ""}`;
        if (typeof remaining === "number" && remaining > 0) {
          toast.success(base, {
            description: `Осталось с ошибками/неопределённых: ${remaining} — повторите при необходимости`,
          });
        } else {
          toast.success(base);
        }
      } else if (typeof remaining === "number" && remaining > 0) {
        toast.info("Нет доставок для повтора", {
          description: `Осталось с ошибками/неопределённых: ${remaining}`,
        });
      } else {
        toast.success("Нет доставок для повтора");
      }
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
  const dispatchVisible =
    dispatchView === "open" || (dispatchView === "auto" && dispatchHasProblems);
  const trainingCourseName =
    campaign?.trainingCourse?.name ??
    (campaign?.trainingCourseId
      ? courses?.find((c) => c.id === campaign.trainingCourseId)?.name
      : undefined) ??
    undefined;
  const canCreateFollowUp = status === "RUNNING" || status === "FINISHED";

  if (campaignError && !campaign && !campaignLoading) {
    return (
      <div className="flex flex-col gap-4">
        <Card className="max-w-xl">
          <CardHeader>
            <CardTitle className="text-base">
              Не удалось загрузить кампанию
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col items-start gap-3">
            <p className="text-sm text-muted-foreground">
              {errorMessage(
                campaignErrorValue,
                "Кампания не найдена или недоступна",
              )}
            </p>
            <Button nativeButton={false} render={<Link to="/campaigns" />}>
              Назад к кампаниям
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={
          campaignLoading && !campaign ? (
            <span
              className="inline-block h-7 w-56 animate-pulse rounded-md bg-muted"
              aria-label="Загрузка кампании"
            />
          ) : (
            <span className="flex flex-wrap items-center gap-2">
              {campaign?.name ?? "Кампания"}
              {status && (
                <Badge variant={status === "RUNNING" ? "default" : "secondary"}>
                  {STATUS_LABEL[status] ?? status}
                </Badge>
              )}
              {campaign?.archivedAt && <Badge variant="outline">Архив</Badge>}
            </span>
          )
        }
        description={
          campaign
            ? `Получателей: ${campaign.targetsCount ?? stats?.totalTargets ?? 0} · Шаблон: ${campaign.template?.name} · Страница: ${campaign.page?.name}`
            : campaignLoading
              ? "Загрузка кампании…"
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
                  onClick={() => requestAction("start")}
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
                onClick={() => requestAction("finish")}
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
            {canManage && campaign?.archivedAt && (
              <Button
                variant="outline"
                onClick={() => action.mutate("unarchive")}
                disabled={action.isPending}
              >
                <RotateCcw className="size-4" /> Вернуть из архива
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

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        <RingMetric
          label="Получателей"
          value={total}
          plain
          loading={statsLoading}
          caption="целей в кампании"
          description="Общее число получателей (целей) кампании"
        />
        <RingMetric
          label="Отправлено"
          value={stats?.sent}
          total={total}
          loading={statsLoading}
          caption={`из ${total} получателей`}
          description={`Письмо отправлено: ${stats?.sent ?? 0} из ${total} получателей`}
        />
        <RingMetric
          label="Открыли письмо"
          value={stats?.openedTargets}
          total={total}
          loading={statsLoading}
          caption={`из ${total} получателей`}
          extra={
            stats && stats.opened !== (stats.openedTargets ?? 0)
              ? `событий: ${stats.opened}`
              : undefined
          }
          description={`Уникальных целей с открытием: ${stats?.openedTargets ?? 0} из ${total} получателей. Всего событий открытия (с повторами): ${stats?.opened ?? 0}`}
        />
        <RingMetric
          label="Перешли по ссылке"
          value={stats?.clickedTargets}
          total={total}
          tone="warning"
          loading={statsLoading}
          caption={`из ${total} получателей`}
          extra={
            stats && stats.clicked !== (stats.clickedTargets ?? 0)
              ? `событий: ${stats.clicked}`
              : undefined
          }
          description={`Уникальных целей с переходом по ссылке: ${stats?.clickedTargets ?? 0} из ${total} получателей. Всего событий перехода (с повторами): ${stats?.clicked ?? 0}`}
        />
        <RingMetric
          label="Ввели данные"
          value={stats?.submittedTargets}
          total={total}
          tone="danger"
          loading={statsLoading}
          caption={`из ${total} получателей`}
          extra={
            stats && stats.submitted !== (stats.submittedTargets ?? 0)
              ? `отправок: ${stats.submitted}`
              : undefined
          }
          description={`Уникальных целей, введших данные: ${stats?.submittedTargets ?? 0} из ${total} получателей. Всего отправок формы (с повторами): ${stats?.submitted ?? 0}`}
        />
        <RingMetric
          label="Сообщили о фишинге"
          value={stats?.reportedPhishingTargets}
          total={total}
          tone="success"
          loading={statsLoading}
          caption={`из ${total} получателей`}
          extra={
            stats &&
            stats.reportedPhishing !== (stats.reportedPhishingTargets ?? 0)
              ? `сообщений: ${stats.reportedPhishing}`
              : undefined
          }
          description={`Уникальных целей, сообщивших о фишинге: ${stats?.reportedPhishingTargets ?? 0} из ${total} получателей. Всего сообщений (с повторами): ${stats?.reportedPhishing ?? 0}`}
        />
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          title="Выгружает всех получателей кампании с действиями (CSV)"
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
          title="Выгружает все события кампании (CSV)"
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

      <CampaignAnalyticsSection
        campaignId={id ?? ""}
        analytics={analytics}
        loading={analyticsLoading}
        onShowAllCaught={() => {
          // Карточка «Попавшиеся» показывает введших данные (FORM_SUBMITTED) —
          // ведём в то же самое множество, а не в более широкий «клик или форма».
          setOnlySubmitted(true);
          setOnlyCaught(false);
          setTargetPage(1);
          document
            .getElementById("campaign-participants-card")
            ?.scrollIntoView({ behavior: "smooth", block: "start" });
        }}
      />

      <Card id="campaign-participants-card" className="scroll-mt-6">
        <CardHeader className="flex flex-col items-stretch gap-3">
          <div className="flex flex-col gap-1">
            <CardTitle className="text-base">Участники и активность</CardTitle>
            <CardDescription>
              Кто перешёл по ссылке и кто ввёл данные. Откройте ленту действий
              участника: время, гео, IP, введённые поля.
            </CardDescription>
          </div>
          <div className="flex w-full flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <div className="relative w-full sm:max-w-xs">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={targetSearch}
                onChange={(e) => setTargetSearch(e.target.value)}
                placeholder="Поиск по ФИО, email или подразделению"
                aria-label="Поиск по ФИО, email или подразделению"
                className="min-h-11 pl-9"
              />
            </div>
            <Button
              variant={onlySubmitted ? "default" : "outline"}
              size="sm"
              className="min-h-11 w-full shrink-0 sm:w-auto"
              aria-pressed={onlySubmitted}
              title="Показать только сотрудников, введших данные на странице"
              onClick={() => {
                const next = !onlySubmitted;
                setOnlySubmitted(next);
                if (next) setOnlyCaught(false);
                setTargetPage(1);
              }}
            >
              Ввели данные: {submittedTotal}
            </Button>
            <Button
              variant={onlyCaught ? "default" : "outline"}
              size="sm"
              className="min-h-11 w-full shrink-0 sm:w-auto"
              aria-pressed={onlyCaught}
              title={
                onlyCaught
                  ? "Показаны сотрудники, которые перешли по ссылке или ввели данные. Нажмите, чтобы снять фильтр"
                  : "Показать сотрудников, которые перешли по ссылке или ввели данные"
              }
              onClick={() => {
                const next = !onlyCaught;
                setOnlyCaught(next);
                if (next) setOnlySubmitted(false);
                setTargetPage(1);
              }}
            >
              Клик или ввод данных: {caughtTotal}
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
                <TableHead title="Ручная проверка администратором — автоматическая проверка пароля не выполняется">
                  Проверка пароля
                </TableHead>
                <TableHead title="Дата отправки письма после завершения кампании">
                  Уведомление
                </TableHead>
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
                              t.activity?.sent ? (
                                <Badge
                                  variant="outline"
                                  className="font-normal text-muted-foreground"
                                  title="Письмо доставлено, но открытий не зафиксировано"
                                >
                                  Не открыл письмо
                                </Badge>
                              ) : (
                                <span
                                  className="text-xs text-muted-foreground"
                                  title="Письмо этому получателю ещё не отправлено"
                                >
                                  Не отправлено
                                </span>
                              )
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              t.reviewStatus === "ACTIVE"
                                ? "destructive"
                                : t.reviewStatus === "INACTIVE"
                                  ? "outline"
                                  : "secondary"
                            }
                            title={
                              REVIEW_STATUS_HINT[
                                t.reviewStatus ?? "UNREVIEWED"
                              ] ?? ""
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
                          {t.notifiedAt ? (
                            new Date(t.notifiedAt).toLocaleString("ru-RU")
                          ) : (
                            <span title="Уведомление после кампании ещё не отправлялось">
                              —
                            </span>
                          )}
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
                          : onlySubmitted
                            ? "Пока никто не ввёл данные"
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

      <Card>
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
            onClick={() => setDispatchView(dispatchVisible ? "closed" : "open")}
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
                    onClick={() => {
                      const count = selectedDispatchIds.size;
                      if (
                        count > 0 &&
                        confirm(
                          `Повторить отправку для выбранных доставок (${count})?`,
                        )
                      ) {
                        batchRetry.mutate([...selectedDispatchIds]);
                      }
                    }}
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
                    title="За один проход ставится в очередь до 500 доставок"
                    onClick={() => {
                      if (
                        confirm(
                          "Повторно поставить в очередь неудачные и неопределённые письма кампании (до 500 за проход)?",
                        )
                      ) {
                        batchRetry.mutate([]);
                      }
                    }}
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
                    const attempts: any[] = Array.isArray(d.attempts)
                      ? d.attempts
                      : [];
                    const expanded = expandedDispatchId === d.id;
                    return (
                      <Fragment key={d.id}>
                        <TableRow>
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
                          <TableCell
                            className="max-w-[200px] truncate text-sm"
                            title={d.target?.employee?.email ?? undefined}
                          >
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
                          <TableCell className="w-[170px] max-w-[170px] whitespace-normal">
                            <span className="tabular-nums">
                              {d.attemptCount}
                            </span>
                            {lastAttempt && (
                              <span
                                className="mt-0.5 line-clamp-2 block text-[11px] leading-snug break-words text-muted-foreground"
                                title={`${ATTEMPT_OUTCOME_LABEL[lastAttempt.outcome] ?? lastAttempt.outcome}${lastAttempt.comment ? `: ${lastAttempt.comment}` : ""}`}
                              >
                                {ATTEMPT_OUTCOME_LABEL[lastAttempt.outcome] ??
                                  lastAttempt.outcome}
                                {lastAttempt.comment
                                  ? `: ${lastAttempt.comment}`
                                  : ""}
                              </span>
                            )}
                            {attempts.length > 0 && (
                              <button
                                type="button"
                                className="mt-0.5 block text-[11px] text-primary hover:underline"
                                aria-expanded={expanded}
                                onClick={() =>
                                  setExpandedDispatchId((prev) =>
                                    prev === d.id ? null : d.id,
                                  )
                                }
                              >
                                {expanded
                                  ? "Скрыть попытки"
                                  : `Попытки: ${attempts.length}`}
                              </button>
                            )}
                          </TableCell>
                          <TableCell
                            className="max-w-[200px] truncate text-xs text-muted-foreground"
                            title={d.lastError ?? undefined}
                          >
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
                                    className="px-2 text-xs"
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
                                    className="px-2 text-xs"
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
                        {expanded && (
                          <TableRow>
                            <TableCell
                              colSpan={7}
                              className="bg-muted/30 whitespace-normal"
                            >
                              <div className="flex flex-col gap-2 text-xs">
                                {d.lastError && (
                                  <div>
                                    <div className="font-medium text-destructive">
                                      Ошибка последней попытки
                                    </div>
                                    <div
                                      className="whitespace-pre-wrap break-words text-destructive/90"
                                      title={d.lastError}
                                    >
                                      {d.lastError}
                                    </div>
                                  </div>
                                )}
                                {attempts.length > 0 ? (
                                  <div>
                                    <div className="font-medium text-muted-foreground">
                                      История попыток (показаны последние{" "}
                                      {attempts.length}
                                      {typeof d.attemptCount === "number" &&
                                      d.attemptCount > attempts.length
                                        ? ` из ${d.attemptCount}`
                                        : ""}
                                      )
                                    </div>
                                    <ul className="mt-1 flex flex-col gap-1">
                                      {attempts.map((a: any, i: number) => (
                                        <li
                                          key={a.id ?? i}
                                          className="flex flex-col gap-0.5 rounded border bg-background px-2 py-1"
                                        >
                                          <div className="flex flex-wrap items-center gap-2">
                                            <span className="text-muted-foreground tabular-nums">
                                              {new Date(
                                                a.startedAt ?? a.createdAt,
                                              ).toLocaleString("ru-RU")}
                                            </span>
                                            <Badge
                                              variant="outline"
                                              title={a.outcome}
                                            >
                                              {ATTEMPT_OUTCOME_LABEL[
                                                a.outcome
                                              ] ?? a.outcome}
                                            </Badge>
                                            {a.finishedAt && (
                                              <span className="text-muted-foreground tabular-nums">
                                                завершена:{" "}
                                                {new Date(
                                                  a.finishedAt,
                                                ).toLocaleString("ru-RU")}
                                              </span>
                                            )}
                                          </div>
                                          {a.error && (
                                            <div
                                              className="whitespace-pre-wrap break-words text-destructive"
                                              title={a.error}
                                            >
                                              {a.error}
                                            </div>
                                          )}
                                          {a.comment && (
                                            <div
                                              className="whitespace-pre-wrap break-words text-muted-foreground"
                                              title={a.comment}
                                            >
                                              Комментарий: {a.comment}
                                            </div>
                                          )}
                                        </li>
                                      ))}
                                    </ul>
                                  </div>
                                ) : (
                                  <div className="text-muted-foreground">
                                    Попыток пока не было.
                                  </div>
                                )}
                                {!d.lastError && attempts.length === 0 && (
                                  <div className="text-muted-foreground">
                                    Дополнительных сведений нет.
                                  </div>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        )}
                      </Fragment>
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

      <Card>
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

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-2 pb-2">
          <CardTitle className="text-base">Действия после кампании</CardTitle>
          {canManage && status === "DRAFT" && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => openSettings()}
              disabled={saveSettings.isPending}
            >
              <Settings2 className="size-3.5" /> Изменить
            </Button>
          )}
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted-foreground">
                Обучение после формы (курс)
              </dt>
              <dd className="mt-0.5">{trainingCourseName ?? "Не назначен"}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">
                Внешний курс (URL)
              </dt>
              <dd className="mt-0.5 break-all">
                {campaign?.trainingCourseUrl ? (
                  /^https?:\/\//i.test(campaign.trainingCourseUrl) ? (
                    <a
                      href={campaign.trainingCourseUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary break-all hover:underline"
                    >
                      {campaign.trainingCourseUrl}
                    </a>
                  ) : (
                    campaign.trainingCourseUrl
                  )
                ) : (
                  <span className="text-muted-foreground">
                    Из общих настроек системы
                  </span>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">
                Шаблон страницы предупреждения
              </dt>
              <dd className="mt-0.5">
                {campaign?.warningTemplate?.name ?? "По умолчанию"}
              </dd>
            </div>
          </dl>
          <div>
            <div className="text-xs text-muted-foreground">
              Действия по событиям
            </div>
            {postActions.length > 0 ? (
              <ul className="mt-1 flex flex-col gap-1">
                {postActions.map((a, i) => {
                  const courseName =
                    a.type === "training"
                      ? a.courseId === campaign?.trainingCourseId
                        ? trainingCourseName
                        : courses?.find((c) => c.id === a.courseId)?.name
                      : undefined;
                  return (
                    <li key={i} className="flex items-start gap-2">
                      <span
                        aria-hidden="true"
                        className="mt-2 size-1.5 shrink-0 rounded-full bg-muted-foreground/50"
                      />
                      <span>{describePostAction(a, courseName)}</span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-1 text-xs text-muted-foreground">
                Дополнительные действия не заданы. Если не задано иного
                действия, после отправки формы открывается страница
                предупреждения по умолчанию.
              </p>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            Цепочки последующих кампаний
          </CardTitle>
          <CardDescription>
            Автоматическая дочерняя кампания по результатам этой кампании
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {canManage && canCreateFollowUp && (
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
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  size="sm"
                  onClick={() => createFollowUp.mutate()}
                  disabled={createFollowUp.isPending}
                >
                  <Plus className="size-4" /> Добавить правило
                </Button>
                {status === "RUNNING" && (
                  <span className="text-xs text-muted-foreground">
                    Кампания сейчас запущена: правило сохранится и будет
                    выполнено только после её завершения и наступления
                    указанного срока.
                  </span>
                )}
              </div>
            </div>
          )}
          {canManage && !canCreateFollowUp && (
            <p className="text-xs text-muted-foreground">
              Правила последующей кампании можно добавить для запущенной или
              завершённой кампании — сработают они только после завершения этой
              кампании и наступления задержки.
            </p>
          )}
          <div className="flex flex-col gap-2">
            {campaign?.followUps?.map((r: any) => (
              <div
                key={r.id}
                className="flex flex-wrap items-start justify-between gap-2 rounded-md border p-3 text-sm"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">
                      {AUDIENCE_LABEL[r.audience] ?? r.audience}
                    </span>
                    <span className="text-muted-foreground">
                      через {r.delayHours} ч ·{" "}
                      {r.autoStart ? "автозапуск" : "без автозапуска"}
                    </span>
                    <Badge
                      variant={
                        r.status === "FAILED" ? "destructive" : "outline"
                      }
                      title={r.status}
                    >
                      {FOLLOW_UP_STATUS_LABEL[r.status] ?? r.status}
                    </Badge>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
                    {r.runAt && (
                      <span>
                        Плановое время:{" "}
                        {new Date(r.runAt).toLocaleString("ru-RU")}
                      </span>
                    )}
                    {r.executedAt && (
                      <span>
                        Выполнено:{" "}
                        {new Date(r.executedAt).toLocaleString("ru-RU")}
                      </span>
                    )}
                  </div>
                  {r.lastError && (
                    <div
                      className="mt-1 text-xs break-words whitespace-pre-wrap text-destructive"
                      title={r.lastError}
                    >
                      {r.lastError}
                    </div>
                  )}
                  {r.createdCampaignId && (
                    <Link
                      to={`/campaigns/${r.createdCampaignId}`}
                      className="mt-1 inline-block text-primary hover:underline"
                    >
                      Открыть дочернюю кампанию →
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

      <Card>
        <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <CardTitle className="text-base">События кампании</CardTitle>
          <Select
            value={eventsTypeFilter}
            onValueChange={(v) => {
              setEventsTypeFilter(v ?? "ALL");
              setEventsPage(1);
            }}
          >
            <SelectTrigger
              className="w-full sm:w-[210px]"
              aria-label="Фильтр по типу события"
            >
              <SelectValue>
                {(v: string) =>
                  v === "ALL" ? "Все типы" : (EVENT_LABEL[v] ?? v)
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">Все типы</SelectItem>
              {Object.entries(EVENT_LABEL).map(([type, label]) => (
                <SelectItem key={type} value={type}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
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
                {eventsLoading ? (
                  <TableRow>
                    <TableCell
                      colSpan={7}
                      className="text-center text-muted-foreground"
                    >
                      Загрузка событий…
                    </TableCell>
                  </TableRow>
                ) : eventsError ? (
                  <TableRow>
                    <TableCell
                      colSpan={7}
                      className="text-center text-destructive"
                    >
                      {errorMessage(
                        eventsErrorValue,
                        "Не удалось загрузить события",
                      )}{" "}
                      <button
                        type="button"
                        className="underline"
                        onClick={() => void refetchEvents()}
                      >
                        Повторить
                      </button>
                    </TableCell>
                  </TableRow>
                ) : (
                  <>
                    {eventsItems.map((e) => {
                      const credentials = e.credentials ?? [];
                      return (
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
                          <TableCell
                            className="text-xs tabular-nums"
                            title={e.ipAddress ?? undefined}
                          >
                            {e.ipAddress
                              ? e.ipAddress.replace(/^::ffff:/, "")
                              : "—"}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {credentials.length > 0 ? (
                              <span
                                title={credentials
                                  .map((c) => c.fieldName)
                                  .join(", ")}
                              >
                                полей: {credentials.length}
                              </span>
                            ) : (
                              <span title="Значения формы не передавались">
                                —
                              </span>
                            )}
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
                      );
                    })}
                    {eventsItems.length === 0 && (
                      <TableRow>
                        <TableCell
                          colSpan={7}
                          className="text-center text-muted-foreground"
                        >
                          {eventsTypeFilter !== "ALL"
                            ? "Событий выбранного типа пока нет"
                            : "Событий пока нет"}
                        </TableCell>
                      </TableRow>
                    )}
                  </>
                )}
              </TableBody>
            </Table>
          </div>
          {eventsTotal > 0 && !eventsError && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="tabular-nums">
                Показаны {eventsStart}–{eventsEnd} из {eventsTotal}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={eventsPage <= 1 || eventsFetching}
                  onClick={() => setEventsPage((p) => Math.max(1, p - 1))}
                >
                  Назад
                </Button>
                <span className="tabular-nums">
                  Стр. {eventsPage} из {eventsTotalPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={
                    eventsPage * EVENTS_PAGE_SIZE >= eventsTotal ||
                    eventsFetching
                  }
                  onClick={() => setEventsPage((p) => p + 1)}
                >
                  Вперёд
                </Button>
              </div>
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

const TONE_STROKE: Record<"default" | "warning" | "success" | "danger", string> = {
  default: "#2563eb",
  warning: "#d97706",
  success: "#16a34a",
  danger: "#dc2626",
};

function RingMetric({
  label,
  value,
  total,
  tone = "default",
  plain = false,
  loading = false,
  caption,
  extra,
  description,
}: {
  label: string;
  value?: number;
  total?: number;
  tone?: "default" | "warning" | "success" | "danger";
  plain?: boolean;
  loading?: boolean;
  caption?: string;
  extra?: string;
  description?: string;
}) {
  if (loading) {
    return (
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium text-muted-foreground">
            {label}
          </CardTitle>
        </CardHeader>
        <CardContent className="flex items-center gap-4">
          <div
            className="size-16 shrink-0 animate-pulse rounded-full bg-muted/70"
            aria-hidden="true"
          />
          <div className="flex flex-1 flex-col gap-2">
            <div className="h-7 w-16 animate-pulse rounded bg-muted" />
            <div className="h-3 w-28 max-w-full animate-pulse rounded bg-muted" />
          </div>
        </CardContent>
      </Card>
    );
  }
  const v = value ?? 0;
  const t = total ?? 0;
  const pct = t > 0 ? Math.min(100, Math.max(0, Math.round((v / t) * 100))) : 0;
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
      <CardContent className="flex items-center gap-4" title={description}>
        {plain ? (
          <div
            className="flex size-16 shrink-0 items-center justify-center rounded-full border-4 border-muted bg-muted/40 text-muted-foreground"
            aria-hidden="true"
          >
            <Users className="size-6" />
          </div>
        ) : (
          <svg
            role="img"
            aria-label={`${label}: ${pct}% — ${v} из ${t}`}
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
              strokeLinecap={pct > 0 ? "round" : "butt"}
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
        <div className="flex min-w-0 flex-col" title={description}>
          <div className="text-2xl font-semibold tabular-nums">{v}</div>
          {caption && (
            <div className="text-xs text-muted-foreground">{caption}</div>
          )}
          {extra && (
            <div className="text-xs text-muted-foreground">{extra}</div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
