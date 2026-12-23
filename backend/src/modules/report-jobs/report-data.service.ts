import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { parsePeriodQuery } from '../../common/period';
import { maskAuditIp } from '../audit/audit.service';

const CAMPAIGN_STATUSES = [
  'DRAFT',
  'SCHEDULED',
  'RUNNING',
  'PAUSED',
  'FINISHED',
  'FAILED',
];

export const REPORT_TYPES = [
  'overview',
  'campaigns',
  'employees',
  'groups',
  'templates',
  'pages',
  'domains',
  'smtp',
  'analytics',
  'audit-log',
] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

export interface ReportChartItem {
  label: string;
  value: number;
}

export interface ReportChart {
  title: string;
  type: 'pie' | 'bar';
  items: ReportChartItem[];
}

export interface ReportTable {
  headers: string[];
  rows: (string | number | boolean)[][];
  /** Необязательные диаграммы — рисуются в PDF (CSV/XLSX используют таблицу). */
  charts?: ReportChart[];
}

/**
 * Единый механизм отчётности (задание §9) — один табличный builder на каждый
 * из 10 разделов продукта, а не отдельная CSV-реализация в каждом модуле
 * (как было раньше для campaigns — см. reports.service.ts exportCampaign*Csv,
 * которые эта реализация НЕ заменяет, они остаются как узкоспециализированный
 * путь для конкретной кампании). ReportTable — общий промежуточный формат,
 * сериализуется в CSV/XLSX отдельно (report-serializer.ts), не здесь — чтобы
 * добавление нового формата не требовало трогать каждый builder.
 */
@Injectable()
export class ReportDataService {
  constructor(private readonly prisma: PrismaService) {}

  async build(
    type: ReportType,
    filters: Record<string, unknown>,
  ): Promise<ReportTable> {
    switch (type) {
      case 'overview':
        return this.buildOverview(filters);
      case 'campaigns':
        return this.buildCampaigns(filters);
      case 'employees':
        return this.buildEmployees();
      case 'groups':
        return this.buildGroups();
      case 'templates':
        return this.buildTemplates();
      case 'pages':
        return this.buildPages();
      case 'domains':
        return this.buildDomains();
      case 'smtp':
        return this.buildSmtp();
      case 'analytics':
        return this.buildAnalytics(filters);
      case 'audit-log':
        return this.buildAuditLog(filters);
      default:
        throw new BadRequestException(`Неизвестный тип отчёта: ${type}`);
    }
  }

  private async buildOverview(
    filters: Record<string, unknown> = {},
  ): Promise<ReportTable> {
    // Как /reports/overview (ReportsService.overview): кампании без deletedAt,
    // активные сотрудники, события живых кампаний за выбранный период from/to.
    const fromRaw = typeof filters.from === 'string' ? filters.from : undefined;
    const toRaw = typeof filters.to === 'string' ? filters.to : undefined;
    const period = parsePeriodQuery(fromRaw, toRaw);
    const createdAt =
      period.from || period.to
        ? {
            ...(period.from ? { gte: period.from } : {}),
            ...(period.to ? { lte: period.to } : {}),
          }
        : undefined;
    const [campaigns, employees, groups, events] = await Promise.all([
      this.prisma.campaign.count({ where: { deletedAt: null } }),
      this.prisma.employee.count({ where: { isActive: true } }),
      this.prisma.group.count(),
      this.prisma.campaignEvent.groupBy({
        by: ['type'],
        _count: true,
        where: {
          campaign: { deletedAt: null },
          ...(createdAt ? { createdAt } : {}),
        },
      }),
    ]);
    const eventCounts = Object.fromEntries(
      events.map((e) => [e.type, e._count]),
    );
    return {
      headers: ['metric', 'value'],
      rows: [
        ['campaigns', campaigns],
        ['employees', employees],
        ['groups', groups],
        ['events_sent', eventCounts.EMAIL_SENT ?? 0],
        ['events_opened', eventCounts.EMAIL_OPENED ?? 0],
        ['events_clicked', eventCounts.LINK_CLICKED ?? 0],
        ['events_submitted', eventCounts.FORM_SUBMITTED ?? 0],
        ['events_warning_viewed', eventCounts.WARNING_VIEWED ?? 0],
        ['events_course_viewed', eventCounts.COURSE_VIEWED ?? 0],
        ['events_notification_sent', eventCounts.NOTIFICATION_SENT ?? 0],
        ['events_reported_phishing', eventCounts.REPORTED_PHISHING ?? 0],
      ],
    };
  }

