import { Permissions } from '../auth/permissions.decorator';
import {
  BadRequestException,
  Controller,
  Get,
  Header,
  Param,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { Principal } from '../auth/permissions';
import { ReportsService } from './reports.service';
import { AuthService } from '../auth/auth.service';
import { parsePeriodQuery } from '../../common/period';

@ApiTags('reports')
@ApiBearerAuth()
@Permissions('analytics:read')
@Controller('reports')
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly auth: AuthService,
  ) {}

  @Get('overview')
  overview(@Query('from') from?: string, @Query('to') to?: string) {
    const period = parsePeriodQuery(from, to);
    return this.reports.overview(period.from, period.to);
  }

  @Get('by-employee')
  byEmployee(@Query('from') from?: string, @Query('to') to?: string) {
    const period = parsePeriodQuery(from, to);
    return this.reports.byEmployee(period.from, period.to);
  }

  // Полная история конкретного сотрудника по всем кампаниям — "кто какое
  // действие совершил, что не совершил, точный IP/браузер" для отчёта
  // руководителю. НЕ включает расшифрованные значения паролей (только их
  // количество/варианты по хешу) — для этого отдельный ADMIN-only reveal в
  // EventsController.
  @Get('employees/:id/detail')
  employeeDetail(
    @Param('id') id: string,
    @Req() req: Request & { user: Principal },
  ) {
    return this.reports.employeeDetail(id, req.user);
  }

  @Get('by-group')
  byGroup(@Query('from') from?: string, @Query('to') to?: string) {
    const period = parsePeriodQuery(from, to);
    return this.reports.byGroup(period.from, period.to);
  }

  @Get('group-stats')
  groupStats(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('search') search?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('all') all?: string,
  ) {
    return this.reports.groupStats({
      from,
      to,
      search,
      sortBy,
      sortDir,
      page,
      pageSize,
      all,
    });
  }

  @Get('user-stats')
  userStats(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('search') search?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('filter') filter?: string,
    @Query('all') all?: string,
  ) {
    return this.reports.userStats({
      from,
      to,
      search,
      sortBy,
      sortDir,
      page,
      pageSize,
      filter,
      all,
    });
  }

  @Get('timeline')
  timeline(
    @Query('days') days?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const period = parsePeriodQuery(from, to);
    let daysNum: number | undefined;
    if (!period.from && !period.to && days !== undefined && days !== '') {
      if (!/^\d+$/.test(days.trim()) || Number(days) <= 0) {
        throw new BadRequestException(
          'Параметр days должен быть положительным',
        );
      }
      daysNum = parseInt(days, 10);
    }
    return this.reports.timeline(daysNum, period.from, period.to);
  }

  @Get('compare-campaigns')
  compareCampaigns(@Query('from') from?: string, @Query('to') to?: string) {
    const period = parsePeriodQuery(from, to);
    return this.reports.compareCampaigns(period.from, period.to);
  }

  @Get('campaigns/:id/export.csv')
  @Permissions('reports:export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async exportCampaign(
    @Param('id') id: string,
    @Req() req: Request & { user: Principal },
    @Res() res: Response,
  ) {
    // Аудит и заголовки до начала потока — при сбое клиент получит корректный HTTP-код.
    await this.auth.audit(
      req.user.id,
      'export.campaign_events',
      'Campaign',
      id,
      { format: 'csv', actor: req.user.email },
      req.ip,
    );
    res.set(
      'Content-Disposition',
      `attachment; filename="campaign-${id}-events.csv"`,
    );
    await this.reports.writeCampaignEventsCsv(id, req.user, res);
    return;
  }

  @Get('campaigns/:id/export-users.csv')
  @Permissions('reports:export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async exportCampaignUsers(
    @Param('id') id: string,
    @Req() req: Request & { user: Principal },
    @Res() res: Response,
  ) {
    const csv = await this.reports.exportCampaignUsersCsv(id);
    await this.auth.audit(
      req.user.id,
      'export.campaign_users',
      'Campaign',
      id,
      { format: 'csv', actor: req.user.email },
      req.ip,
    );
    res.set(
      'Content-Disposition',
      `attachment; filename="campaign-${id}-users.csv"`,
    );
    res.send(csv);
  }
}
