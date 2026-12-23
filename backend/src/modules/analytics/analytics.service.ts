import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { maskIp } from '../events/events.service';

interface Cached<T> {
  expires: number;
  value: T;
}

interface PeriodExtras {
  sentSeries: {
    granularity: 'week' | 'month';
    points: Array<{ period: string; sent: number }>;
  };
  responseTime: {
    clickMedianMinutes: number | null;
    reportMedianMinutes: number | null;
    clickSamples: number;
    reportSamples: number;
  };
  repeatOffenders: Array<{
    employeeId: string;
    email: string | null;
    fullName: string;
    department: string | null;
    incidents: number;
    campaigns: number;
    lastIncidentAt: string;
  }>;
  repeatOffendersTotal: number;
  coverage: { sentTargets: number; activeEmployees: number; percent: number };
}

const CACHE_TTL_MS = 30_000;
const CACHE_MAX_ENTRIES = 200;
const STAGE_ORDER = [
  'submitted',
  'reported',
  'clicked',
  'course',
  'opened',
  'no_reaction',
] as const;
const STAGE_LABELS: Record<(typeof STAGE_ORDER)[number], string> = {
  submitted: 'Ввели данные',
  reported: 'Сообщили о фишинге',
  clicked: 'Перешли по ссылке',
  course: 'Открыли обучение',
  opened: 'Открыли письмо',
  no_reaction: 'Не отреагировали',
};

/**
 * Аналитика для дашбордов (ADR-0013): агрегация на бэкенде, фронт только
 * рисует. Кэш — in-memory TTL 30 c (Redis в стеке нет; при нескольких
 * инстансах каждый кэширует сам, данные только читаются).
 */
@Injectable()
export class AnalyticsService {
  private readonly cache = new Map<string, Cached<unknown>>();
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(private readonly prisma: PrismaService) {}

  clearCache() {
    this.cache.clear();
    this.inFlight.clear();
  }

  private async cached<T>(key: string, loader: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const hit = this.cache.get(key) as Cached<T> | undefined;
    if (hit && hit.expires > now) return hit.value;
    if (hit) this.cache.delete(key);
    const pending = this.inFlight.get(key);
    if (pending) return pending as Promise<T>;
    const promise = (async () => {
      try {
        // Явный yield, чтобы promise попал в inFlight до вызова loader.
        const value = await Promise.resolve().then(loader);
        const insertNow = Date.now();
        for (const [k, entry] of this.cache) {
          if (entry.expires <= insertNow) this.cache.delete(k);
        }
        this.cache.delete(key);
        if (this.cache.size >= CACHE_MAX_ENTRIES) {
          const oldestKey = this.cache.keys().next().value;
          if (oldestKey !== undefined) this.cache.delete(oldestKey);
        }
        this.cache.set(key, {
          expires: insertNow + CACHE_TTL_MS,
          value,
        });
        return value;
      } finally {
        if (this.inFlight.get(key) === promise) this.inFlight.delete(key);
      }
    })();
    this.inFlight.set(key, promise);
    return promise;
  }

