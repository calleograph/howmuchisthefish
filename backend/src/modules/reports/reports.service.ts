import {
  Injectable,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { Principal, hasPermission } from '../auth/permissions';
import { once } from 'events';
import { maskIp } from '../events/events.service';
import { csvCell } from '../../common/csv';
import { parsePeriodQuery, PERIOD_DAY_MS } from '../../common/period';

const round1 = (n: number) => Math.round(n * 10) / 10;
const INCIDENT_TYPES = ['LINK_CLICKED', 'FORM_SUBMITTED'];
const USER_EVENT_TYPES = [
  'EMAIL_SENT',
  'EMAIL_OPENED',
  'LINK_CLICKED',
  'FORM_SUBMITTED',
  'REPORTED_PHISHING',
];
const GROUP_SORT_FIELDS = [
  'groupName',
  'activeMembers',
  'incidentTargets',
  'incidents',
  'rate',
  'delta',
  'share',
] as const;
const USER_SORT_FIELDS = [
  'fullName',
  'email',
  'department',
  'incidents',
  'delta',
  'share',
  'rate',
  'sent',
  'opened',
  'clicked',
  'submitted',
  'reportedPhishing',
] as const;
const USER_FILTER_FIELDS = [
  'sent',
  'opened',
  'clicked',
  'submitted',
  'reportedPhishing',
] as const;

export interface GroupStatsQuery {
  from?: string;
  to?: string;
  search?: string;
  sortBy?: string;
  sortDir?: string;
  page?: string | number;
  pageSize?: string | number;
  all?: string;
}

export interface UserStatsQuery extends GroupStatsQuery {
  filter?: string;
}

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Общая статистика по всем кампаниям (для главной панели). */
  async overview(from?: Date | null, to?: Date | null) {
    const eventWhere = this.eventPeriodWhere(from, to);
    const [
      totalCampaigns,
      totalEmployees,
      totalGroups,
      eventCounts,
      firstCampaign,
      compromisedTargets,
      submittedEmpRows,
    ] = await Promise.all([
      this.prisma.campaign.count({ where: { deletedAt: null } }),
      this.prisma.employee.count({ where: { isActive: true } }),
      this.prisma.group.count(),
      this.prisma.campaignEvent.groupBy({
        by: ['type'],
        _count: true,
        where: { ...(eventWhere ?? {}), campaign: { deletedAt: null } },
      }),
      // Первая когда-либо созданная кампания — честная нижняя граница для
      // дефолтного диапазона дашборда (см. timeline()): не показываем
      // пустой график из нулей за "текущий месяц", если все данные были
      // раньше. Найдено как UX-проблема у донора: жёсткий недефолт.
      this.prisma.campaign.findFirst({
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
      // "Скомпрометирован" = ввёл хотя бы одно значение формы на странице с
      // включённым захватом — считаем ЦЕЛЬ один раз, не количество событий
      // (сотрудник, подобравший 3 варианта пароля подряд, всё равно один
      // человек, не три инцидента). distinct по targetId через группировку.
      this.prisma.campaignTarget.count({
        where: {
          campaign: { deletedAt: null },
          events: {
            some: { ...(eventWhere ?? {}), credentials: { some: {} } },
          },
        },
      }),
      // Уникальные сотрудники, отправившие форму за период: то же множество
      // людей, что и в срезе user-stats с filter=submitted (без учёта того,
      // включён ли захват значений формы).
      this.prisma.$queryRaw<Array<{ count: number | bigint }>>(Prisma.sql`
        SELECT COUNT(DISTINCT t."employeeId")::int AS count
        FROM "campaign_events" ev
        JOIN "campaign_targets" t ON t."id" = ev."targetId"
        WHERE ev."type" = 'FORM_SUBMITTED'::"CampaignEventType"
          AND t."employeeId" IS NOT NULL
          ${this.liveCampaignSql()}
          ${from ? Prisma.sql`AND ev."createdAt" >= ${from}` : Prisma.empty}
          ${to ? Prisma.sql`AND ev."createdAt" <= ${to}` : Prisma.empty}
      `),
    ]);
    const byType: Record<string, number> = {};
    for (const row of eventCounts) byType[row.type] = row._count;

    return {
      totalCampaigns,
      totalEmployees,
      totalGroups,
      firstCampaignAt: firstCampaign?.createdAt ?? null,
      period: {
        from: from ? from.toISOString() : null,
        to: to ? to.toISOString() : null,
      },
      events: {
        sent: byType.EMAIL_SENT ?? 0,
        opened: byType.EMAIL_OPENED ?? 0,
        clicked: byType.LINK_CLICKED ?? 0,
        submitted: byType.FORM_SUBMITTED ?? 0,
        submittedEmployees: Number(submittedEmpRows?.[0]?.count ?? 0),
        reportedPhishing: byType.REPORTED_PHISHING ?? 0,
        // Честно НЕ "проверенная реальная компрометация" (как и просил
        // пользователь — на этапе отчёта не перепроверяем, реально ли пароль
        // совпадает с рабочим), а факт: сотрудник ввёл значение в форму с
        // включённым захватом. Терминология в UI — "ввели данные формы".
        compromised: compromisedTargets,
      },
    };
  }

  private eventPeriodWhere(from?: Date | null, to?: Date | null) {
    if (!from && !to) return undefined;
    const createdAt: Record<string, Date> = {};
    if (from) createdAt.gte = from;
    if (to) createdAt.lte = to;
    return { createdAt };
  }

  /** Срез по сотрудникам: сколько раз каждый "попался" на form_submitted по всем кампаниям. */
  async byEmployee(from?: Date | null, to?: Date | null) {
    const eventsWhere = this.eventPeriodWhere(from, to);
    const targets = await this.prisma.campaignTarget.findMany({
      where: { employeeId: { not: null } },
      include: {
        employee: true,
        events: {
          select: { type: true },
          ...(eventsWhere ? { where: eventsWhere } : {}),
        },
      },
    });

    const byEmployee = new Map<
      string,
      {
        employeeId: string;
        email: string;
        fullName: string;
        campaignsReceived: number;
        opened: number;
        clicked: number;
        submitted: number;
        reportedPhishing: number;
      }
    >();

    for (const target of targets) {
      if (!target.employee) continue;
      const key = target.employee.id;
      const entry = byEmployee.get(key) ?? {
        employeeId: key,
        email: target.employee.email,
        fullName: `${target.employee.firstName} ${target.employee.lastName}`,
        campaignsReceived: 0,
        opened: 0,
        clicked: 0,
        submitted: 0,
        reportedPhishing: 0,
      };
      entry.campaignsReceived++;
      for (const ev of target.events) {
        if (ev.type === 'EMAIL_OPENED') entry.opened++;
        if (ev.type === 'LINK_CLICKED') entry.clicked++;
        if (ev.type === 'FORM_SUBMITTED') entry.submitted++;
        if (ev.type === 'REPORTED_PHISHING') entry.reportedPhishing++;
      }
      byEmployee.set(key, entry);
    }
    return [...byEmployee.values()].sort((a, b) => b.submitted - a.submitted);
  }

  /**
   * Полная история конкретного сотрудника по всем кампаниям — для отчёта
   * руководителю: какие действия совершены/не совершены, точный IP/браузер
   * каждого события, количество УНИКАЛЬНЫХ вариантов введённого пароля
   * (по хешу, значения НЕ возвращаются — для них отдельный reveal-эндпоинт
   * с ADMIN-ролью и audit-логом, см. EventsController.reveal).
   */
  async employeeDetail(employeeId: string, actor?: Principal) {
    const canReveal = actor ? hasPermission(actor, 'secrets:reveal') : false;
    const employee = await this.prisma.employee.findUnique({
      where: { id: employeeId },
      include: { groups: { include: { group: true } } },
    });
    if (!employee) throw new NotFoundException('Сотрудник не найден');

    const targets = await this.prisma.campaignTarget.findMany({
      where: { employeeId, campaign: { deletedAt: null } },
      include: {
        campaign: { select: { id: true, name: true, status: true } },
        events: {
          orderBy: { createdAt: 'asc' },
          include: {
            credentials: {
              select: {
                id: true,
                fieldName: true,
                valueHash: true,
                createdAt: true,
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const campaigns = targets.map((target) => {
      const byType = new Map<string, (typeof target.events)[number]>();
      for (const ev of target.events) {
        // Первое событие каждого типа — момент, когда действие впервые
        // произошло (достаточно для "что совершил / когда", не нужен весь
        // поток кликов одного типа ради этого отчёта).
        if (!byType.has(ev.type)) byType.set(ev.type, ev);
      }

      const ALL_TYPES = [
        'EMAIL_SENT',
        'EMAIL_OPENED',
        'LINK_CLICKED',
        'FORM_SUBMITTED',
        'WARNING_VIEWED',
        'COURSE_VIEWED',
        'NOTIFICATION_SENT',
        'REPORTED_PHISHING',
      ];
      const actions = ALL_TYPES.map((type) => {
        const ev = byType.get(type);
        return {
          type,
          occurred: !!ev,
          at: ev?.createdAt ?? null,
          ipAddress: canReveal
            ? (ev?.ipAddress ?? null)
            : maskIp(ev?.ipAddress),
          ipMasked: maskIp(ev?.ipAddress),
          userAgent: ev?.userAgent ?? null,
          isSuspiciousAutomated: ev?.isSuspiciousAutomated ?? null,
          geo: ev
            ? {
                internal: ev.geoInternal,
                country: ev.geoCountry,
                region: ev.geoRegion,
                city: ev.geoCity,
                ...(canReveal ? { lat: ev.geoLat, lon: ev.geoLon } : {}),
              }
            : null,
        };
      });

      // Уникальные варианты пароля за ВСЕ submit этой кампании-цели (дедуп
      // по valueHash уже на уровне записи в БД для одного события — здесь
      // дополнительно дедуплицируем между разными событиями/полями тоже).
      // credentialId — id самой записи CapturedCredential, нужен для
      // однозначного reveal (один eventId может иметь несколько записей —
      // login и password это две разные credentials одного события).
      const uniqueCredentials = new Map<
        string,
        {
          fieldName: string;
          valueHash: string;
          firstSeenAt: Date;
          credentialId: string;
        }
      >();
      for (const ev of target.events) {
        for (const cred of ev.credentials) {
          if (!uniqueCredentials.has(cred.valueHash)) {
            uniqueCredentials.set(cred.valueHash, {
              fieldName: cred.fieldName,
              valueHash: cred.valueHash,
              firstSeenAt: cred.createdAt,
              credentialId: cred.id,
            });
          }
        }
      }

      return {
        targetId: target.id,
        campaignId: target.campaign.id,
        campaignName: target.campaign.name,
        campaignStatus: target.campaign.status,
        reviewStatus: target.reviewStatus,
        notifiedAt: target.notifiedAt,
        actions,
        capturedVariants: [...uniqueCredentials.values()],
      };
    });

    return {
      employeeId: employee.id,
      email: employee.email,
      firstName: employee.firstName,
      lastName: employee.lastName,
      fullName: `${employee.firstName} ${employee.lastName}`,
      department: employee.department,
      position: employee.position,
      isActive: employee.isActive,
      source: employee.source,
      sourceId: employee.sourceId,
      customFields: employee.customFields,
      tags: employee.tags,
      importedAt: employee.importedAt,
      updatedAt: employee.updatedAt,
      groups: employee.groups.map((g) => g.group.name),
      groupIds: employee.groups.map((g) => g.groupId),
      campaigns,
    };
  }

  /** Срез по группам — усреднённая "уязвимость" (доля попавшихся) по группе. */
  async byGroup(from?: Date | null, to?: Date | null) {
    const eventsWhere = this.eventPeriodWhere(from, to);
    const groups = await this.prisma.group.findMany({
      include: {
        members: {
          include: {
            employee: {
              include: {
                targets: {
                  include: {
                    events: {
                      select: { type: true },
                      ...(eventsWhere ? { where: eventsWhere } : {}),
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    return groups.map((group) => {
      let totalTargets = 0;
      let submitted = 0;
      for (const member of group.members) {
        for (const target of member.employee.targets) {
          totalTargets++;
          if (target.events.some((e) => e.type === 'FORM_SUBMITTED'))
            submitted++;
        }
      }
      return {
        groupId: group.id,
        groupName: group.name,
        memberCount: group.members.length,
        totalTargets,
        submitted,
        submissionRate:
          totalTargets > 0 ? Math.round((submitted / totalTargets) * 100) : 0,
      };
    });
  }

  /**
   * Временная динамика событий (по дням) — для графика на дашборде. Если
   * days не задан явно, диапазон начинается от первой когда-либо созданной
   * кампании (а не "последние 30 дней") — иначе на свежеустановленной
   * системе с данными, скажем, за прошлый месяц, график показал бы пустые
   * нули вместо реальной картины (найденная у донора UX-проблема: жёсткий
   * диапазон, не подстраивающийся под фактические данные, вводит в
   * заблуждение, что система "не работает").
   */
  async timeline(days?: number, from?: Date | null, to?: Date | null) {
    if (days !== undefined && (!Number.isFinite(days) || days <= 0)) {
      throw new BadRequestException('Параметр days должен быть положительным');
    }
    const periodWhere = this.eventPeriodWhere(from, to);
    if (!periodWhere) {
      if (days) {
        from = new Date(Date.now() - days * PERIOD_DAY_MS);
      } else {
        const firstCampaign = await this.prisma.campaign.findFirst({
          where: { deletedAt: null },
          orderBy: { createdAt: 'asc' },
          select: { createdAt: true },
        });
        from =
          firstCampaign?.createdAt ?? new Date(Date.now() - 30 * PERIOD_DAY_MS);
      }
    }
    const rows = await this.prisma.$queryRaw<
      Array<{
        date: string;
        sent: bigint;
        opened: bigint;
        clicked: bigint;
        submitted: bigint;
        reportedPhishing: bigint;
      }>
    >(Prisma.sql`
      SELECT
        to_char(ev."createdAt", 'YYYY-MM-DD') AS "date",
        COUNT(*) FILTER (WHERE ev."type" = 'EMAIL_SENT') AS "sent",
        COUNT(*) FILTER (WHERE ev."type" = 'EMAIL_OPENED') AS "opened",
        COUNT(*) FILTER (WHERE ev."type" = 'LINK_CLICKED') AS "clicked",
        COUNT(*) FILTER (WHERE ev."type" = 'FORM_SUBMITTED') AS "submitted",
        COUNT(*) FILTER (WHERE ev."type" = 'REPORTED_PHISHING') AS "reportedPhishing"
      FROM "campaign_events" ev
      WHERE ev."type" IN (${this.enumIn(USER_EVENT_TYPES)})
        ${this.liveCampaignSql()}
        ${this.periodSql(Prisma.raw('ev."createdAt"'), from, to)}
      GROUP BY 1
      ORDER BY 1 ASC
    `);

    if (rows.length === 0) return [];
    const mapped = rows.map((r) => ({
      date: r.date,
      sent: Number(r.sent ?? 0),
      opened: Number(r.opened ?? 0),
      clicked: Number(r.clicked ?? 0),
      submitted: Number(r.submitted ?? 0),
      reportedPhishing: Number(r.reportedPhishing ?? 0),
    }));

    // Дополняем пропущенные календарные интервалы нулями, чтобы график не
    // соединял соседние точки через многодневные паузы.
    const dayStart = (d: Date) =>
      Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const todayMs = dayStart(new Date());
    const endMs = Math.min(to ? dayStart(to) : todayMs, todayMs);
    let startMs: number | null = from ? dayStart(from) : null;
    if (startMs === null) {
      const firstRow = mapped.reduce<string | null>(
        (min, r) => (min === null || r.date < min ? r.date : min),
        null,
      );
      if (firstRow === null) return [];
      startMs = dayStart(new Date(`${firstRow}T00:00:00Z`));
    }
    if (startMs > endMs)
      return mapped.sort((a, b) => a.date.localeCompare(b.date));

    const spanDays = Math.round((endMs - startMs) / PERIOD_DAY_MS) + 1;
    const mondayKey = (dateStr: string) => {
      const d = new Date(`${dateStr}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
      return d.toISOString().slice(0, 10);
    };
    const empty = (date: string) => ({
      date,
      sent: 0,
      opened: 0,
      clicked: 0,
      submitted: 0,
      reportedPhishing: 0,
    });

    if (spanDays <= 400) {
      const byDate = new Map(mapped.map((r) => [r.date, r]));
      const result: Array<ReturnType<typeof empty>> = [];
      for (let i = 0; i < spanDays; i++) {
        const date = new Date(startMs + i * PERIOD_DAY_MS)
          .toISOString()
          .slice(0, 10);
        result.push(byDate.get(date) ?? empty(date));
      }
      return result;
    }

    const sums = new Map<string, ReturnType<typeof empty>>();
    for (const r of mapped) {
      const key = mondayKey(r.date);
      const entry = sums.get(key) ?? empty(key);
      entry.sent += r.sent;
      entry.opened += r.opened;
      entry.clicked += r.clicked;
      entry.submitted += r.submitted;
      entry.reportedPhishing += r.reportedPhishing;
      sums.set(key, entry);
    }
    const startMonday = dayStart(
      new Date(
        `${mondayKey(new Date(startMs).toISOString().slice(0, 10))}T00:00:00Z`,
      ),
    );
    const endMonday = dayStart(
      new Date(
        `${mondayKey(new Date(endMs).toISOString().slice(0, 10))}T00:00:00Z`,
      ),
    );
    const result: Array<ReturnType<typeof empty>> = [];
    for (let ms = startMonday; ms <= endMonday; ms += 7 * PERIOD_DAY_MS) {
      const date = new Date(ms).toISOString().slice(0, 10);
      result.push(sums.get(date) ?? empty(date));
    }
    return result;
  }

  /** Сравнение кампаний по ключевым метрикам. */
  async compareCampaigns(from?: Date | null, to?: Date | null) {
    const eventsWhere = this.eventPeriodWhere(from, to);
    const campaigns = await this.prisma.campaign.findMany({
      where: { deletedAt: null },
      select: {
        id: true,
        name: true,
        status: true,
        _count: { select: { targets: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
    if (campaigns.length === 0) return [];
    const ids = campaigns.map((c) => c.id);
    const grouped = await this.prisma.campaignEvent.groupBy({
      by: ['campaignId', 'type'],
      where: {
        campaignId: { in: ids },
        ...(eventsWhere ? { createdAt: eventsWhere.createdAt } : {}),
      },
      _count: { _all: true },
    });
    const countsByCampaign = new Map<string, Record<string, number>>();
    for (const row of grouped) {
      const entry = countsByCampaign.get(row.campaignId) ?? {};
      entry[row.type] = Number(row._count._all);
      countsByCampaign.set(row.campaignId, entry);
    }
    // Уникальные цели, отправившие форму (повторные FORM_SUBMITTED одной цели
    // не увеличивают долю и не дают >100%).
    const submitters = await this.prisma.campaignEvent.groupBy({
      by: ['campaignId', 'targetId'],
      where: {
        campaignId: { in: ids },
        type: 'FORM_SUBMITTED',
        ...(eventsWhere ? { createdAt: eventsWhere.createdAt } : {}),
      },
    });
    const submittersByCampaign = new Map<string, number>();
    for (const row of submitters) {
      submittersByCampaign.set(
        row.campaignId,
        (submittersByCampaign.get(row.campaignId) ?? 0) + 1,
      );
    }
    return campaigns.map((c) => {
      const byType = countsByCampaign.get(c.id) ?? {};
      const counts = {
        sent: byType.EMAIL_SENT ?? 0,
        opened: byType.EMAIL_OPENED ?? 0,
        clicked: byType.LINK_CLICKED ?? 0,
        submitted: byType.FORM_SUBMITTED ?? 0,
        reportedPhishing: byType.REPORTED_PHISHING ?? 0,
      };
      const submittingTargets = submittersByCampaign.get(c.id) ?? 0;
      return {
        campaignId: c.id,
        name: c.name,
        status: c.status,
        totalTargets: c._count.targets,
        ...counts,
        submissionRate:
          c._count.targets > 0
            ? Math.round((submittingTargets / c._count.targets) * 100)
            : 0,
      };
    });
  }

  private parsePaging(
    pageRaw?: string | number,
    pageSizeRaw?: string | number,
  ) {
    const pageNum =
      pageRaw === undefined || pageRaw === '' ? 1 : Number(pageRaw);
    const page =
      Number.isFinite(pageNum) && pageNum >= 1 ? Math.floor(pageNum) : 1;
    const sizeNum =
      pageSizeRaw === undefined || pageSizeRaw === ''
        ? 25
        : Number(pageSizeRaw);
    const pageSize =
      Number.isFinite(sizeNum) && sizeNum >= 1
        ? Math.min(200, Math.floor(sizeNum))
        : 25;
    return { page, pageSize };
  }

  private parseSort(
    sortByRaw: string | undefined,
    sortDirRaw: string | undefined,
    allowed: readonly string[],
    defaultSortBy: string,
  ) {
    const sortBy = sortByRaw?.trim() || defaultSortBy;
    if (!allowed.includes(sortBy)) {
      throw new BadRequestException(`Некорректный параметр sortBy: ${sortBy}`);
    }
    const sortDir = (sortDirRaw?.trim().toLowerCase() || 'desc') as
      'asc' | 'desc';
    if (sortDir !== 'asc' && sortDir !== 'desc') {
      throw new BadRequestException(
        `Некорректный параметр sortDir: ${sortDirRaw}`,
      );
    }
    return { sortBy, sortDir };
  }

  private periodSql(
    column: Prisma.Sql,
    from?: Date | null,
    to?: Date | null,
  ): Prisma.Sql {
    const parts: Prisma.Sql[] = [];
    if (from) parts.push(Prisma.sql`${column} >= ${from}`);
    if (to) parts.push(Prisma.sql`${column} <= ${to}`);
    return parts.length > 0
      ? Prisma.sql` AND ${Prisma.join(parts, ' AND ')}`
      : Prisma.empty;
  }

  /** Исключает события мягко удалённых кампаний — как список кампаний и /analytics/overview. */
  private liveCampaignSql(): Prisma.Sql {
    return Prisma.sql`AND EXISTS (SELECT 1 FROM "campaigns" c WHERE c."id" = ev."campaignId" AND c."deletedAt" IS NULL)`;
  }

  private enumIn(types: readonly string[]): Prisma.Sql {
    return Prisma.join(
      types.map((type) => Prisma.sql`${type}::"CampaignEventType"`),
      ', ',
    );
  }

  private resolvePeriod(q: GroupStatsQuery) {
    return q.all === '1' || q.all === 'true'
      ? parsePeriodQuery(undefined, undefined)
      : parsePeriodQuery(q.from, q.to, { defaultDays: 30 });
  }

  /** Срезы по группам с транзитивным включением подгрупп (V12-11). */
  async groupStats(q: GroupStatsQuery) {
    const period = this.resolvePeriod(q);
    const { page, pageSize } = this.parsePaging(q.page, q.pageSize);
    const { sortBy, sortDir } = this.parseSort(
      q.sortBy,
      q.sortDir,
      GROUP_SORT_FIELDS,
      'rate',
    );

    const currentFilter = this.periodSql(
      Prisma.raw('ev."createdAt"'),
      period.from,
      period.to,
    );
    const [groups, employees, currentRows, previousRows, totalRows] =
      await Promise.all([
        this.prisma.group.findMany({
          select: { id: true, name: true, parentGroupId: true },
        }),
        this.prisma.employee.findMany({
          select: {
            id: true,
            isActive: true,
            groups: { select: { groupId: true } },
          },
        }),
        this.prisma.$queryRaw<
          Array<{
            employeeId: string;
            incidents: bigint;
          }>
        >(Prisma.sql`
          SELECT
            t."employeeId" AS "employeeId",
            COUNT(DISTINCT (ev."targetId", ev."campaignId")) AS "incidents"
          FROM "campaign_events" ev
          JOIN "campaign_targets" t ON t."id" = ev."targetId"
          WHERE t."employeeId" IS NOT NULL
            ${this.liveCampaignSql()}
            AND ev."type" IN (${this.enumIn(INCIDENT_TYPES)})
            ${currentFilter}
          GROUP BY t."employeeId"
        `),
        period.previous
          ? this.prisma.$queryRaw<
              Array<{ employeeId: string; prevTargetIds: bigint }>
            >(Prisma.sql`
              SELECT
                t."employeeId" AS "employeeId",
                COUNT(DISTINCT ev."targetId") AS "prevTargetIds"
              FROM "campaign_events" ev
              JOIN "campaign_targets" t ON t."id" = ev."targetId"
              WHERE t."employeeId" IS NOT NULL
                ${this.liveCampaignSql()}
                AND ev."type" IN (${this.enumIn(INCIDENT_TYPES)})
                ${this.periodSql(
                  Prisma.raw('ev."createdAt"'),
                  period.previous.from,
                  period.previous.to,
                )}
              GROUP BY t."employeeId"
            `)
          : Promise.resolve(
              [] as Array<{ employeeId: string; prevTargetIds: bigint }>,
            ),
        this.prisma.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`
          SELECT
            COUNT(DISTINCT (ev."targetId", ev."campaignId")) AS "total"
          FROM "campaign_events" ev
          WHERE ev."type" IN (${this.enumIn(INCIDENT_TYPES)})
            ${this.liveCampaignSql()}
            ${currentFilter}
        `),
      ]);

    const employeeActive = new Map<string, boolean>();
    const directMembers = new Map<string, Set<string>>();
    for (const g of groups) directMembers.set(g.id, new Set());
    for (const em of employees) {
      employeeActive.set(em.id, em.isActive);
      for (const membership of em.groups ?? []) {
        if (!directMembers.has(membership.groupId)) {
          directMembers.set(membership.groupId, new Set());
        }
        directMembers.get(membership.groupId)!.add(em.id);
      }
    }

    const children = new Map<string, string[]>();
    for (const g of groups) children.set(g.id, []);
    for (const g of groups) {
      if (g.parentGroupId && children.has(g.parentGroupId)) {
        children.get(g.parentGroupId)!.push(g.id);
      }
    }
    const subtreeMemo = new Map<string, Set<string>>();
    const visiting = new Set<string>();
    const subtreeEmployees = (groupId: string): Set<string> => {
      const memo = subtreeMemo.get(groupId);
      if (memo) return memo;
      const result = new Set<string>(directMembers.get(groupId) ?? []);
      if (!visiting.has(groupId)) {
        visiting.add(groupId);
        for (const child of children.get(groupId) ?? []) {
          for (const id of subtreeEmployees(child)) result.add(id);
        }
        visiting.delete(groupId);
      }
      subtreeMemo.set(groupId, result);
      return result;
    };

    const currentByEmployee = new Map<string, number>();
    for (const row of currentRows) {
      currentByEmployee.set(row.employeeId, Number(row.incidents ?? 0));
    }
    const prevTargetsByEmployee = new Map<string, number>();
    for (const row of previousRows) {
      prevTargetsByEmployee.set(row.employeeId, Number(row.prevTargetIds ?? 0));
    }
    const totalIncidents = Number(totalRows[0]?.total ?? 0);

    let rows = groups.map((group) => {
      const memberIds = subtreeEmployees(group.id);
      let activeMembers = 0;
      let incidents = 0;
      let incidentTargets = 0;
      let prevActiveTargets = 0;
      for (const employeeId of memberIds) {
        incidents += currentByEmployee.get(employeeId) ?? 0;
        if (!employeeActive.get(employeeId)) continue;
        activeMembers++;
        // Числитель rate — уникальные активные сотрудники с инцидентом (а не
        // цели разных кампаний): иначе при 2+ кампаниях rate превышал 100%.
        if ((currentByEmployee.get(employeeId) ?? 0) > 0) incidentTargets++;
        if ((prevTargetsByEmployee.get(employeeId) ?? 0) > 0)
          prevActiveTargets++;
      }
      const rate =
        activeMembers > 0 ? round1((incidentTargets / activeMembers) * 100) : 0;
      const prevRate =
        activeMembers > 0 && period.previous
          ? round1((prevActiveTargets / activeMembers) * 100)
          : 0;
      return {
        groupId: group.id,
        groupName: group.name,
        parentGroupId: group.parentGroupId ?? null,
        activeMembers,
        incidentTargets,
        incidents,
        rate,
        prevRate,
        delta: period.previous ? round1(rate - prevRate) : 0,
        share:
          totalIncidents > 0 ? round1((incidents / totalIncidents) * 100) : 0,
      };
    });

    const search = q.search?.trim().toLowerCase();
    if (search) {
      rows = rows.filter((r) => r.groupName.toLowerCase().includes(search));
    }
    const dir = sortDir === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      const av = (a as Record<string, any>)[sortBy];
      const bv = (b as Record<string, any>)[sortBy];
      let cmp: number;
      if (typeof av === 'number' && typeof bv === 'number') cmp = av - bv;
      else cmp = String(av ?? '').localeCompare(String(bv ?? ''), 'ru');
      if (cmp !== 0) return cmp * dir;
      return a.groupName.localeCompare(b.groupName, 'ru');
    });

    const total = rows.length;
    const items = rows.slice((page - 1) * pageSize, page * pageSize);
    return {
      items,
      total,
      page,
      pageSize,
      period: { from: period.fromIso, to: period.toIso },
      totalIncidents,
    };
  }

  /** Срезы по сотрудникам за период (V12-11). */
  async userStats(q: UserStatsQuery) {
    const period = this.resolvePeriod(q);
    const { page, pageSize } = this.parsePaging(q.page, q.pageSize);
    const { sortBy, sortDir } = this.parseSort(
      q.sortBy,
      q.sortDir,
      USER_SORT_FIELDS,
      'incidents',
    );
    const filterRaw = q.filter?.trim() || undefined;
    if (
      filterRaw &&
      !(USER_FILTER_FIELDS as readonly string[]).includes(filterRaw)
    ) {
      throw new BadRequestException(
        `Некорректный параметр filter: ${filterRaw}`,
      );
    }

    const currentFilter = this.periodSql(
      Prisma.raw('ev."createdAt"'),
      period.from,
      period.to,
    );
    const [employees, currentRows, previousRows, totalRows] = await Promise.all(
      [
        this.prisma.employee.findMany({
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            department: true,
            position: true,
            isActive: true,
          },
        }),
        this.prisma.$queryRaw<
          Array<{
            employeeId: string;
            sent: bigint;
            opened: bigint;
            clicked: bigint;
            submitted: bigint;
            reportedPhishing: bigint;
            incidents: bigint;
            sentCampaigns: bigint;
          }>
        >(Prisma.sql`
          SELECT
            t."employeeId" AS "employeeId",
            COUNT(*) FILTER (WHERE ev."type" = 'EMAIL_SENT') AS "sent",
            COUNT(*) FILTER (WHERE ev."type" = 'EMAIL_OPENED') AS "opened",
            COUNT(*) FILTER (WHERE ev."type" = 'LINK_CLICKED') AS "clicked",
            COUNT(*) FILTER (WHERE ev."type" = 'FORM_SUBMITTED') AS "submitted",
            COUNT(*) FILTER (WHERE ev."type" = 'REPORTED_PHISHING') AS "reportedPhishing",
            COUNT(DISTINCT (ev."targetId", ev."campaignId"))
              FILTER (WHERE ev."type" IN (${this.enumIn(INCIDENT_TYPES)})) AS "incidents",
            COUNT(DISTINCT ev."campaignId")
              FILTER (WHERE ev."type" = 'EMAIL_SENT') AS "sentCampaigns"
          FROM "campaign_events" ev
          JOIN "campaign_targets" t ON t."id" = ev."targetId"
          WHERE t."employeeId" IS NOT NULL
            ${this.liveCampaignSql()}
            AND ev."type" IN (${this.enumIn(USER_EVENT_TYPES)})
            ${currentFilter}
          GROUP BY t."employeeId"
        `),
        period.previous
          ? this.prisma.$queryRaw<
              Array<{ employeeId: string; prevIncidents: bigint }>
            >(Prisma.sql`
              SELECT
                t."employeeId" AS "employeeId",
                COUNT(DISTINCT (ev."targetId", ev."campaignId")) AS "prevIncidents"
              FROM "campaign_events" ev
              JOIN "campaign_targets" t ON t."id" = ev."targetId"
              WHERE t."employeeId" IS NOT NULL
                ${this.liveCampaignSql()}
                AND ev."type" IN (${this.enumIn(INCIDENT_TYPES)})
                ${this.periodSql(
                  Prisma.raw('ev."createdAt"'),
                  period.previous.from,
                  period.previous.to,
                )}
              GROUP BY t."employeeId"
            `)
          : Promise.resolve(
              [] as Array<{ employeeId: string; prevIncidents: bigint }>,
            ),
        this.prisma.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`
          SELECT
            COUNT(DISTINCT (ev."targetId", ev."campaignId")) AS "total"
          FROM "campaign_events" ev
          WHERE ev."type" IN (${this.enumIn(INCIDENT_TYPES)})
            ${this.liveCampaignSql()}
            ${currentFilter}
        `),
      ],
    );

    const statsByEmployee = new Map<
      string,
      {
        sent: number;
        opened: number;
        clicked: number;
        submitted: number;
        reportedPhishing: number;
        incidents: number;
        sentCampaigns: number;
      }
    >();
    for (const row of currentRows) {
      statsByEmployee.set(row.employeeId, {
        sent: Number(row.sent ?? 0),
        opened: Number(row.opened ?? 0),
        clicked: Number(row.clicked ?? 0),
        submitted: Number(row.submitted ?? 0),
        reportedPhishing: Number(row.reportedPhishing ?? 0),
        incidents: Number(row.incidents ?? 0),
        sentCampaigns: Number(row.sentCampaigns ?? 0),
      });
    }
    const prevIncidentsByEmployee = new Map<string, number>();
    for (const row of previousRows) {
      prevIncidentsByEmployee.set(
        row.employeeId,
        Number(row.prevIncidents ?? 0),
      );
    }
    const totalIncidents = Number(totalRows[0]?.total ?? 0);

    let rows = employees.map((em) => {
      const agg = statsByEmployee.get(em.id);
      const sent = agg?.sent ?? 0;
      const opened = agg?.opened ?? 0;
      const clicked = agg?.clicked ?? 0;
      const submitted = agg?.submitted ?? 0;
      const reportedPhishing = agg?.reportedPhishing ?? 0;
      const incidents = agg?.incidents ?? 0;
      const prevIncidents = prevIncidentsByEmployee.get(em.id) ?? 0;
      const campaignsReceived = agg?.sentCampaigns ?? 0;
      return {
        employeeId: em.id,
        email: em.email,
        fullName: `${em.firstName} ${em.lastName}`.trim(),
        department: em.department ?? null,
        position: em.position ?? null,
        isActive: em.isActive,
        groups: [] as string[],
        sent,
        opened,
        clicked,
        submitted,
        reportedPhishing,
        incidents,
        prevIncidents,
        delta: period.previous ? incidents - prevIncidents : 0,
        share:
          totalIncidents > 0 ? round1((incidents / totalIncidents) * 100) : 0,
        rate:
          campaignsReceived > 0
            ? round1((incidents / campaignsReceived) * 100)
            : 0,
        campaignsReceived,
      };
    });

    if (filterRaw) {
      rows = rows.filter((r) => (r as Record<string, any>)[filterRaw] > 0);
    }
    const search = q.search?.trim().toLowerCase();
    if (search) {
      rows = rows.filter(
        (r) =>
          r.email.toLowerCase().includes(search) ||
          r.fullName.toLowerCase().includes(search) ||
          (r.department ?? '').toLowerCase().includes(search),
      );
    }
    const dir = sortDir === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      const av = (a as Record<string, any>)[sortBy];
      const bv = (b as Record<string, any>)[sortBy];
      let cmp: number;
      if (typeof av === 'number' && typeof bv === 'number') cmp = av - bv;
      else cmp = String(av ?? '').localeCompare(String(bv ?? ''), 'ru');
      if (cmp !== 0) return cmp * dir;
      const nameCmp = a.fullName.localeCompare(b.fullName, 'ru');
      if (nameCmp !== 0) return nameCmp;
      return a.email.localeCompare(b.email);
    });

    const total = rows.length;
    const items = rows.slice((page - 1) * pageSize, page * pageSize);
    if (items.length > 0) {
      const memberships = await this.prisma.employeeGroup.findMany({
        where: { employeeId: { in: items.map((r) => r.employeeId) } },
        select: {
          employeeId: true,
          group: { select: { name: true } },
        },
      });
      const groupsByEmployee = new Map<string, string[]>();
      for (const m of memberships) {
        const name = m.group?.name;
        if (!name) continue;
        const names = groupsByEmployee.get(m.employeeId) ?? [];
        names.push(name);
        groupsByEmployee.set(m.employeeId, names);
      }
      for (const item of items) {
        item.groups = groupsByEmployee.get(item.employeeId) ?? [];
      }
    }
    return {
      items,
      total,
      page,
      pageSize,
      period: { from: period.fromIso, to: period.toIso },
      totalIncidents,
    };
  }

  /**
   * Экспорт событий кампании в CSV (задание §2.6). Включает гео-данные
   * (ADR-0012); полный IP — только при праве secrets:reveal, иначе маска.
   */
  private static readonly EVENTS_CSV_HEADER =
    'email,event_type,is_suspicious_automated,created_at,ip_address,geo_country,geo_region,geo_city,geo_lat,geo_lon,geo_internal\n';

  private campaignEventCsvLine(
    e: {
      type: string;
      isSuspiciousAutomated: boolean;
      createdAt: Date;
      ipAddress: string | null;
      geoCountry: string | null;
      geoRegion: string | null;
      geoCity: string | null;
      geoLat: number | null;
      geoLon: number | null;
      geoInternal: boolean;
      target: { employee: { email: string } | null };
    },
    canReveal: boolean,
  ): string {
    const email = e.target.employee?.email ?? '';
    const ip = canReveal ? (e.ipAddress ?? '') : (maskIp(e.ipAddress) ?? '');
    return [
      csvCell(email),
      e.type,
      e.isSuspiciousAutomated,
      e.createdAt.toISOString(),
      csvCell(ip),
      csvCell(e.geoCountry ?? ''),
      csvCell(e.geoRegion ?? ''),
      csvCell(e.geoCity ?? ''),
      e.geoLat ?? '',
      e.geoLon ?? '',
      e.geoInternal,
    ].join(',');
  }

  async exportCampaignEventsCsv(
    campaignId: string,
    actor?: Principal,
  ): Promise<string> {
    const canReveal = actor ? hasPermission(actor, 'secrets:reveal') : false;
    const events = await this.prisma.campaignEvent.findMany({
      where: { campaignId },
      include: {
        target: { select: { employee: { select: { email: true } } } },
      },
      orderBy: { createdAt: 'asc' },
    });
    const rows = events
      .map((e) => this.campaignEventCsvLine(e, canReveal))
      .join('\n');
    return ReportsService.EVENTS_CSV_HEADER + rows;
  }

  /**
   * Потоковая выгрузка журнала событий чанками по 2000 строк с keyset-пагинацией
   * (createdAt, id) и backpressure: не держит 100 тыс.+ событий и строку на 10 МБ
   * в памяти. Формат CSV байт-в-байт совпадает с exportCampaignEventsCsv.
   */
  async writeCampaignEventsCsv(
    campaignId: string,
    actor: Principal | undefined,
    res: NodeJS.WritableStream & { write(chunk: string): boolean },
  ): Promise<void> {
    const canReveal = actor ? hasPermission(actor, 'secrets:reveal') : false;
    const PAGE = 2000;
    let lastCreatedAt: Date | null = null;
    let lastId = '';
    let firstRow = true;
    res.write(ReportsService.EVENTS_CSV_HEADER);
    for (;;) {
      const batch = await this.prisma.campaignEvent.findMany({
        where: {
          campaignId,
          ...(lastCreatedAt
            ? {
                OR: [
                  { createdAt: { gt: lastCreatedAt } },
                  { createdAt: lastCreatedAt, id: { gt: lastId } },
                ],
              }
            : {}),
        },
        include: {
          target: { select: { employee: { select: { email: true } } } },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: PAGE,
      });
      if (batch.length === 0) break;
      let chunk = '';
      for (const e of batch) {
        chunk +=
          (firstRow ? '' : '\n') + this.campaignEventCsvLine(e, canReveal);
        firstRow = false;
      }
      if (!res.write(chunk)) {
        await once(res as never, 'drain');
      }
      const last = batch[batch.length - 1];
      lastCreatedAt = last.createdAt;
      lastId = last.id;
      if (batch.length < PAGE) break;
    }
    res.end();
  }

  /** Экспорт сводки по сотрудникам кампании (раздельно от сырого журнала
   * событий выше) — один сотрудник = одна строка со статусом по всем типам
   * событий, не построчный лог. */
  async exportCampaignUsersCsv(campaignId: string): Promise<string> {
    const targets = await this.prisma.campaignTarget.findMany({
      where: { campaignId },
      include: {
        employee: true,
        events: { select: { type: true } },
        dispatch: { select: { state: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    const header =
      'email,sent,opened,clicked,submitted,reported_phishing,firstName,lastName,department,position,reviewStatus,notifiedAt,dispatchState\n';
    const rows = targets
      .map((t) => {
        const types = new Set(t.events.map((e) => e.type));
        const employee = t.employee;
        return [
          csvCell(employee?.email ?? ''),
          types.has('EMAIL_SENT'),
          types.has('EMAIL_OPENED'),
          types.has('LINK_CLICKED'),
          types.has('FORM_SUBMITTED'),
          types.has('REPORTED_PHISHING'),
          csvCell(employee?.firstName ?? ''),
          csvCell(employee?.lastName ?? ''),
          csvCell(employee?.department ?? ''),
          csvCell(employee?.position ?? ''),
          csvCell(t.reviewStatus ?? 'UNREVIEWED'),
          csvCell(t.notifiedAt ? new Date(t.notifiedAt).toISOString() : ''),
          csvCell(t.dispatch?.state ?? ''),
        ].join(',');
      })
      .join('\n');
    return header + rows;
  }
}