  private async buildCampaigns(
    filters: Record<string, unknown> = {},
  ): Promise<ReportTable> {
    const where: Record<string, unknown> = {};
    if (typeof filters.status === 'string' && filters.status.trim()) {
      const status = filters.status.trim();
      if (!CAMPAIGN_STATUSES.includes(status)) {
        throw new BadRequestException(`Неизвестный статус кампании: ${status}`);
      }
      where.status = status;
    }
    const fromRaw = typeof filters.from === 'string' ? filters.from : undefined;
    const toRaw = typeof filters.to === 'string' ? filters.to : undefined;
    if ((fromRaw && fromRaw.trim()) || (toRaw && toRaw.trim())) {
      const period = parsePeriodQuery(fromRaw, toRaw);
      const finishedAt: Record<string, Date> = {};
      if (period.from) finishedAt.gte = period.from;
      if (period.to) finishedAt.lte = period.to;
      where.finishedAt = finishedAt;
    }
    const campaigns = await this.prisma.campaign.findMany({
      where: Object.keys(where).length > 0 ? (where as any) : undefined,
      include: { _count: { select: { targets: true, events: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return {
      headers: ['name', 'status', 'targets', 'events', 'created_at'],
      rows: campaigns.map((c) => [
        c.name,
        c.status,
        c._count.targets,
        c._count.events,
        c.createdAt.toISOString(),
      ]),
    };
  }

  private async buildEmployees(): Promise<ReportTable> {
    const employees = await this.prisma.employee.findMany({
      orderBy: { lastName: 'asc' },
    });
    return {
      headers: [
        'email',
        'first_name',
        'last_name',
        'department',
        'position',
        'is_active',
      ],
      rows: employees.map((e) => [
        e.email,
        e.firstName,
        e.lastName,
        e.department ?? '',
        e.position ?? '',
        e.isActive,
      ]),
    };
  }

  private async buildGroups(): Promise<ReportTable> {
    const groups = await this.prisma.group.findMany({
      include: { _count: { select: { members: true } } },
      orderBy: { name: 'asc' },
    });
    return {
      headers: ['name', 'description', 'members', 'created_at'],
      rows: groups.map((g) => [
        g.name,
        g.description ?? '',
        g._count.members,
        g.createdAt.toISOString(),
      ]),
    };
  }

  private async buildTemplates(): Promise<ReportTable> {
    const templates = await this.prisma.mailTemplate.findMany({
      orderBy: { name: 'asc' },
    });
    return {
      headers: ['name', 'subject', 'is_archived', 'created_at'],
      rows: templates.map((t) => [
        t.name,
        t.subject,
        t.isArchived,
        t.createdAt.toISOString(),
      ]),
    };
  }

  private async buildPages(): Promise<ReportTable> {
    const pages = await this.prisma.landingPage.findMany({
      include: { domain: true },
      orderBy: { name: 'asc' },
    });
    return {
      headers: [
        'name',
        'slug',
        'domain',
        'form_enabled',
        'captures_credentials',
        'is_archived',
      ],
      rows: pages.map((p) => [
        p.name,
        p.slug,
        p.domain?.hostname ?? '',
        p.formEnabled,
        p.capturesCredentials,
        p.isArchived,
      ]),
    };
  }

  private async buildDomains(): Promise<ReportTable> {
    const domains = await this.prisma.domain.findMany({
      include: { _count: { select: { pages: true } } },
      orderBy: { hostname: 'asc' },
    });
    return {
      headers: ['hostname', 'verification_status', 'pages', 'last_checked_at'],
      rows: domains.map((d) => [
        d.hostname,
        d.verificationStatus,
        d._count.pages,
        d.lastCheckedAt?.toISOString() ?? '',
      ]),
    };
  }

  private async buildSmtp(): Promise<ReportTable> {
    const configs = await this.prisma.smtpConfig.findMany({
      orderBy: { name: 'asc' },
    });
    return {
      headers: [
        'name',
        'host',
        'port',
        'from_address',
        'is_default',
        'last_test_ok',
      ],
      rows: configs.map((c) => [
        c.name,
        c.host,
        c.port,
        c.fromAddress,
        c.isDefault,
        c.lastTestOk ?? '',
      ]),
    };
  }

  private async buildAnalytics(
    filters: Record<string, unknown> = {},
  ): Promise<ReportTable> {
    // Срез «по сотрудникам» согласован с экраном «Аналитика» (userStats):
    // только живые кампании (deletedAt IS NULL), события за период from/to,
    // счётчики событий и опциональный фильтр filter (sent/opened/clicked/submitted/reportedPhishing).
    const fromRaw = typeof filters.from === 'string' ? filters.from : undefined;
    const toRaw = typeof filters.to === 'string' ? filters.to : undefined;
    const period = parsePeriodQuery(fromRaw, toRaw);
    const filterRaw =
      typeof filters.filter === 'string' && filters.filter.trim()
        ? filters.filter.trim()
        : undefined;
    const allowedFilters = [
      'sent',
      'opened',
      'clicked',
      'submitted',
      'reportedPhishing',
    ];
    if (filterRaw && !allowedFilters.includes(filterRaw)) {
      throw new BadRequestException(
        `Некорректный параметр filter: ${filterRaw}`,
      );
    }
    const createdAt =
      period.from || period.to
        ? {
            ...(period.from ? { gte: period.from } : {}),
            ...(period.to ? { lte: period.to } : {}),
          }
        : undefined;
    const targets = await this.prisma.campaignTarget.findMany({
      where: {
        employeeId: { not: null },
        campaign: { deletedAt: null },
      },
      include: {
        employee: true,
        events: {
          select: { type: true },
          where: {
            ...(createdAt ? { createdAt } : {}),
          },
        },
      },
    });
    type Agg = {
      email: string;
      name: string;
      department: string;
      sent: number;
      opened: number;
      clicked: number;
      submitted: number;
      warning: number;
      course: number;
      reported: number;
      reportedPhishing: number;
    };
    const byEmployee = new Map<string, Agg>();
    const departments = new Map<string, number>();
    const totals = {
      opened: 0,
      clicked: 0,
      submitted: 0,
      warning: 0,
      course: 0,
      reported: 0,
    };
    for (const t of targets) {
      if (!t.employee) continue;
      const dept = (t.employee.department ?? '').trim() || 'Не определено';
      const entry: Agg = byEmployee.get(t.employee.id) ?? {
        email: t.employee.email,
        name: `${t.employee.firstName} ${t.employee.lastName}`,
        department: dept,
        sent: 0,
        opened: 0,
        clicked: 0,
        submitted: 0,
        warning: 0,
        course: 0,
        reported: 0,
        reportedPhishing: 0,
      };
      for (const ev of t.events) {
        switch (ev.type) {
          case 'EMAIL_SENT':
            entry.sent++;
            break;
          case 'EMAIL_OPENED':
            entry.opened++;
            break;
          case 'LINK_CLICKED':
            entry.clicked++;
            break;
          case 'FORM_SUBMITTED':
            entry.submitted++;
            break;
          case 'WARNING_VIEWED':
            entry.warning++;
            break;
          case 'COURSE_VIEWED':
            entry.course++;
            break;
          case 'REPORTED_PHISHING':
            entry.reported++;
            break;
          default:
            break;
        }
      }
      byEmployee.set(t.employee.id, entry);
    }

    const filtered = [...byEmployee.values()].filter(
      (e) =>
        !filterRaw || (e as unknown as Record<string, number>)[filterRaw] > 0,
    );
    for (const e of filtered) {
      totals.opened += e.opened;
      totals.clicked += e.clicked;
      totals.submitted += e.submitted;
      totals.warning += e.warning;
      totals.course += e.course;
      totals.reported += e.reported;
      if (e.submitted > 0) {
        departments.set(e.department, (departments.get(e.department) ?? 0) + 1);
      }
    }
    const maxDept = 8;
    const deptItems = [...departments.entries()]
      .map(([label, value]) => ({ label, value }))
      .sort((a, b) => b.value - a.value)
      .slice(0, maxDept);
    return {
      headers: [
        'email',
        'name',
        'department',
        'opened',
        'clicked',
        'submitted',
        'warning_viewed',
        'course_viewed',
        'reported_phishing',
      ],
      rows: filtered.map((e) => [
        e.email,
        e.name,
        e.department,
        e.opened,
        e.clicked,
        e.submitted,
        e.warning,
        e.course,
        e.reported,
      ]),
      charts: [
        {
          title: 'Действия сотрудников',
          type: 'bar',
          items: [
            { label: 'Открыли', value: totals.opened },
            { label: 'Перешли', value: totals.clicked },
            { label: 'Ввели данные', value: totals.submitted },
            { label: 'Предупреждение', value: totals.warning },
            { label: 'Курс', value: totals.course },
            { label: 'Сообщили в ИБ', value: totals.reported },
          ],
        },
        ...(deptItems.length > 0
          ? [
              {
                title: 'Ввели данные по подразделениям',
                type: 'pie' as const,
                items: deptItems,
              },
            ]
          : []),
      ],
    };
  }

  private async buildAuditLog(
    filters: Record<string, unknown>,
  ): Promise<ReportTable> {
    // from (или прежний since) / to / action — те же условия, что у журнала.
    const fromRaw =
      typeof filters.from === 'string'
        ? filters.from
        : typeof filters.since === 'string'
          ? filters.since
          : undefined;
    const toRaw = typeof filters.to === 'string' ? filters.to : undefined;
    const period = parsePeriodQuery(fromRaw, toRaw);
    const action =
      typeof filters.action === 'string' ? filters.action.trim() : '';
    const where: Record<string, unknown> = {};
    if (action) where.action = { contains: action };
    if (period.from || period.to) {
      where.createdAt = {
        ...(period.from ? { gte: period.from } : {}),
        ...(period.to ? { lte: period.to } : {}),
      };
    }
    const logs = await this.prisma.auditLog.findMany({
      where: Object.keys(where).length ? where : undefined,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 10000, // shortcut: лимит вместо пагинации — upgrade, если реальные логи окажутся больше
    });
    // Отчёт по журналу всегда маскирует IP: файл доступен ролям с audit:read,
    // а полный IP в аудите разрешён только с правом secrets:reveal (ADMIN).
    return {
      headers: [
        'action',
        'entity_type',
        'entity_id',
        'user_id',
        'ip_address',
        'created_at',
      ],
      rows: logs.map((l) => [
        l.action,
        l.entityType,
        l.entityId ?? '',
        l.userId ?? '',
        maskAuditIp(l.ipAddress) ?? '',
        l.createdAt.toISOString(),
      ]),
    };
  }
}
