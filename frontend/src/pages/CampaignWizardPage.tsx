import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, errorMessage } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/PageHeader";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { toast } from "sonner";

type TargetMode = "group" | "segment" | "random" | "audience" | "keep";
const DAY_LABELS: { value: number; label: string }[] = [
  { value: 1, label: "Пн" },
  { value: 2, label: "Вт" },
  { value: 3, label: "Ср" },
  { value: 4, label: "Чт" },
  { value: 5, label: "Пт" },
  { value: 6, label: "Сб" },
  { value: 7, label: "Вс" },
];
const SEGMENT_CONDITION_LABEL: Record<string, string> = {
  EMAIL_OPENED: "открыли письмо",
  LINK_CLICKED: "перешли по ссылке",
  FORM_SUBMITTED: "отправили форму",
  NOT_OPENED: "не открыли письмо",
};

interface NamedOption {
  id: string;
  name: string;
}

const STEPS = [
  { key: "basics", label: "Основная информация" },
  { key: "recipients", label: "Получатели" },
  { key: "template", label: "Почтовый шаблон" },
  { key: "page", label: "Страница для письма" },
  { key: "smtp", label: "SMTP-подключение" },
  { key: "schedule", label: "Расписание" },
  { key: "review", label: "Проверка и запуск" },
] as const;

/**
 * Полноэкранный мастер создания кампании — заменяет узкий модальный диалог
 * (задание §6: "вместо маленького сжатого окна сделай полноценный мастер
 * создания кампании", пошаговая навигация, отдельная страница шириной
 * 1000-1200px). Домен не отдельный шаг — он выбирается при редактировании
 * самой учебной страницы (PageEditorPage.tsx), здесь только отображается
 * как часть сводки на шаге "Учебная страница" для прозрачности.
 */