  async campaignDashboard(campaignId: string) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, deletedAt: null },
      select: {
        id: true,
        name: true,
        status: true,
        postCampaignNotify: true,
        postCampaignAudience: true,
        notificationsSentAt: true,
        trainingCourseUrl: true,
      },
    });
    if (!campaign) throw new NotFoundException('Кампания не найдена');
    return this.cached(`campaign:${campaignId}`, async () => {
      const agg = await this.aggregate({ campaignId });
      return { campaign, ...agg };
    });
  }

  async overview(from: Date | null = null, to: Date | null = null) {
    const cacheKey = `overview:${from ? from.toISOString() : ''}:${to ? to.toISOString() : ''}`;
    return this.cached(cacheKey, async () => {
      const [campaigns, employees] = await Promise.all([
        this.prisma.campaign.count({ where: { deletedAt: null } }),
        this.prisma.employee.count({ where: { isActive: true } }),
      ]);
      const agg = await this.aggregate(
        {},
        { from, to },
        { activeEmployees: employees },
      );
      return {
        totals: { campaigns, employees, targets: agg.totalTargets },
        ...agg,
        period: {
          from: from ? from.toISOString() : null,
          to: to ? to.toISOString() : null,
        },
      };
    });
  }

  private async aggregate(
    scope: { campaignId?: string },
    period?: { from?: Date | null; to?: Date | null },
    extras?: { activeEmployees: number },
  ) {
    const where = scope.campaignId
      ? { campaignId: scope.campaignId }
      : { campaign: { deletedAt: null } };
    const periodFrom = period?.from ?? null;
    const periodTo = period?.to ?? null;
    const periodActive = !!(periodFrom || periodTo);
    const periodWhere = periodActive
      ? {
          createdAt: {
            ...(periodFrom ? { gte: periodFrom } : {}),
            ...(periodTo ? { lte: periodTo } : {}),
          },
        }
      : undefined;
    const rawTargets = await this.prisma.campaignTarget.findMany({
      where,
      include: {
        employee: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            department: true,
            isActive: true,
          },
        },
        events: {
          ...(periodWhere ? { where: periodWhere } : {}),
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            type: true,
            createdAt: true,
            ipAddress: true,
            geoCountry: true,
            geoRegion: true,
            geoCity: true,
            geoLat: true,
            geoLon: true,
            geoInternal: true,
            credentials: { select: { id: true, fieldName: true } },
          },
        },
      },
    });
    const targets = periodActive
      ? rawTargets
          .map((t) => ({
            ...t,
            events: t.events.filter((ev) => {
              const ts = new Date(ev.createdAt).getTime();
              return (
                (!periodFrom || ts >= periodFrom.getTime()) &&
                (!periodTo || ts <= periodTo.getTime())
              );
            }),
          }))
          .filter((t) => t.events.length > 0)
      : rawTargets;

    const actionCounts = {
      sent: 0,
      opened: 0,
      clicked: 0,
      submitted: 0,
      warningViewed: 0,
      courseViewed: 0,
      reportedPhishing: 0,
      notified: 0,
      compromised: 0,
    };
    const stageByTarget: Record<string, number> = Object.fromEntries(
      STAGE_ORDER.map((s) => [s, 0]),
    );
    const deptMap = new Map<
      string,
      {
        department: string;
        total: number;
        submitted: number;
        clicked: number;
        opened: number;
      }
    >();
    const deptEmpIds = new Map<string, Set<string>>();
    const deptSubEmpIds = new Map<string, Set<string>>();
    const geoMap = new Map<
      string,
      {
        country: string | null;
        region: string | null;
        city: string | null;
        lat: number | null;
        lon: number | null;
        events: number;
        compromisedTargets: Set<string>;
      }
    >();
    const countryMap = new Map<
      string,
      { country: string; events: number; compromised: Set<string> }
    >();
    let internalEvents = 0;
    let locatedEvents = 0;
    let unlocatedEvents = 0;
    const compromised: Array<Record<string, unknown>> = [];

    for (const t of targets) {
      const em = t.employee;
      const dept = (em?.department ?? '').trim() || 'Не определено';
      const deptEntry = deptMap.get(dept) ?? {
        department: dept,
        total: 0,
        submitted: 0,
        clicked: 0,
        opened: 0,
      };
      deptEntry.total++;
      deptMap.set(dept, deptEntry);
      if (!deptEmpIds.has(dept)) deptEmpIds.set(dept, new Set());
      deptEmpIds.get(dept)!.add(em?.id ?? t.id);

      const has = (type: string) => t.events.some((e) => e.type === type);
      const hasOpened = has('EMAIL_OPENED');
      const hasClicked = has('LINK_CLICKED');
      const hasReported = has('REPORTED_PHISHING');
      const submittedEvents = t.events.filter(
        (e) => e.type === 'FORM_SUBMITTED',
      );
      const submitted = submittedEvents.length > 0;
      const hasWarning = has('WARNING_VIEWED');
      const hasCourse = has('COURSE_VIEWED');
      const hasNotified = has('NOTIFICATION_SENT');
      const hasSent = has('EMAIL_SENT');

      if (hasSent) actionCounts.sent++;
      if (hasOpened) {
        actionCounts.opened++;
        deptEntry.opened++;
      }
      if (hasClicked) {
        actionCounts.clicked++;
        deptEntry.clicked++;
      }
      if (submitted) {
        actionCounts.submitted++;
        deptEntry.submitted++;
        if (!deptSubEmpIds.has(dept)) deptSubEmpIds.set(dept, new Set());
        deptSubEmpIds.get(dept)!.add(em?.id ?? t.id);
      }
      if (hasWarning) actionCounts.warningViewed++;
      if (hasCourse) actionCounts.courseViewed++;
      if (hasReported) actionCounts.reportedPhishing++;
      if (hasNotified) actionCounts.notified++;
      if (submittedEvents.some((e) => e.credentials.length > 0))
        actionCounts.compromised++;

      // Взаимоисключающие стадии для круговой диаграммы (stagesTotal = сумма).
      // Приоритет: submitted > reported > clicked > course > opened >
      // no_reaction. В общем «Обзоре» без отправленного письма цель не
      // относится ни к одной стадии (черновики/запланированные кампании).
      if (scope.campaignId || hasSent) {
        const stage = submitted
          ? 'submitted'
          : hasReported
            ? 'reported'
            : hasClicked
              ? 'clicked'
              : hasCourse
                ? 'course'
                : hasOpened
                  ? 'opened'
                  : 'no_reaction';
        stageByTarget[stage]++;
      }

      // Гео по всем событиям цели (для карты и топов).
      const submittedEvent = submittedEvents[0];
      for (const ev of t.events) {
        if (ev.geoInternal) {
          internalEvents++;
          continue;
        }
        const hasGeo =
          ev.geoCountry ||
          ev.geoCity ||
          (ev.geoLat !== null && ev.geoLon !== null);
        if (!hasGeo) {
          unlocatedEvents++;
          continue;
        }
        locatedEvents++;
        const country = ev.geoCountry ?? 'Неизвестно';
        const city = ev.geoCity ?? null;
        const lat = ev.geoLat !== null && ev.geoLon !== null ? ev.geoLat : null;
        const lon = ev.geoLat !== null && ev.geoLon !== null ? ev.geoLon : null;
        const key = [
          country,
          ev.geoRegion ?? '',
          city ?? '',
          lat !== null ? lat.toFixed(2) : '',
          lon !== null ? lon.toFixed(2) : '',
        ].join('|');
        const entry = geoMap.get(key) ?? {
          country,
          region: ev.geoRegion ?? null,
          city,
          lat,
          lon,
          events: 0,
          compromisedTargets: new Set<string>(),
        };
        entry.events++;
        if (submittedEvent && submittedEvent.id === ev.id) {
          entry.compromisedTargets.add(t.id);
        }
        geoMap.set(key, entry);
        const cEntry = countryMap.get(country) ?? {
          country,
          events: 0,
          compromised: new Set<string>(),
        };
        cEntry.events++;
        if (submittedEvent && submittedEvent.id === ev.id) {
          cEntry.compromised.add(t.id);
        }
        countryMap.set(country, cEntry);
      }

      if (submitted) {
        const ev = submittedEvent!;
        const credentials = submittedEvents.flatMap((e) => e.credentials);
        compromised.push({
          targetId: t.id,
          employeeId: em?.id ?? null,
          fullName: em ? `${em.firstName} ${em.lastName}`.trim() : '—',
          email: em?.email ?? null,
          department: dept,
          city: ev.geoCity,
          region: ev.geoRegion,
          country: ev.geoCountry,
          internal: ev.geoInternal,
          submittedAt: ev.createdAt,
          ip: maskIp(ev.ipAddress),
          reviewStatus: t.reviewStatus,
          credentials,
        });
      }
    }

    const totalTargets = targets.length;
    const pct = (n: number) =>
      totalTargets > 0 ? Math.round((n / totalTargets) * 1000) / 10 : 0;
    // В дашборде одной кампании сотрудник встречается один раз (цель); в общем
    // «Обзоре» цели разных кампаний повторяют одного сотрудника — считаем
    // уникальных сотрудников подразделения, чтобы «N из M» не превышало штат.
    const uniqueDeptPeople = !scope.campaignId;
    const departments = [...deptMap.values()]
      .map((d) => {
        const total = uniqueDeptPeople
          ? (deptEmpIds.get(d.department)?.size ?? 0)
          : d.total;
        const submitted = uniqueDeptPeople
          ? (deptSubEmpIds.get(d.department)?.size ?? 0)
          : d.submitted;
        return {
          department: d.department,
          total,
          submitted,
          clicked: d.clicked,
          opened: d.opened,
          // Доля внутри подразделения (а не от всех участников кампании).
          rate: total > 0 ? Math.round((submitted / total) * 1000) / 10 : 0,
        };
      })
      .sort((a, b) => b.submitted - a.submitted || b.total - a.total);
    const cities = [...geoMap.values()]
      .map((g) => ({
        country: g.country,
        region: g.region,
        city: g.city,
        lat: g.lat,
        lon: g.lon,
        events: g.events,
        compromised: g.compromisedTargets.size,
      }))
      .sort((a, b) => b.compromised - a.compromised || b.events - a.events)
      .slice(0, 100);
    const countries = [...countryMap.values()]
      .map((c) => ({
        country: c.country,
        events: c.events,
        compromised: c.compromised.size,
      }))
      .sort((a, b) => b.compromised - a.compromised || b.events - a.events);
    const points = cities.filter((c) => c.lat !== null && c.lon !== null);
    const stages = STAGE_ORDER.map((key) => ({
      key,
      label: STAGE_LABELS[key],
      value: stageByTarget[key],
    }));
    const stagesTotal = stages.reduce((sum, s) => sum + s.value, 0);
    compromised.sort(
      (a, b) =>
        new Date(b.submittedAt as Date).getTime() -
        new Date(a.submittedAt as Date).getTime(),
    );
    const compromisedTotal = compromised.length;

    const hotDepartments = [...departments]
      .filter((d) => d.submitted > 0)
      .sort((a, b) => b.submitted - a.submitted || b.rate - a.rate);
    const hotCities = [...cities]
      .filter((c) => c.compromised > 0 || c.events > 0)
      .slice(0, 5);

    const periodExtras: Partial<PeriodExtras> = extras
      ? this.computePeriodExtras(
          targets,
          { from: periodFrom, to: periodTo },
          extras.activeEmployees,
        )
      : {};

    return {
      totalTargets,
      actions: actionCounts,
      stages,
      stagesTotal,
      funnel: [
        {
          stage: 'sent',
          label: 'Отправлено',
          count: actionCounts.sent,
          percent: pct(actionCounts.sent),
        },
        {
          stage: 'opened',
          label: 'Открыто',
          count: actionCounts.opened,
          percent: pct(actionCounts.opened),
        },
        {
          stage: 'clicked',
          label: 'Перешли по ссылке',
          count: actionCounts.clicked,
          percent: pct(actionCounts.clicked),
        },
        {
          stage: 'submitted',
          label: 'Ввели данные',
          count: actionCounts.submitted,
          percent: pct(actionCounts.submitted),
        },
        {
          stage: 'warning',
          label: 'Страница предупреждения',
          count: actionCounts.warningViewed,
          percent: pct(actionCounts.warningViewed),
        },
        {
          stage: 'course',
          label: 'Открыли обучение',
          count: actionCounts.courseViewed,
          percent: pct(actionCounts.courseViewed),
        },
        {
          stage: 'reported',
          label: 'Сообщили о фишинге',
          count: actionCounts.reportedPhishing,
          percent: pct(actionCounts.reportedPhishing),
        },
      ],
      departments,
      countries,
      cities,
      points,
      geoSummary: { internalEvents, locatedEvents, unlocatedEvents },
      compromised: compromised.slice(0, 200),
      compromisedTotal,
      hotSpots: { cities: hotCities, departments: hotDepartments },
      ...periodExtras,
    };
  }

  private computePeriodExtras(
    targets: Array<{
      id: string;
      campaignId?: string | null;
      employee?: {
        id?: string | null;
        email?: string | null;
        firstName?: string | null;
        lastName?: string | null;
        department?: string | null;
        isActive?: boolean | null;
      } | null;
      events: Array<{ type: string; createdAt: Date | string }>;
    }>,
    period: { from: Date | null; to: Date | null },
    activeEmployees: number,
  ): PeriodExtras {
    const DAY_MS = 86_400_000;
    const round1 = (n: number) => Math.round(n * 10) / 10;

    // Серия EMAIL_SENT: неделя (пн YYYY-MM-DD) для периодов ≤183 дней, иначе месяц.
    // В «Всё время» шаг определяем по фактическому разбросу дат отправки.
    let granularity: 'week' | 'month' = 'month';
    if (period.from && period.to) {
      const spanDays = Math.max(
        1,
        Math.ceil((period.to.getTime() - period.from.getTime()) / DAY_MS),
      );
      granularity = spanDays <= 183 ? 'week' : 'month';
    } else {
      let minSent: number | null = null;
      let maxSent: number | null = null;
      for (const t of targets) {
        for (const ev of t.events) {
          if (ev.type !== 'EMAIL_SENT') continue;
          const ts = new Date(ev.createdAt).getTime();
          if (minSent === null || ts < minSent) minSent = ts;
          if (maxSent === null || ts > maxSent) maxSent = ts;
        }
      }
      if (minSent !== null && maxSent !== null) {
        const spanDays = Math.max(1, Math.ceil((maxSent - minSent) / DAY_MS));
        granularity = spanDays <= 183 ? 'week' : 'month';
      }
    }
    const buckets = new Map<string, number>();
    for (const t of targets) {
      for (const ev of t.events) {
        if (ev.type !== 'EMAIL_SENT') continue;
        const d = new Date(ev.createdAt);
        let key: string;
        if (granularity === 'week') {
          const monday = new Date(
            Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
          );
          const offset = (monday.getUTCDay() + 6) % 7;
          monday.setUTCDate(monday.getUTCDate() - offset);
          key = monday.toISOString().slice(0, 10);
        } else {
          key = d.toISOString().slice(0, 7);
        }
        buckets.set(key, (buckets.get(key) ?? 0) + 1);
      }
    }
    const sentSeries = {
      granularity,
      points: [...buckets.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, sent]) => ({ period: key, sent })),
    };

    // Время реакции: от первого EMAIL_SENT цели до первого LINK_CLICKED/REPORTED_PHISHING.
    const firstTime = (
      events: Array<{ type: string; createdAt: Date | string }>,
      type: string,
    ): number | null => {
      let min: number | null = null;
      for (const ev of events) {
        if (ev.type !== type) continue;
        const ts = new Date(ev.createdAt).getTime();
        if (min === null || ts < min) min = ts;
      }
      return min;
    };
    const clickDiffs: number[] = [];
    const reportDiffs: number[] = [];
    for (const t of targets) {
      const sentAt = firstTime(t.events, 'EMAIL_SENT');
      if (sentAt === null) continue;
      const clickAt = firstTime(t.events, 'LINK_CLICKED');
      if (clickAt !== null && clickAt >= sentAt) {
        clickDiffs.push((clickAt - sentAt) / 60000);
      }
      const reportAt = firstTime(t.events, 'REPORTED_PHISHING');
      if (reportAt !== null && reportAt >= sentAt) {
        reportDiffs.push((reportAt - sentAt) / 60000);
      }
    }
    const median = (values: number[]): number | null => {
      if (values.length === 0) return null;
      const sorted = [...values].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const m =
        sorted.length % 2 === 1
          ? sorted[mid]
          : (sorted[mid - 1] + sorted[mid]) / 2;
      return round1(m);
    };
    const responseTime = {
      clickMedianMinutes: median(clickDiffs),
      reportMedianMinutes: median(reportDiffs),
      clickSamples: clickDiffs.length,
      reportSamples: reportDiffs.length,
    };

    // Повторные нарушители: инциденты (уникальная пара targetId|campaignId) в ≥2 кампаниях.
    const offenderMap = new Map<
      string,
      {
        employeeId: string;
        email: string | null;
        fullName: string;
        department: string | null;
        incidentKeys: Set<string>;
        campaigns: Set<string>;
        lastIncidentAt: number;
      }
    >();
    for (const t of targets) {
      const em = t.employee;
      if (!em?.id) continue;
      const incidentEvents = t.events.filter(
        (ev) => ev.type === 'LINK_CLICKED' || ev.type === 'FORM_SUBMITTED',
      );
      if (incidentEvents.length === 0) continue;
      const campaignId = t.campaignId ?? '';
      const entry = offenderMap.get(em.id) ?? {
        employeeId: em.id,
        email: em.email ?? null,
        fullName: `${em.firstName ?? ''} ${em.lastName ?? ''}`.trim(),
        department: em.department ?? null,
        incidentKeys: new Set<string>(),
        campaigns: new Set<string>(),
        lastIncidentAt: -Infinity,
      };
      entry.incidentKeys.add(`${t.id}|${campaignId}`);
      if (campaignId) entry.campaigns.add(campaignId);
      for (const ev of incidentEvents) {
        const ts = new Date(ev.createdAt).getTime();
        if (ts > entry.lastIncidentAt) entry.lastIncidentAt = ts;
      }
      offenderMap.set(em.id, entry);
    }
    const allRepeatOffenders = [...offenderMap.values()]
      .filter((o) => o.campaigns.size >= 2)
      .map((o) => ({
        employeeId: o.employeeId,
        email: o.email,
        fullName: o.fullName,
        department: o.department,
        incidents: o.incidentKeys.size,
        campaigns: o.campaigns.size,
        lastIncidentAt: new Date(o.lastIncidentAt).toISOString(),
      }))
      .sort(
        (a, b) =>
          b.incidents - a.incidents ||
          new Date(b.lastIncidentAt).getTime() -
            new Date(a.lastIncidentAt).getTime(),
      );
    const repeatOffendersTotal = allRepeatOffenders.length;
    const repeatOffenders = allRepeatOffenders.slice(0, 100);

    // Покрытие — доля активных сотрудников с отправленным письмом: один
    // сотрудник учитывается один раз, даже если цель есть в нескольких
    // кампаниях периода; деактивированные сотрудники не входят в обе части.
    const sentEmpIds = new Set<string>();
    for (const t of targets) {
      const emId = t.employee?.id;
      if (!emId || t.employee?.isActive === false) continue;
      if (t.events.some((ev) => ev.type === 'EMAIL_SENT')) sentEmpIds.add(emId);
    }
    const sentTargets = Math.min(activeEmployees, sentEmpIds.size);
    const coverage = {
      sentTargets,
      activeEmployees,
      percent:
        activeEmployees > 0 ? round1((sentTargets / activeEmployees) * 100) : 0,
    };

    return {
      sentSeries,
      responseTime,
      repeatOffenders,
      repeatOffendersTotal,
      coverage,
    };
  }
}
