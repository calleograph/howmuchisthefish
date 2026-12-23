import { Prisma } from '@prisma/client';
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
interface TargetSummaryRow {
  id: string;
  campaignId: string;
  reviewStatus: string;
  empId: string | null;
  empEmail: string | null;
  empFirstName: string | null;
  empLastName: string | null;
  empDepartment: string | null;
  empIsActive: boolean | null;
  hasAny: boolean;
  hasSent: boolean;
  hasOpened: boolean;
  hasClicked: boolean;
  hasSubmitted: boolean;
  hasWarning: boolean;
  hasCourse: boolean;
  hasReported: boolean;
  hasNotified: boolean;
  firstSentAt: Date | null;
  firstClickAt: Date | null;
  firstReportAt: Date | null;
  lastIncidentAt: Date | null;
}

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
    const periodFrom = period?.from ?? null;
    const periodTo = period?.to ?? null;
    const periodActive = !!(periodFrom || periodTo);

    // Агрегируем в PostgreSQL, возвращая по одной компактной строке на цель и
    // агрегированные гео-группы — без выгрузки сотен тысяч событий в Node и без
    // IN-списков targetId (исключает и P2035 при >32 767 целей на периоде).
    const makeScope = () =>
      scope.campaignId
        ? Prisma.sql`t."campaignId" = ${scope.campaignId}`
        : Prisma.sql`c."deletedAt" IS NULL`;
    const makePeriod = () =>
      periodActive
        ? Prisma.sql`AND ${periodFrom ? Prisma.sql`ev."createdAt" >= ${periodFrom}` : Prisma.sql`TRUE`} AND ${periodTo ? Prisma.sql`ev."createdAt" <= ${periodTo}` : Prisma.sql`TRUE`}`
        : Prisma.empty;

    const rowsPromise = this.prisma.$queryRaw<TargetSummaryRow[]>`
      /* agg:targets */
      SELECT t.id, t."campaignId", t."reviewStatus",
        e.id AS "empId", e.email AS "empEmail", e."firstName" AS "empFirstName",
        e."lastName" AS "empLastName", e.department AS "empDepartment", e."isActive" AS "empIsActive",
        COALESCE(bool_or(ev.id IS NOT NULL), false) AS "hasAny",
        COALESCE(bool_or(ev.type = 'EMAIL_SENT'), false) AS "hasSent",
        COALESCE(bool_or(ev.type = 'EMAIL_OPENED'), false) AS "hasOpened",
        COALESCE(bool_or(ev.type = 'LINK_CLICKED'), false) AS "hasClicked",
        COALESCE(bool_or(ev.type = 'FORM_SUBMITTED'), false) AS "hasSubmitted",
        COALESCE(bool_or(ev.type = 'WARNING_VIEWED'), false) AS "hasWarning",
        COALESCE(bool_or(ev.type = 'COURSE_VIEWED'), false) AS "hasCourse",
        COALESCE(bool_or(ev.type = 'REPORTED_PHISHING'), false) AS "hasReported",
        COALESCE(bool_or(ev.type = 'NOTIFICATION_SENT'), false) AS "hasNotified",
        min(ev."createdAt") FILTER (WHERE ev.type = 'EMAIL_SENT') AS "firstSentAt",
        min(ev."createdAt") FILTER (WHERE ev.type = 'LINK_CLICKED') AS "firstClickAt",
        min(ev."createdAt") FILTER (WHERE ev.type = 'REPORTED_PHISHING') AS "firstReportAt",
        max(ev."createdAt") FILTER (WHERE ev.type IN ('LINK_CLICKED', 'FORM_SUBMITTED')) AS "lastIncidentAt"
      FROM "campaign_targets" t
      JOIN "campaigns" c ON c.id = t."campaignId"
      LEFT JOIN "employees" e ON e.id = t."employeeId"
      LEFT JOIN "campaign_events" ev ON ev."targetId" = t.id ${makePeriod()}
      WHERE ${makeScope()}
      GROUP BY t.id, e.id
    `;

    const geoPromise = this.prisma.$queryRaw<
      Array<{
        geoCountry: string | null;
        geoRegion: string | null;
        geoCity: string | null;
        geoLat: number | null;
        geoLon: number | null;
        geoInternal: boolean;
        n: number;
      }>
    >`
      /* agg:geo */
      SELECT ev."geoCountry", ev."geoRegion", ev."geoCity", ev."geoLat", ev."geoLon",
        ev."geoInternal", count(*)::int AS n
      FROM "campaign_events" ev
      JOIN "campaign_targets" t ON t.id = ev."targetId"
      JOIN "campaigns" c ON c.id = ev."campaignId"
      WHERE ${makeScope()} ${makePeriod()}
      GROUP BY 1, 2, 3, 4, 5, 6
    `;

    const firstSubmitPromise = this.prisma.$queryRaw<
      Array<{
        targetId: string;
        createdAt: Date;
        ipAddress: string | null;
        geoCountry: string | null;
        geoRegion: string | null;
        geoCity: string | null;
        geoLat: number | null;
        geoLon: number | null;
        geoInternal: boolean;
      }>
    >`
      /* agg:firstSubmit */
      SELECT DISTINCT ON (ev."targetId")
        ev."targetId" AS "targetId", ev."createdAt" AS "createdAt", ev."ipAddress" AS "ipAddress",
        ev."geoCountry", ev."geoRegion", ev."geoCity", ev."geoLat", ev."geoLon", ev."geoInternal"
      FROM "campaign_events" ev
      JOIN "campaign_targets" t ON t.id = ev."targetId"
      JOIN "campaigns" c ON c.id = ev."campaignId"
      WHERE ev.type = 'FORM_SUBMITTED' AND ${makeScope()} ${makePeriod()}
      ORDER BY ev."targetId", ev."createdAt" ASC, ev."id" ASC
    `;

    const credsPromise = this.prisma.$queryRaw<
      Array<{ id: string; fieldName: string; targetId: string }>
    >`
      /* agg:credentials */
      SELECT cc.id, cc."fieldName", ev."targetId" AS "targetId"
      FROM "captured_credentials" cc
      JOIN "campaign_events" ev ON ev.id = cc."eventId"
      JOIN "campaign_targets" t ON t.id = ev."targetId"
      JOIN "campaigns" c ON c.id = ev."campaignId"
      WHERE ev.type = 'FORM_SUBMITTED' AND ${makeScope()} ${makePeriod()}
      ORDER BY ev."targetId", ev."createdAt" ASC, ev."id" ASC, cc.id ASC
    `;

    const sentDatesPromise = extras
      ? this.prisma.$queryRaw<Array<{ createdAt: Date }>>`
          /* agg:sentDates */
          SELECT ev."createdAt" AS "createdAt"
          FROM "campaign_events" ev
          JOIN "campaign_targets" t ON t.id = ev."targetId"
          JOIN "campaigns" c ON c.id = ev."campaignId"
          WHERE ev.type = 'EMAIL_SENT' AND ${makeScope()} ${makePeriod()}
        `
      : Promise.resolve([] as Array<{ createdAt: Date }>);

    const [allRows, geoRows, firstSubmitRows, credRows, sentRows] =
      await Promise.all([
        rowsPromise,
        geoPromise,
        firstSubmitPromise,
        credsPromise,
        sentDatesPromise,
      ]);

    const targets = periodActive ? allRows.filter((r) => r.hasAny) : allRows;
    const firstSubmitByTarget = new Map(
      firstSubmitRows.map((r) => [r.targetId, r]),
    );
    const credsByTarget = new Map<
      string,
      Array<{ id: string; fieldName: string }>
    >();
    for (const c of credRows) {
      const arr = credsByTarget.get(c.targetId) ?? [];
      arr.push({ id: c.id, fieldName: c.fieldName });
      credsByTarget.set(c.targetId, arr);
    }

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

    // Гео-счётчики по агрегированным бакетам из SQL (n — точное число событий в группе).
    const hasGeoOf = (
      country: string | null,
      city: string | null,
      lat: number | null,
      lon: number | null,
    ) => country || city || (lat !== null && lon !== null);

    for (const g of geoRows) {
      const n = Number(g.n);
      const lat =
        g.geoLat !== null && g.geoLon !== null ? Number(g.geoLat) : null;
      const lon =
        g.geoLat !== null && g.geoLon !== null ? Number(g.geoLon) : null;
      if (g.geoInternal) {
        internalEvents += n;
        continue;
      }
      if (
        !hasGeoOf(
          g.geoCountry,
          g.geoCity,
          g.geoLat !== null ? Number(g.geoLat) : null,
          g.geoLon !== null ? Number(g.geoLon) : null,
        )
      ) {
        unlocatedEvents += n;
        continue;
      }
      locatedEvents += n;
      const country = g.geoCountry ?? 'Неизвестно';
      const city = g.geoCity ?? null;
      const key = [
        country,
        g.geoRegion ?? '',
        city ?? '',
        lat !== null ? lat.toFixed(2) : '',
        lon !== null ? lon.toFixed(2) : '',
      ].join('|');
      const entry = geoMap.get(key) ?? {
        country,
        region: g.geoRegion ?? null,
        city,
        lat,
        lon,
        events: 0,
        compromisedTargets: new Set<string>(),
      };
      entry.events += n;
      geoMap.set(key, entry);
      const cEntry = countryMap.get(country) ?? {
        country,
        events: 0,
        compromised: new Set<string>(),
      };
      cEntry.events += n;
      countryMap.set(country, cEntry);
    }

    // Привязка «попавшихся» к гео-бакетам — по первому событию отправки формы цели.
    for (const fs of firstSubmitRows) {
      if (fs.geoInternal) continue;
      const fsLat =
        fs.geoLat !== null && fs.geoLon !== null ? Number(fs.geoLat) : null;
      const fsLon =
        fs.geoLat !== null && fs.geoLon !== null ? Number(fs.geoLon) : null;
      if (
        !hasGeoOf(
          fs.geoCountry,
          fs.geoCity,
          fs.geoLat !== null ? Number(fs.geoLat) : null,
          fs.geoLon !== null ? Number(fs.geoLon) : null,
        )
      )
        continue;
      const country = fs.geoCountry ?? 'Неизвестно';
      const city = fs.geoCity ?? null;
      const key = [
        country,
        fs.geoRegion ?? '',
        city ?? '',
        fsLat !== null ? fsLat.toFixed(2) : '',
        fsLon !== null ? fsLon.toFixed(2) : '',
      ].join('|');
      geoMap.get(key)?.compromisedTargets.add(fs.targetId);
      countryMap.get(country)?.compromised.add(fs.targetId);
    }

    for (const r of targets) {
      const em = r.empId
        ? {
            id: r.empId,
            email: r.empEmail ?? '',
            firstName: r.empFirstName ?? '',
            lastName: r.empLastName ?? '',
            department: r.empDepartment,
            isActive: r.empIsActive,
          }
        : null;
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
      deptEmpIds.get(dept)!.add(em?.id ?? r.id);

      if (r.hasSent) actionCounts.sent++;
      if (r.hasOpened) {
        actionCounts.opened++;
        deptEntry.opened++;
      }
      if (r.hasClicked) {
        actionCounts.clicked++;
        deptEntry.clicked++;
      }
      if (r.hasSubmitted) {
        actionCounts.submitted++;
        deptEntry.submitted++;
        if (!deptSubEmpIds.has(dept)) deptSubEmpIds.set(dept, new Set());
        deptSubEmpIds.get(dept)!.add(em?.id ?? r.id);
      }
      if (r.hasWarning) actionCounts.warningViewed++;
      if (r.hasCourse) actionCounts.courseViewed++;
      if (r.hasReported) actionCounts.reportedPhishing++;
      if (r.hasNotified) actionCounts.notified++;
      const creds = credsByTarget.get(r.id) ?? [];
      if (r.hasSubmitted && creds.length > 0) actionCounts.compromised++;

      if (scope.campaignId || r.hasSent) {
        const stage = r.hasSubmitted
          ? 'submitted'
          : r.hasReported
            ? 'reported'
            : r.hasClicked
              ? 'clicked'
              : r.hasCourse
                ? 'course'
                : r.hasOpened
                  ? 'opened'
                  : 'no_reaction';
        stageByTarget[stage]++;
      }

      if (r.hasSubmitted) {
        const fs = firstSubmitByTarget.get(r.id);
        compromised.push({
          targetId: r.id,
          employeeId: em?.id ?? null,
          fullName: em ? `${em.firstName} ${em.lastName}`.trim() : '—',
          email: em?.email ?? null,
          department: dept,
          city: fs?.geoCity ?? null,
          region: fs?.geoRegion ?? null,
          country: fs?.geoCountry ?? null,
          internal: fs?.geoInternal ?? false,
          submittedAt: fs?.createdAt ?? null,
          ip: maskIp(fs?.ipAddress ?? null),
          reviewStatus: r.reviewStatus,
          credentials: creds,
        });
      }
    }

    const totalTargets = targets.length;
    const pct = (n: number) =>
      totalTargets > 0 ? Math.round((n / totalTargets) * 1000) / 10 : 0;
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
          rate: total > 0 ? Math.round((submitted / total) * 1000) / 10 : 0,
        };
      })
      .sort(
        (a, b) =>
          b.submitted - a.submitted ||
          b.total - a.total ||
          a.department.localeCompare(b.department),
      );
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
      .sort(
        (a, b) =>
          b.compromised - a.compromised ||
          b.events - a.events ||
          String(a.city ?? '').localeCompare(String(b.city ?? '')) ||
          String(a.country ?? '').localeCompare(String(b.country ?? '')),
      )
      .slice(0, 100);
    const countries = [...countryMap.values()]
      .map((c) => ({
        country: c.country,
        events: c.events,
        compromised: c.compromised.size,
      }))
      .sort(
        (a, b) =>
          b.compromised - a.compromised ||
          b.events - a.events ||
          a.country.localeCompare(b.country),
      );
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
          new Date(a.submittedAt as Date).getTime() ||
        String(a.targetId).localeCompare(String(b.targetId)),
    );
    const compromisedTotal = compromised.length;

    const hotDepartments = [...departments]
      .filter((d) => d.submitted > 0)
      .sort(
        (a, b) =>
          b.submitted - a.submitted ||
          b.rate - a.rate ||
          a.department.localeCompare(b.department),
      );
    const hotCities = [...cities]
      .filter((c) => c.compromised > 0 || c.events > 0)
      .slice(0, 5);

    const periodExtras: Partial<PeriodExtras> = extras
      ? this.computePeriodExtras(
          targets,
          sentRows.map((s) => new Date(s.createdAt)),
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
    targets: TargetSummaryRow[],
    sentDates: Date[],
    period: { from: Date | null; to: Date | null },
    activeEmployees: number,
  ): PeriodExtras {
    const DAY_MS = 86_400_000;
    const round1 = (n: number) => Math.round(n * 10) / 10;

    // Серия EMAIL_SENT: неделя (пн YYYY-MM-DD) для периодов ≤183 дней, иначе месяц.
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
      for (const d of sentDates) {
        const ts = d.getTime();
        if (minSent === null || ts < minSent) minSent = ts;
        if (maxSent === null || ts > maxSent) maxSent = ts;
      }
      if (minSent !== null && maxSent !== null) {
        const spanDays = Math.max(1, Math.ceil((maxSent - minSent) / DAY_MS));
        granularity = spanDays <= 183 ? 'week' : 'month';
      }
    }
    const buckets = new Map<string, number>();
    for (const d of sentDates) {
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
    const sentSeries = {
      granularity,
      points: [...buckets.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, sent]) => ({ period: key, sent })),
    };

    // Время реакции: от первого EMAIL_SENT цели до первого LINK_CLICKED/REPORTED_PHISHING.
    const clickDiffs: number[] = [];
    const reportDiffs: number[] = [];
    for (const t of targets) {
      if (!t.firstSentAt) continue;
      const sentAt = t.firstSentAt.getTime();
      if (t.firstClickAt && t.firstClickAt.getTime() >= sentAt) {
        clickDiffs.push((t.firstClickAt.getTime() - sentAt) / 60000);
      }
      if (t.firstReportAt && t.firstReportAt.getTime() >= sentAt) {
        reportDiffs.push((t.firstReportAt.getTime() - sentAt) / 60000);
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
      if (!t.empId || (!t.hasClicked && !t.hasSubmitted)) continue;
      if (!t.lastIncidentAt) continue;
      const campaignId = t.campaignId ?? '';
      const entry = offenderMap.get(t.empId) ?? {
        employeeId: t.empId,
        email: t.empEmail ?? null,
        fullName: `${t.empFirstName ?? ''} ${t.empLastName ?? ''}`.trim(),
        department: t.empDepartment ?? null,
        incidentKeys: new Set<string>(),
        campaigns: new Set<string>(),
        lastIncidentAt: -Infinity,
      };
      entry.incidentKeys.add(`${t.id}|${campaignId}`);
      if (campaignId) entry.campaigns.add(campaignId);
      const ts = t.lastIncidentAt.getTime();
      if (ts > entry.lastIncidentAt) entry.lastIncidentAt = ts;
      offenderMap.set(t.empId, entry);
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
            new Date(a.lastIncidentAt).getTime() ||
          a.employeeId.localeCompare(b.employeeId),
      );
    const repeatOffendersTotal = allRepeatOffenders.length;
    const repeatOffenders = allRepeatOffenders.slice(0, 100);

    // Покрытие — уникальные активные сотрудники с отправленным письмом.
    const sentEmpIds = new Set<string>();
    for (const t of targets) {
      if (!t.empId || t.empIsActive === false) continue;
      if (t.hasSent) sentEmpIds.add(t.empId);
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
