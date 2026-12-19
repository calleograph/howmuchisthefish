import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { maskIp } from '../events/events.service';

interface Cached<T> {
  expires: number;
  value: T;
}

const CACHE_TTL_MS = 30_000;
const STAGE_ORDER = [
  'course',
  'submitted',
  'clicked',
  'opened',
  'no_reaction',
] as const;

/**
 * Аналитика для дашбордов (ADR-0013): агрегация на бэкенде, фронт только
 * рисует. Кэш — in-memory TTL 30 c (Redis в стеке нет; при нескольких
 * инстансах каждый кэширует сам, данные только читаются).
 */
@Injectable()
export class AnalyticsService {
  private readonly cache = new Map<string, Cached<unknown>>();

  constructor(private readonly prisma: PrismaService) {}

  clearCache() {
    this.cache.clear();
  }

  private async cached<T>(key: string, loader: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key) as Cached<T> | undefined;
    if (hit && hit.expires > Date.now()) return hit.value;
    const value = await loader();
    this.cache.set(key, { expires: Date.now() + CACHE_TTL_MS, value });
    return value;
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

  async overview() {
    return this.cached('overview', async () => {
      const [campaigns, employees] = await Promise.all([
        this.prisma.campaign.count({ where: { deletedAt: null } }),
        this.prisma.employee.count({ where: { isActive: true } }),
      ]);
      const agg = await this.aggregate({});
      return {
        totals: { campaigns, employees, targets: agg.totalTargets },
        ...agg,
      };
    });
  }

  private async aggregate(scope: { campaignId?: string }) {
    const where = scope.campaignId
      ? { campaignId: scope.campaignId }
      : { campaign: { deletedAt: null } };
    const targets = await this.prisma.campaignTarget.findMany({
      where,
      include: {
        employee: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            department: true,
          },
        },
        events: {
          orderBy: { createdAt: 'asc' },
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

      const has = (type: string) => t.events.some((e) => e.type === type);
      const hasOpened = has('EMAIL_OPENED');
      const hasClicked = has('LINK_CLICKED');
      const submittedEvents = t.events.filter(
        (e) => e.type === 'FORM_SUBMITTED',
      );
      const submitted = submittedEvents.length > 0;
      const hasWarning = has('WARNING_VIEWED');
      const hasCourse = has('COURSE_VIEWED');
      const hasNotified = has('NOTIFICATION_SENT');

      if (has('EMAIL_SENT')) actionCounts.sent++;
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
      }
      if (hasWarning) actionCounts.warningViewed++;
      if (hasCourse) actionCounts.courseViewed++;
      if (has('REPORTED_PHISHING')) actionCounts.reportedPhishing++;
      if (hasNotified) actionCounts.notified++;
      if (submittedEvents.some((e) => e.credentials.length > 0))
        actionCounts.compromised++;

      // Взаимоисключающие стадии для круговой диаграммы (сумма = totalTargets).
      // Приоритет стадий: ввод данных важнее просмотра курса (тот, кто ввёл
      // данные и потом открыл курс, остаётся в категории «Ввели данные»;
      // «Прошли курс» — те, кто открыл обучение без ввода данных).
      const stage = submitted
        ? 'submitted'
        : hasCourse
          ? 'course'
          : hasClicked
            ? 'clicked'
            : hasOpened
              ? 'opened'
              : 'no_reaction';
      stageByTarget[stage]++;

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
    const departments = [...deptMap.values()]
      .map((d) => ({
        ...d,
        // Доля внутри подразделения (а не от всех участников кампании).
        rate: d.total > 0 ? Math.round((d.submitted / d.total) * 1000) / 10 : 0,
      }))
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
    const stages = [
      { key: 'course', label: 'Прошли курс', value: stageByTarget.course },
      {
        key: 'submitted',
        label: 'Ввели данные',
        value: stageByTarget.submitted,
      },
      {
        key: 'clicked',
        label: 'Перешли по ссылке',
        value: stageByTarget.clicked,
      },
      { key: 'opened', label: 'Открыли письмо', value: stageByTarget.opened },
      {
        key: 'no_reaction',
        label: 'Не отреагировали',
        value: stageByTarget.no_reaction,
      },
    ];
    compromised.sort(
      (a, b) =>
        new Date(b.submittedAt as Date).getTime() -
        new Date(a.submittedAt as Date).getTime(),
    );

    const hotDepartments = [...departments]
      .filter((d) => d.submitted > 0)
      .sort((a, b) => b.submitted - a.submitted || b.rate - a.rate)
      .slice(0, 5);
    const hotCities = [...cities]
      .filter((c) => c.compromised > 0 || c.events > 0)
      .slice(0, 5);

    return {
      totalTargets,
      actions: actionCounts,
      stages,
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
          label: 'Прошли обучение',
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
      hotSpots: { cities: hotCities, departments: hotDepartments },
    };
  }
}
