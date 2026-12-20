import { Controller, Delete, Get, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { hasPermission, type Principal } from '../auth/permissions';
import { AuthService } from '../auth/auth.service';
import { AuditService } from './audit.service';

@ApiTags('audit')
@ApiBearerAuth()
@Controller('audit-logs')
export class AuditController {
  constructor(
    private readonly audit: AuditService,
    private readonly auth: AuthService,
  ) {}

  @Permissions('audit:read')
  @Get()
  async list(
    @Query('page') page: string | undefined,
    @Query('pageSize') pageSize: string | undefined,
    @Query('action') action: string | undefined,
    @Query('userId') userId: string | undefined,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Req() req: Request & { user: Principal },
  ) {
    const result = await this.audit.list(
      {
        page: Number(page),
        pageSize: Number(pageSize),
        action,
        userId,
        from,
        to,
      },
      { maskIp: !hasPermission(req.user, 'secrets:reveal') },
    );
    await this.auth.audit(
      req.user.id,
      'audit.viewed',
      'AuditLog',
      null,
      { action: action ?? null },
      req.ip,
    );
    return result;
  }

  @Permissions('audit:read')
  @Get('export')
  async export(
    @Query('action') action: string | undefined,
    @Query('userId') userId: string | undefined,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Req() req: Request & { user: Principal },
    @Res() res: Response,
  ) {
    const csv = await this.audit.exportCsv(
      { action, userId, from, to },
      { maskIp: !hasPermission(req.user, 'secrets:reveal') },
    );
    await this.auth.audit(
      req.user.id,
      'export.audit',
      'AuditLog',
      null,
      { action: action ?? null },
      req.ip,
    );
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="audit-log.csv"');
    res.send(csv);
  }

  @Permissions('audit:manage')
  @Delete()
  async purge(
    @Query('olderThanDays') olderThanDays: string | undefined,
    @Req() req: Request & { user: Principal },
  ) {
    const days = Math.max(30, Number(olderThanDays) || 90);
    const removed = await this.audit.purgeOlderThan(days);
    await this.auth.audit(
      req.user.id,
      'audit.purged',
      'AuditLog',
      null,
      { olderThanDays: days, removed },
      req.ip,
    );
    return { removed, olderThanDays: days };
  }
}
