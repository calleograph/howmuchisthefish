import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { Principal, hasPermission } from '../auth/permissions';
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
    ] = await Promise.all([
      this.prisma.campaign.count(),
      this.prisma.employee.count({ where: { isActive: true } }),
      this.prisma.group.count(),
      this.prisma.campaignEvent.groupBy({
        by: ['type'],
        _count: true,
        ...(eventWhere ? { where: eventWhere } : {}),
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
        where: eventWhere
          ? {
              events: {
                some: { ...eventWhere, credentials: { some: {} } },
              },
            }
          : { events: { some: { credentials: { some: {} } } } },
      }),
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
      where: { employeeId },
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
    let where: Record<string, unknown>;
    if (periodWhere) {
      where = periodWhere;
    } else {
      let since: Date;
      if (days) {
        since = new Date(Date.now() - days * PERIOD_DAY_MS);
      } else {
        const firstCampaign = await this.prisma.campaign.findFirst({
          orderBy: { createdAt: 'asc' },
          select: { createdAt: true },
        });
        since =
          firstCampaign?.createdAt ?? new Date(Date.now() - 30 * PERIOD_DAY_MS);
      }
      where = { createdAt: { gte: since } };
    }
    const events = await this.prisma.campaignEvent.findMany({
      where,
      select: { type: true, createdAt: true },
    });

    const byDay = new Map<
      string,
      {
        date: string;
        sent: number;
        opened: number;
        clicked: number;
        submitted: number;
        reportedPhishing: number;
      }
    >();
    for (const ev of events) {
      const day = ev.createdAt.toISOString().slice(0, 10);
      const entry = byDay.get(day) ?? {
        date: day,
        sent: 0,
        opened: 0,
        clicked: 0,
        submitted: 0,
        reportedPhishing: 0,
      };
      if (ev.type === 'EMAIL_SENT') entry.sent++;
      if (ev.type === 'EMAIL_OPENED') entry.opened++;
      if (ev.type === 'LINK_CLICKED') entry.clicked++;
      if (ev.type === 'FORM_SUBMITTED') entry.submitted++;
      if (ev.type === 'REPORTED_PHISHING') entry.reportedPhishing++;
      byDay.set(day, entry);
    }
    return [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
  }

  /** Сравнение кампаний по ключевым метрикам. */
  async compareCampaigns(from?: Date | null, to?: Date | null) {
    const eventsWhere = this.eventPeriodWhere(from, to);
    const campaigns = await this.prisma.campaign.findMany({
      include: {
        _count: { select: { targets: true } },
        events: {
          select: { type: true },
          ...(eventsWhere ? { where: eventsWhere } : {}),
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    return campaigns.map((c) => {
      const counts = {
        sent: 0,
        opened: 0,
        clicked: 0,
        submitted: 0,
        reportedPhishing: 0,
      };
      for (const ev of c.events) {
        if (ev.type === 'EMAIL_SENT') counts.sent++;
        if (ev.type === 'EMAIL_OPENED') counts.opened++;
        if (ev.type === 'LINK_CLICKED') counts.clicked++;
        if (ev.type === 'FORM_SUBMITTED') counts.submitted++;
        if (ev.type === 'REPORTED_PHISHING') counts.reportedPhishing++;
      }
      return {
        campaignId: c.id,
        name: c.name,
        status: c.status,
        totalTargets: c._count.targets,
        ...counts,
        submissionRate:
          c._count.targets > 0
            ? Math.round((counts.submitted / c._count.targets) * 100)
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

  private async findEventsInRange(
    range: { from?: Date | null; to?: Date | null },
    types: string[],
  ) {
    const where: Record<string, unknown> = { type: { in: types } };
    const periodWhere = this.eventPeriodWhere(range.from, range.to);
    if (periodWhere) where.createdAt = periodWhere.createdAt;
    return this.prisma.campaignEvent.findMany({
      where,
      select: {
        type: true,
        targetId: true,
        campaignId: true,
        target: { select: { employeeId: true } },
      },
    });
  }

  /** Срезы по группам с транзитивным включением подгрупп (V12-11). */
  async groupStats(q: GroupStatsQuery) {
    const period = parsePeriodQuery(q.from, q.to, { defaultDays: 30 });
    const { page, pageSize } = this.parsePaging(q.page, q.pageSize);
    const { sortBy, sortDir } = this.parseSort(
      q.sortBy,
      q.sortDir,
      GROUP_SORT_FIELDS,
      'rate',
    );

    const [groups, employees, currentEvents, previousEvents] =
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
        this.findEventsInRange(period, INCIDENT_TYPES),
        period.previous
          ? this.findEventsInRange(period.previous, INCIDENT_TYPES)
          : Promise.resolve([]),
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

    const indexIncidents = (events: Array<any>) => {
      const allPairs = new Set<string>();
      const pairsByEmployee = new Map<string, Set<string>>();
      for (const ev of events) {
        const pairKey = `${ev.targetId}|${ev.campaignId}`;
        allPairs.add(pairKey);
        const employeeId = ev.target?.employeeId;
        if (!employeeId) continue;
        if (!pairsByEmployee.has(employeeId)) {
          pairsByEmployee.set(employeeId, new Set());
        }
        pairsByEmployee.get(employeeId)!.add(pairKey);
      }
      return { allPairs, pairsByEmployee };
    };
    const currentIndex = indexIncidents(currentEvents);
    const previousIndex = indexIncidents(previousEvents);
    const totalIncidents = currentIndex.allPairs.size;
    const targetIdOf = (pairKey: string) => pairKey.split('|')[0];

    let rows = groups.map((group) => {
      const memberIds = subtreeEmployees(group.id);
      let activeMembers = 0;
      const pairs = new Set<string>();
      const targetIds = new Set<string>();
      const prevTargetIds = new Set<string>();
      for (const employeeId of memberIds) {
        if (employeeActive.get(employeeId)) activeMembers++;
        const empPairs = currentIndex.pairsByEmployee.get(employeeId);
        if (empPairs) {
          for (const pairKey of empPairs) {
            pairs.add(pairKey);
            targetIds.add(targetIdOf(pairKey));
          }
        }
        const empPrevPairs = previousIndex.pairsByEmployee.get(employeeId);
        if (empPrevPairs) {
          for (const pairKey of empPrevPairs) {
            prevTargetIds.add(targetIdOf(pairKey));
          }
        }
      }
      const incidents = pairs.size;
      const incidentTargets = targetIds.size;
      const rate =
        activeMembers > 0 ? round1((incidentTargets / activeMembers) * 100) : 0;
      const prevRate =
        activeMembers > 0 && period.previous
          ? round1((prevTargetIds.size / activeMembers) * 100)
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
        delta: round1(rate - prevRate),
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
    const period = parsePeriodQuery(q.from, q.to, { defaultDays: 30 });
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

    const [employees, currentEvents, previousEvents] = await Promise.all([
      this.prisma.employee.findMany({
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          department: true,
          position: true,
          isActive: true,
          groups: { select: { group: { select: { name: true } } } },
        },
      }),
      this.findEventsInRange(period, USER_EVENT_TYPES),
      period.previous
        ? this.findEventsInRange(period.previous, INCIDENT_TYPES)
        : Promise.resolve([]),
    ]);

    const statsByEmployee = new Map<
      string,
      {
        sent: number;
        opened: number;
        clicked: number;
        submitted: number;
        reportedPhishing: number;
        incidentPairs: Set<string>;
        sentCampaigns: Set<string>;
      }
    >();
    const statsFor = (employeeId: string) => {
      let entry = statsByEmployee.get(employeeId);
      if (!entry) {
        entry = {
          sent: 0,
          opened: 0,
          clicked: 0,
          submitted: 0,
          reportedPhishing: 0,
          incidentPairs: new Set(),
          sentCampaigns: new Set(),
        };
        statsByEmployee.set(employeeId, entry);
      }
      return entry;
    };
    const totalIncidentPairs = new Set<string>();
    for (const ev of currentEvents) {
      const isIncident =
        ev.type === 'LINK_CLICKED' || ev.type === 'FORM_SUBMITTED';
      const pairKey = `${ev.targetId}|${ev.campaignId}`;
      if (isIncident) totalIncidentPairs.add(pairKey);
      const employeeId = ev.target?.employeeId;
      if (!employeeId) continue;
      const entry = statsFor(employeeId);
      if (isIncident) entry.incidentPairs.add(pairKey);
      if (ev.type === 'EMAIL_SENT') {
        entry.sent++;
        entry.sentCampaigns.add(ev.campaignId);
      }
      if (ev.type === 'EMAIL_OPENED') entry.opened++;
      if (ev.type === 'LINK_CLICKED') entry.clicked++;
      if (ev.type === 'FORM_SUBMITTED') entry.submitted++;
      if (ev.type === 'REPORTED_PHISHING') entry.reportedPhishing++;
    }
    const prevPairsByEmployee = new Map<string, Set<string>>();
    for (const ev of previousEvents) {
      const employeeId = ev.target?.employeeId;
      if (!employeeId) continue;
      const pairKey = `${ev.targetId}|${ev.campaignId}`;
      if (!prevPairsByEmployee.has(employeeId)) {
        prevPairsByEmployee.set(employeeId, new Set());
      }
      prevPairsByEmployee.get(employeeId)!.add(pairKey);
    }
    const totalIncidents = totalIncidentPairs.size;

    let rows = employees.map((em) => {
      const agg = statsByEmployee.get(em.id);
      const sent = agg?.sent ?? 0;
      const opened = agg?.opened ?? 0;
      const clicked = agg?.clicked ?? 0;
      const submitted = agg?.submitted ?? 0;
      const reportedPhishing = agg?.reportedPhishing ?? 0;
      const incidents = agg?.incidentPairs.size ?? 0;
      const prevIncidents = prevPairsByEmployee.get(em.id)?.size ?? 0;
      const campaignsReceived = agg?.sentCampaigns.size ?? 0;
      return {
        employeeId: em.id,
        email: em.email,
        fullName: `${em.firstName} ${em.lastName}`.trim(),
        department: em.department ?? null,
        position: em.position ?? null,
        isActive: em.isActive,
        groups: (em.groups ?? [])
          .map((g) => g.group?.name)
          .filter((name): name is string => !!name),
        sent,
        opened,
        clicked,
        submitted,
        reportedPhishing,
        incidents,
        prevIncidents,
        delta: incidents - prevIncidents,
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
  async exportCampaignEventsCsv(
    campaignId: string,
    actor?: Principal,
  ): Promise<string> {
    const canReveal = actor ? hasPermission(actor, 'secrets:reveal') : false;
    const events = await this.prisma.campaignEvent.findMany({
      where: { campaignId },
      include: { target: { include: { employee: true } } },
      orderBy: { createdAt: 'asc' },
    });

    const header =
      'email,event_type,is_suspicious_automated,created_at,ip_address,geo_country,geo_region,geo_city,geo_lat,geo_lon,geo_internal\n';
    const rows = events
      .map((e) => {
        const email = e.target.employee?.email ?? '';
        const ip = canReveal
          ? (e.ipAddress ?? '')
          : (maskIp(e.ipAddress) ?? '');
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
      })
      .join('\n');
    return header + rows;
  }

  /** Экспорт сводки по сотрудникам кампании (раздельно от сырого журнала
   * событий выше) — один сотрудник = одна строка со статусом по всем типам
   * событий, не построчный лог. */
  async exportCampaignUsersCsv(campaignId: string): Promise<string> {
    const targets = await this.prisma.campaignTarget.findMany({
      where: { campaignId },
      include: { employee: true, events: { select: { type: true } } },
      orderBy: { createdAt: 'asc' },
    });

    const header = 'email,sent,opened,clicked,submitted,reported_phishing\n';
    const rows = targets
      .map((t) => {
        const types = new Set(t.events.map((e) => e.type));
        return [
          csvCell(t.employee?.email ?? ''),
          types.has('EMAIL_SENT'),
          types.has('EMAIL_OPENED'),
          types.has('LINK_CLICKED'),
          types.has('FORM_SUBMITTED'),
          types.has('REPORTED_PHISHING'),
        ].join(',');
      })
      .join('\n');
    return header + rows;
  }
}