export default function CampaignWizardPage() {
  const { id } = useParams<{ id: string }>();
  const isEdit = !!id;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [stepIndex, setStepIndex] = useState(0);
  const [existingTargetsCount, setExistingTargetsCount] = useState(0);
  const [prefilled, setPrefilled] = useState(false);

  const [name, setName] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [pageId, setPageId] = useState("");
  const [smtpConfigId, setSmtpConfigId] = useState("");
  const [targetMode, setTargetMode] = useState<TargetMode>("group");
  const [groupId, setGroupId] = useState("");
  const [segmentCampaignId, setSegmentCampaignId] = useState("");
  const [segmentCondition, setSegmentCondition] = useState("LINK_CLICKED");
  const [randomCount, setRandomCount] = useState("10");
  const [randomGroupId, setRandomGroupId] = useState("");
  const [trainingCourseId, setTrainingCourseId] = useState("");
  const [trainingCourseUrl, setTrainingCourseUrl] = useState("");
  const [warningTemplateId, setWarningTemplateId] = useState("");
  const [postCampaignNotify, setPostCampaignNotify] = useState(true);
  const [postCampaignAudience, setPostCampaignAudience] = useState<
    "SUBMITTED" | "CLICKED"
  >("SUBMITTED");
  const [sendRateLimit, setSendRateLimit] = useState("10");
  const [scheduledAt, setScheduledAt] = useState("");
  const [testEmail, setTestEmail] = useState("");
  const [audienceMode, setAudienceMode] = useState<"selected" | "all">(
    "selected",
  );
  const [audienceGroups, setAudienceGroups] = useState<string[]>([]);
  const [excludedGroups, setExcludedGroups] = useState<string[]>([]);
  const [audiencePreview, setAudiencePreview] = useState<{
    counts: {
      base: number;
      included: number;
      excluded: number;
      blocked: number;
      final: number;
    };
    rows: { email: string; firstName: string; lastName: string }[];
  } | null>(null);
  const [windowEnabled, setWindowEnabled] = useState(false);
  const [windowDays, setWindowDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [windowFrom, setWindowFrom] = useState("09:00");
  const [windowTo, setWindowTo] = useState("18:00");
  const [windowTz, setWindowTz] = useState(
    Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Moscow",
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const dirtyRef = useRef(false);

  useEffect(() => {
    const root = containerRef.current;
    const markDirty = () => {
      dirtyRef.current = true;
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    root?.addEventListener("input", markDirty);
    root?.addEventListener("change", markDirty);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      root?.removeEventListener("input", markDirty);
      root?.removeEventListener("change", markDirty);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, []);

  function confirmLeave(): boolean {
    if (!dirtyRef.current) return true;
    const ok = window.confirm(
      "Выйти из мастера без сохранения? Несохранённые изменения будут потеряны.",
    );
    if (ok) dirtyRef.current = false;
    return ok;
  }

  const { data: existingCampaign } = useQuery({
    queryKey: ["campaigns", id],
    queryFn: () => api.get<any>(`/campaigns/${id}`).then((r) => r.data),
    enabled: isEdit,
  });

  // Предзаполнение формы редактирования один раз (не затирать правки при refetch).
  useEffect(() => {
    if (!isEdit || !existingCampaign || prefilled) return;
    const c = existingCampaign;
    setName(c.name ?? "");
    setTemplateId(c.templateId ?? "");
    setPageId(c.pageId ?? "");
    setSmtpConfigId(c.smtpConfigId ?? "");
    setTrainingCourseId(c.trainingCourseId ?? "");
    setTrainingCourseUrl(c.trainingCourseUrl ?? "");
    setWarningTemplateId(c.warningTemplateId ?? "");
    setPostCampaignNotify(c.postCampaignNotify ?? true);
    setPostCampaignAudience(
      c.postCampaignAudience === "CLICKED" ? "CLICKED" : "SUBMITTED",
    );
    setSendRateLimit(String(c.sendRateLimit ?? 10));
    setExistingTargetsCount(Array.isArray(c.targets) ? c.targets.length : 0);
    if (c.audience && typeof c.audience === "object") {
      setTargetMode("audience");
      setAudienceMode(c.audience.mode === "all" ? "all" : "selected");
      setAudienceGroups(
        Array.isArray(c.audience.includedGroupIds)
          ? c.audience.includedGroupIds
          : [],
      );
      setExcludedGroups(
        Array.isArray(c.audience.excludedGroupIds)
          ? c.audience.excludedGroupIds
          : [],
      );
    } else {
      setTargetMode("keep");
    }
    if (c.sendWindow && typeof c.sendWindow === "object") {
      setWindowEnabled(true);
      if (Array.isArray(c.sendWindow.days) && c.sendWindow.days.length > 0)
        setWindowDays(c.sendWindow.days);
      if (c.sendWindow.timeFrom) setWindowFrom(c.sendWindow.timeFrom);
      if (c.sendWindow.timeTo) setWindowTo(c.sendWindow.timeTo);
      if (c.sendWindow.timezone) setWindowTz(c.sendWindow.timezone);
    }
    setPrefilled(true);
  }, [isEdit, existingCampaign, prefilled]);

  const { data: campaigns } = useQuery({
    queryKey: ["campaigns"],
    queryFn: () =>
      api.get<{ id: string; name: string }[]>("/campaigns").then((r) => r.data),
  });
  const { data: templates } = useQuery({
    queryKey: ["templates"],
    queryFn: () => api.get<NamedOption[]>("/templates").then((r) => r.data),
  });
  const { data: pages } = useQuery({
    queryKey: ["pages"],
    queryFn: () =>
      api
        .get<(NamedOption & { slug: string; domainId: string | null })[]>(
          "/pages",
        )
        .then((r) => r.data),
  });
  const { data: smtps } = useQuery({
    queryKey: ["smtps"],
    queryFn: () => api.get<NamedOption[]>("/smtps").then((r) => r.data),
  });
  const { data: groups } = useQuery({
    queryKey: ["groups"],
    queryFn: () => api.get<NamedOption[]>("/groups").then((r) => r.data),
  });
  const { data: domains } = useQuery({
    queryKey: ["domains"],
    queryFn: () =>
      api
        .get<{ id: string; hostname: string }[]>("/domains")
        .then((r) => r.data),
  });
  const { data: trainingCourses } = useQuery({
    queryKey: ["training-courses"],
    queryFn: () =>
      api.get<NamedOption[]>("/training-courses").then((r) => r.data),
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

  const selectedPage = pages?.find((p) => p.id === pageId);
  const selectedPageDomain = selectedPage?.domainId
    ? domains?.find((d) => d.id === selectedPage.domainId)
    : null;

  const createMutation = useMutation({
    mutationFn: async () => {
      const payload: Record<string, unknown> = {
        name: name.trim(),
        templateId,
        pageId,
        smtpConfigId,
        sendRateLimit: sendRateLimit ? Number(sendRateLimit) : undefined,
        trainingCourseId: trainingCourseId || undefined,
        trainingCourseUrl: trainingCourseUrl.trim() || undefined,
        warningTemplateId: warningTemplateId || undefined,
        postCampaignNotify,
        postCampaignAudience,
      };
      if (!isEdit) {
        payload.postActions = trainingCourseId
          ? [{ trigger: "submit", type: "training" }]
          : undefined;
      }
      if (targetMode === "group") {
        payload.groupIds = groupId ? [groupId] : undefined;
      } else if (targetMode === "segment" && segmentCampaignId) {
        payload.segment = {
          sourceCampaignId: segmentCampaignId,
          condition: segmentCondition,
        };
      } else if (targetMode === "random" && randomCount) {
        payload.random = {
          count: Number(randomCount),
          groupId: randomGroupId || undefined,
        };
      } else if (targetMode === "audience") {
        payload.audience = {
          mode: audienceMode,
          includedGroupIds: audienceMode === "selected" ? audienceGroups : [],
          excludedGroupIds: excludedGroups,
        };
      }
      payload.sendWindow = windowEnabled
        ? {
            days: windowDays,
            timeFrom: windowFrom,
            timeTo: windowTo,
            timezone: windowTz,
          }
        : null;
      const res = isEdit
        ? await api.patch<{ id: string }>(`/campaigns/${id}`, payload)
        : await api.post<{ id: string }>("/campaigns", payload);
      const campaignId = isEdit ? id! : res.data.id;
      if (scheduledAt) {
        await api.post(`/campaigns/${campaignId}/schedule`, {
          scheduledAt: new Date(scheduledAt).toISOString(),
        });
      }
      return { ...res.data, id: campaignId };
    },
    onSuccess: (campaign) => {
      dirtyRef.current = false;
      queryClient.invalidateQueries({ queryKey: ["campaigns"] });
      queryClient.invalidateQueries({ queryKey: ["campaigns", id] });
      if (isEdit) {
        toast.success(
          scheduledAt
            ? "Изменения сохранены, кампания запланирована"
            : "Изменения сохранены",
        );
      } else {
        toast.success(
          scheduledAt ? "Кампания создана и запланирована" : "Кампания создана",
        );
      }
      navigate(`/campaigns/${campaign.id}`);
    },
    onError: (err) =>
      toast.error(
        errorMessage(
          err,
          isEdit
            ? "Не удалось сохранить кампанию"
            : "Не удалось создать кампанию",
        ),
      ),
  });

  const testSendMutation = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = { toAddress: testEmail.trim() };
      if (isEdit) body.campaignId = id;
      else {
        body.templateId = templateId;
        body.smtpConfigId = smtpConfigId;
        if (pageId) body.pageId = pageId;
      }
      return api
        .post<{ ok: boolean; attachments: number }>(
          "/campaigns/test/send",
          body,
        )
        .then((r) => r.data);
    },
    onSuccess: (res) => {
      toast.success(
        `Тестовое письмо отправлено${res.attachments ? ` (вложений: ${res.attachments})` : ""} — проверьте почту и ссылки`,
      );
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось отправить тестовое письмо")),
  });

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [stepIndex]);

  const previewMutation = useMutation({
    mutationFn: () =>
      api
        .post("/campaigns/audience/preview", {
          mode: audienceMode,
          includedGroupIds: audienceMode === "selected" ? audienceGroups : [],
          excludedGroupIds: excludedGroups,
        })
        .then((r) => r.data),
    onSuccess: (data) => setAudiencePreview(data),
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось рассчитать аудиторию")),
  });

  const toggleId = (list: string[], id: string, set: (v: string[]) => void) =>
    set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const step = STEPS[stepIndex];
  const randomCountNum = Number(randomCount);
  const canLeaveBasics = name.trim().length > 0;
  const canLeaveRecipients =
    targetMode === "keep" ||
    (targetMode === "group" && !!groupId) ||
    (targetMode === "segment" && !!segmentCampaignId) ||
    (targetMode === "random" &&
      randomCount.trim() !== "" &&
      Number.isInteger(randomCountNum) &&
      randomCountNum > 0) ||
    (targetMode === "audience" &&
      (audienceMode === "all" || audienceGroups.length > 0));
  const canLeaveTemplate = !!templateId;
  const canLeavePage = !!pageId;
  const canLeaveSmtp = !!smtpConfigId;
  const stepValid: Record<(typeof STEPS)[number]["key"], boolean> = {
    basics: canLeaveBasics,
    recipients: canLeaveRecipients,
    template: canLeaveTemplate,
    page: canLeavePage,
    smtp: canLeaveSmtp,
    schedule: true,
    review: true,
  };

  function goNext() {
    if (!stepValid[step.key]) {
      toast.error("Заполните обязательные поля перед продолжением");
      return;
    }
    setStepIndex((i) => Math.min(i + 1, STEPS.length - 1));
  }
  function goBack() {
    if (stepIndex === 0) {
      if (!confirmLeave()) return;
      navigate("/campaigns");
      return;
    }
    setStepIndex((i) => i - 1);
  }

  function submitCampaign() {
    const invalid = STEPS.find((s) => !stepValid[s.key]);
    if (invalid) {
      toast.error(
        `Проверьте шаг «${invalid.label}»: заполнены не все обязательные поля или указаны некорректные значения`,
      );
      setStepIndex(STEPS.findIndex((s) => s.key === invalid.key));
      return;
    }
    createMutation.mutate();
  }

  if (isEdit && existingCampaign && existingCampaign.status !== "DRAFT") {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader
          title="Редактирование недоступно"
          description={`Кампания «${existingCampaign.name}» уже не черновик (${existingCampaign.status}). Изменять можно только кампании в статусе черновика.`}
        />
        <div>
          <Button
            nativeButton={false}
            render={<Link to={`/campaigns/${id}`} />}
          >
            Открыть карточку кампании
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="flex flex-col gap-6">
      <div>
        {/* Та же ось и тот же паттерн возврата, что в карточке сотрудника:
            ссылка сверху, заголовок и остальное содержимое — от левого края
            страницы. */}
        <Link
          to="/campaigns"
          onClick={(e) => {
            if (!confirmLeave()) e.preventDefault();
          }}
          className="-mx-2 mb-1 inline-flex min-h-11 items-center gap-1 px-2 text-sm text-muted-foreground hover:underline"
        >
          <ArrowLeft className="size-3.5" />К кампаниям
        </Link>
        <PageHeader
          title={isEdit ? "Редактирование кампании" : "Новая кампания"}
          description={`Шаг ${stepIndex + 1} из ${STEPS.length}: ${step.label}`}
        />
      </div>

      {/* Индикатор шагов — кликабельны только уже пройденные, чтобы нельзя
          было перепрыгнуть вперёд мимо обязательных полей. Одна строка с
          горизонтальной прокруткой на узких экранах вместо одинокой
          7-й плашки на второй строке. */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {STEPS.map((s, i) => (
          <button
            key={s.key}
            type="button"
            disabled={i > stepIndex}
            aria-current={i === stepIndex ? "step" : undefined}
            onClick={() => i <= stepIndex && setStepIndex(i)}
            className={`flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-2 text-[13px] font-medium whitespace-nowrap transition-colors ${
              i === stepIndex
                ? "border-primary bg-primary text-primary-foreground"
                : i < stepIndex
                  ? "border-success/40 bg-success/10 text-success cursor-pointer"
                  : "border-border text-muted-foreground cursor-not-allowed opacity-50"
            }`}
          >
            {i < stepIndex ? (
              <Check className="size-3.5" />
            ) : (
              <span className="tabular-nums">{i + 1}</span>
            )}
            {s.label}
          </button>
        ))}
      </div>

      <Card>
        <CardContent className="flex flex-col gap-4">
          {step.key === "basics" && (
            <div className="flex flex-col gap-2">
              <Label htmlFor="wiz-name">Название кампании</Label>
              <Input
                id="wiz-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Например: Проверка парольной политики — ноябрь 2026"
              />
            </div>
          )}

          {step.key === "recipients" && (
            <Tabs
              value={targetMode}
              onValueChange={(v) => setTargetMode((v as TargetMode) ?? "group")}
            >
              <TabsList>
                {isEdit && (
                  <TabsTrigger value="keep">Оставить текущих</TabsTrigger>
                )}
                <TabsTrigger value="group">Группа</TabsTrigger>
                <TabsTrigger value="segment">
                  По результатам кампании
                </TabsTrigger>
                <TabsTrigger value="random">Случайная выборка</TabsTrigger>
                <TabsTrigger value="audience">
                  Расширенная аудитория
                </TabsTrigger>
              </TabsList>
              {isEdit && (
                <TabsContent value="keep">
                  <p className="text-sm text-muted-foreground">
                    Текущие получатели сохраняются без изменений (
                    {existingTargetsCount} чел.). Выберите другой режим, чтобы
                    пересобрать аудиторию.
                  </p>
                </TabsContent>
              )}
              <TabsContent value="group">
                <SelectField
                  label="Группа получателей"
                  value={groupId}
                  onChange={setGroupId}
                  options={groups}
                />
              </TabsContent>
              <TabsContent value="segment" className="flex flex-col gap-4">
                <p className="text-sm text-muted-foreground">
                  Таргетинг по результатам прошлой кампании — например,
                  повторное обучение тех, кто кликнул по ссылке в кампании X.
                </p>
                <SelectField
                  label="Кампания-источник"
                  value={segmentCampaignId}
                  onChange={setSegmentCampaignId}
                  options={campaigns}
                />
                <div className="flex flex-col gap-2">
                  <Label>Условие</Label>
                  <Select
                    value={segmentCondition}
                    onValueChange={(v) =>
                      setSegmentCondition(v ?? "LINK_CLICKED")
                    }
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Условие">
                        {(v: string) => SEGMENT_CONDITION_LABEL[v] ?? v}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(SEGMENT_CONDITION_LABEL).map(
                        ([value, text]) => (
                          <SelectItem key={value} value={value}>
                            {text}
                          </SelectItem>
                        ),
                      )}
                    </SelectContent>
                  </Select>
                </div>
              </TabsContent>
              <TabsContent value="random" className="flex flex-col gap-4">
                <p className="text-sm text-muted-foreground">
                  Безопасный пилотный запуск шаблона на небольшой случайной
                  подвыборке перед рассылкой всей компании.
                </p>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="random-count">Количество сотрудников</Label>
                  <Input
                    id="random-count"
                    type="number"
                    min={1}
                    value={randomCount}
                    onChange={(e) => setRandomCount(e.target.value)}
                  />
                </div>
                <SelectField
                  label="Ограничить группой (опционально)"
                  value={randomGroupId}
                  onChange={setRandomGroupId}
                  options={groups}
                />
              </TabsContent>
              <TabsContent value="audience" className="flex flex-col gap-4">
                <p className="text-sm text-muted-foreground">
                  Явные правила include/exclude: группы раскрываются с
                  потомками, чёрный список и неактивные сотрудники исключаются
                  автоматически. Получатели пересобираются на момент запуска.
                </p>
                <div className="flex flex-col gap-2">
                  <Label>Режим</Label>
                  <Select
                    value={audienceMode}
                    onValueChange={(v) =>
                      setAudienceMode((v as "selected" | "all") ?? "selected")
                    }
                  >
                    <SelectTrigger>
                      <SelectValue>
                        {(v: string) =>
                          v === "all"
                            ? "Все активные сотрудники"
                            : "Выбранные группы (include)"
                        }
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="selected">
                        Выбранные группы (include)
                      </SelectItem>
                      <SelectItem value="all">
                        Все активные сотрудники
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {audienceMode === "selected" && (
                  <div className="flex flex-col gap-2">
                    <Label>Включаемые группы</Label>
                    <div className="grid max-h-[180px] grid-cols-1 gap-1 overflow-y-auto rounded-md border p-2 sm:grid-cols-2">
                      {groups?.map((g) => (
                        <label
                          key={g.id}
                          className="flex items-center gap-2 text-sm"
                        >
                          <input
                            type="checkbox"
                            checked={audienceGroups.includes(g.id)}
                            onChange={() =>
                              toggleId(audienceGroups, g.id, setAudienceGroups)
                            }
                          />
                          {g.name}
                        </label>
                      ))}
                      {groups?.length === 0 && (
                        <span className="text-sm text-muted-foreground">
                          Групп нет
                        </span>
                      )}
                    </div>
                  </div>
                )}
                <div className="flex flex-col gap-2">
                  <Label>Исключаемые группы</Label>
                  <div className="grid max-h-[160px] grid-cols-1 gap-1 overflow-y-auto rounded-md border p-2 sm:grid-cols-2">
                    {groups?.map((g) => (
                      <label
                        key={g.id}
                        className="flex items-center gap-2 text-sm"
                      >
                        <input
                          type="checkbox"
                          checked={excludedGroups.includes(g.id)}
                          onChange={() =>
                            toggleId(excludedGroups, g.id, setExcludedGroups)
                          }
                        />
                        {g.name}
                      </label>
                    ))}
                    {groups?.length === 0 && (
                      <span className="text-sm text-muted-foreground">
                        Групп нет
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => previewMutation.mutate()}
                    disabled={previewMutation.isPending}
                  >
                    {previewMutation.isPending
                      ? "Расчёт…"
                      : "Предпросмотр аудитории"}
                  </Button>
                  {audiencePreview && (
                    <span className="text-sm text-muted-foreground">
                      Итого: <b>{audiencePreview.counts.final}</b> из{" "}
                      {audiencePreview.counts.base} (исключено:{" "}
                      {audiencePreview.counts.excluded}, чёрный список:{" "}
                      {audiencePreview.counts.blocked})
                    </span>
                  )}
                </div>
                {audiencePreview && audiencePreview.rows.length > 0 && (
                  <div className="rounded-md border p-2 text-xs text-muted-foreground">
                    {audiencePreview.rows
                      .slice(0, 8)
                      .map((r) => `${r.lastName} ${r.firstName} <${r.email}>`)
                      .join("; ")}
                    {audiencePreview.rows.length > 8 ? " …" : ""}
                  </div>
                )}
              </TabsContent>
            </Tabs>
          )}

          {step.key === "template" && (
            <SelectField
              label="Почтовый шаблон"
              value={templateId}
              onChange={setTemplateId}
              options={templates}
            />
          )}

          {step.key === "page" && (
            <div className="flex flex-col gap-3">
              <SelectField
                label="Страница для письма"
                value={pageId}
                onChange={setPageId}
                options={pages}
              />
              {selectedPage && (
                <p className="text-sm text-muted-foreground">
                  Адрес: <code>/lp/{selectedPage.slug}</code>
                  {selectedPageDomain
                    ? ` — на домене ${selectedPageDomain.hostname}`
                    : " — на общем адресе системы"}
                </p>
              )}
              <div className="border-t pt-3">
                <SelectField
                  label="Обучающая страница после отправки формы (необязательно)"
                  value={trainingCourseId}
                  onChange={setTrainingCourseId}
                  options={trainingCourses}
                />
                <p className="mt-1 text-sm text-muted-foreground">
                  Post-action «Обучение»: сотрудник увидит разбор инцидента.
                  Если не выбирать обучение и не задавать другие post-actions,
                  после отправки формы сотрудник попадёт на страницу
                  предупреждения.
                </p>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="wiz-course-url">
                  Ссылка на курс обучения (необязательно)
                </Label>
                <Input
                  id="wiz-course-url"
                  value={trainingCourseUrl}
                  onChange={(e) => setTrainingCourseUrl(e.target.value)}
                  placeholder="https://lms.company.com/course/phishing-101"
                />
                <p className="text-sm text-muted-foreground">
                  Переопределяет глобальную ссылку из настроек для страницы
                  предупреждения и письма после кампании.
                </p>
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
                          : (warningTemplates?.find((t) => t.id === v)?.name ??
                            "По умолчанию")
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
            </div>
          )}

          {step.key === "smtp" && (
            <div className="flex flex-col gap-4">
              <SelectField
                label="SMTP-подключение"
                value={smtpConfigId}
                onChange={setSmtpConfigId}
                options={smtps}
              />
              <div className="flex flex-col gap-2">
                <Label htmlFor="send-rate">
                  Скорость отправки (писем в минуту)
                </Label>
                <Input
                  id="send-rate"
                  type="number"
                  min={1}
                  value={sendRateLimit}
                  onChange={(e) => setSendRateLimit(e.target.value)}
                />
                <p className="text-sm text-muted-foreground">
                  Письма рассылаются равномерно с этой скоростью, не все разом —
                  так SMTP-релей не получает всплеск нагрузки.
                </p>
              </div>
            </div>
          )}

          {step.key === "schedule" && (
            <div className="flex flex-col gap-2">
              <Label htmlFor="scheduled-at">
                Запланировать запуск на (необязательно)
              </Label>
              <Input
                id="scheduled-at"
                type="datetime-local"
                value={scheduledAt}
                onChange={(e) => setScheduledAt(e.target.value)}
              />
              <p className="text-sm text-muted-foreground">
                Оставьте пустым, чтобы сохранить кампанию как черновик и
                запустить её вручную позже.
              </p>
              <div className="mt-3 flex flex-col gap-3 rounded-md border p-3">
                <label className="flex items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={windowEnabled}
                    onChange={(e) => setWindowEnabled(e.target.checked)}
                  />
                  Ограничить окно рассылки (дни недели и время)
                </label>
                {windowEnabled && (
                  <>
                    <div className="flex flex-wrap gap-3">
                      {DAY_LABELS.map((d) => (
                        <label
                          key={d.value}
                          className="flex items-center gap-1 text-sm"
                        >
                          <input
                            type="checkbox"
                            checked={windowDays.includes(d.value)}
                            onChange={() =>
                              setWindowDays((prev) =>
                                prev.includes(d.value)
                                  ? prev.filter((x) => x !== d.value)
                                  : [...prev, d.value].sort((a, b) => a - b),
                              )
                            }
                          />
                          {d.label}
                        </label>
                      ))}
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div className="flex flex-col gap-1">
                        <Label htmlFor="win-from">С, местное время</Label>
                        <Input
                          id="win-from"
                          type="time"
                          value={windowFrom}
                          onChange={(e) => setWindowFrom(e.target.value)}
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <Label htmlFor="win-to">По, местное время</Label>
                        <Input
                          id="win-to"
                          type="time"
                          value={windowTo}
                          onChange={(e) => setWindowTo(e.target.value)}
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <Label htmlFor="win-tz">Часовой пояс (IANA)</Label>
                        <Input
                          id="win-tz"
                          value={windowTz}
                          onChange={(e) => setWindowTz(e.target.value)}
                        />
                      </div>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Письма вне окна переносятся на ближайшее разрешённое
                      время; скорость — не выше sendRateLimit и лимита
                      SMTP-профиля.
                    </p>
                  </>
                )}
              </div>
              <div className="mt-3 flex flex-col gap-3 rounded-md border p-3">
                <label className="flex items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={postCampaignNotify}
                    onChange={(e) => setPostCampaignNotify(e.target.checked)}
                  />
                  Отправить письмо «вы попали на фишинг» после завершения
                  кампании
                </label>
                {postCampaignNotify && (
                  <div className="flex flex-col gap-2">
                    <Label>Кому отправлять</Label>
                    <Select
                      value={postCampaignAudience}
                      onValueChange={(v) =>
                        setPostCampaignAudience(
                          (v as "SUBMITTED" | "CLICKED") ?? "SUBMITTED",
                        )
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
              </div>
            </div>
          )}

          {step.key === "review" && (
            <div className="flex flex-col gap-3 text-sm">
              <SummaryRow label="Название" value={name} />
              <SummaryRow
                label="Получатели"
                value={
                  targetMode === "keep"
                    ? `Текущие получатели без изменений (${existingTargetsCount} чел.)`
                    : targetMode === "group"
                      ? `Группа: ${groups?.find((g) => g.id === groupId)?.name ?? "—"}`
                      : targetMode === "segment"
                        ? `Сегмент кампании «${campaigns?.find((c) => c.id === segmentCampaignId)?.name ?? "—"}» — ${SEGMENT_CONDITION_LABEL[segmentCondition]}`
                        : targetMode === "audience"
                          ? audienceMode === "all"
                            ? `Все активные сотрудники (исключено групп: ${excludedGroups.length})`
                            : `Групп включено: ${audienceGroups.length}, исключено: ${excludedGroups.length}`
                          : `Случайная выборка: ${randomCount} чел.${randomGroupId ? ` из группы ${groups?.find((g) => g.id === randomGroupId)?.name}` : ""}`
                }
              />
              <SummaryRow
                label="Почтовый шаблон"
                value={templates?.find((t) => t.id === templateId)?.name ?? "—"}
              />
              <SummaryRow
                label="Страница для письма"
                value={`${selectedPage?.name ?? "—"} (/lp/${selectedPage?.slug ?? ""}${selectedPageDomain ? `, домен ${selectedPageDomain.hostname}` : ""})`}
              />
              <SummaryRow
                label="SMTP"
                value={smtps?.find((s) => s.id === smtpConfigId)?.name ?? "—"}
              />
              <SummaryRow
                label="Обучение после формы"
                value={
                  trainingCourses?.find((c) => c.id === trainingCourseId)
                    ?.name ?? "—"
                }
              />
              <SummaryRow
                label="Ссылка на курс"
                value={trainingCourseUrl.trim() || "Из настроек системы"}
              />
              <SummaryRow
                label="Письмо после кампании"
                value={
                  postCampaignNotify
                    ? postCampaignAudience === "CLICKED"
                      ? "Да — введшие данные или перешедшие по ссылке"
                      : "Да — только введшие данные"
                    : "Нет"
                }
              />
              <SummaryRow
                label="Скорость отправки"
                value={`${sendRateLimit} писем/мин`}
              />
              <SummaryRow
                label="Расписание"
                value={
                  scheduledAt
                    ? new Date(scheduledAt).toLocaleString("ru-RU")
                    : "Черновик — запуск вручную"
                }
              />
              <SummaryRow
                label="Окно рассылки"
                value={
                  windowEnabled
                    ? `${windowDays.map((d) => DAY_LABELS.find((x) => x.value === d)?.label).join(", ")} ${windowFrom}–${windowTo} (${windowTz})`
                    : "Без ограничения"
                }
              />
              <div className="mt-2 flex flex-col gap-2 rounded-lg border p-3">
                <div className="font-medium">Проверочное письмо</div>
                <p className="text-xs text-muted-foreground">
                  Отправит письмо с текущим шаблоном, вложениями и тестовыми
                  ссылками. События сотрудникам не записываются.
                </p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    type="email"
                    value={testEmail}
                    onChange={(e) => setTestEmail(e.target.value)}
                    placeholder="you@example.org"
                    aria-label="Email для тестового письма"
                    className="min-h-11 sm:max-w-xs"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    onClick={() => testSendMutation.mutate()}
                    disabled={
                      !testEmail.trim() ||
                      !templateId ||
                      !smtpConfigId ||
                      testSendMutation.isPending
                    }
                  >
                    {testSendMutation.isPending
                      ? "Отправка…"
                      : "Отправить тестовое письмо"}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 border-t bg-background/95 py-3 backdrop-blur">
        <Button variant="outline" className="min-h-11" onClick={goBack}>
          <ArrowLeft className="size-4" />
          {stepIndex === 0 ? "Отмена" : "Назад"}
        </Button>
        {step.key === "review" ? (
          <Button
            className="min-h-11"
            onClick={submitCampaign}
            disabled={createMutation.isPending}
          >
            {createMutation.isPending
              ? isEdit
                ? "Сохранение…"
                : "Создание…"
              : isEdit
                ? "Сохранить изменения"
                : "Создать кампанию"}
          </Button>
        ) : (
          <Button className="min-h-11" onClick={goNext}>
            Далее
            <ArrowRight className="size-4" />
          </Button>
        )}
      </div>
    </div>
  );
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 border-b py-2 last:border-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right font-medium">{value}</span>
    </div>
  );
}

function SelectField({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options?: { id: string; name: string }[];
}) {
  return (
    <div className="flex flex-col gap-2">
      <Label>{label}</Label>
      <Select value={value} onValueChange={(v) => onChange(v ?? "")}>
        <SelectTrigger>
          <SelectValue placeholder="Выберите…">
            {(v: string) =>
              options?.find((o) => o.id === v)?.name ?? "Выберите…"
            }
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {options?.map((o) => (
            <SelectItem key={o.id} value={o.id}>
              {o.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
