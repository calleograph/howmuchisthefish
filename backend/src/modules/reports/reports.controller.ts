import { Permissions } from '../auth/permissions.decorator';
import {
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
  overview() {
    return this.reports.overview();
  }

  @Get('by-employee')
  byEmployee() {
    return this.reports.byEmployee();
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
  byGroup() {
    return this.reports.byGroup();
  }

  @Get('timeline')
  timeline(@Query('days') days?: string) {
    return this.reports.timeline(days ? parseInt(days, 10) : undefined);
  }

  @Get('compare-campaigns')
  compareCampaigns() {
    return this.reports.compareCampaigns();
  }

  @Get('campaigns/:id/export.csv')
  @Permissions('reports:export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async exportCampaign(
    @Param('id') id: string,
    @Req() req: Request & { user: Principal },
    @Res() res: Response,
  ) {
    const csv = await this.reports.exportCampaignEventsCsv(id, req.user);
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
    res.send(csv);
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
