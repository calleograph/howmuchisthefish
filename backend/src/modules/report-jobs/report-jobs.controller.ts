import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  Request,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { createReadStream, existsSync } from 'fs';
import { Permissions } from '../auth/permissions.decorator';
import { hasPermission, type Principal } from '../auth/permissions';
import { ReportJobsService } from './report-jobs.service';
import { AuthService } from '../auth/auth.service';
import { CreateReportDto, PreviewReportDto } from './dto/create-report.dto';

const CONTENT_TYPE: Record<string, string> = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};

@ApiTags('report-jobs')
@ApiBearerAuth()
@Controller('report-jobs')
export class ReportJobsController {
  constructor(
    private readonly reportJobs: ReportJobsService,
    private readonly auditService: AuthService,
  ) {}

  private assertTypeAccess(
    type: string,
    user?: Pick<Principal, 'permissions'>,
  ) {
    if (
      type === 'audit-log' &&
      !hasPermission(user ?? { permissions: [] }, 'audit:read')
    ) {
      throw new ForbiddenException('Нет права на отчёт по журналу аудита');
    }
  }

  private async audit(
    user: { id?: string; email?: string } | undefined,
    jobId: string,
    format: string,
  ) {
    await this.auditService.audit(
      user?.id ?? null,
      'export.report',
      'ReportJob',
      jobId,
      { format, actor: user?.email ?? null },
      null,
    );
  }

  @Get()
  @Permissions('analytics:read')
  list(@Request() req: Request & { user: Principal }) {
    return this.reportJobs.list(hasPermission(req.user, 'audit:read'));
  }

  @Get(':id')
  @Permissions('analytics:read')
  async get(
    @Param('id') id: string,
    @Request() req: Request & { user: Principal },
  ) {
    const job = await this.reportJobs.get(id);
    this.assertTypeAccess(job.type, req.user);
    return job;
  }

  @Permissions('reports:export')
  @Post('preview')
  preview(
    @Body() dto: PreviewReportDto,
    @Request() req: Request & { user: Principal },
  ) {
    this.assertTypeAccess(dto.type, req.user);
    return this.reportJobs.preview(dto.type, dto.filters ?? {});
  }

  @Permissions('reports:export')
  @Post()
  async create(
    @Body() dto: CreateReportDto,
    @Request() req: Request & { user: Principal },
  ) {
    this.assertTypeAccess(dto.type, req.user);
    const job = await this.reportJobs.create(
      dto.type,
      dto.format,
      dto.filters ?? {},
      req.user?.id ?? null,
    );
    return job;
  }

  @Get(':id/download')
  @Permissions('reports:export')
  async download(
    @Param('id') id: string,
    @Request() req: Request & { user: Principal },
    @Res() res: Response,
  ) {
    const existing = await this.reportJobs.get(id);
    this.assertTypeAccess(existing.type, req.user);
    if (existing.type === 'audit-log') {
      const { format, body } = await this.reportJobs.renderAuditLogReport(id);
      await this.audit(req.user, id, format);
      res.set(
        'Content-Type',
        CONTENT_TYPE[format] ?? 'application/octet-stream',
      );
      res.set('Content-Disposition', `attachment; filename="report.${format}"`);
      res.send(body);
      return;
    }
    const { absolutePath, format } = await this.reportJobs.filePathFor(id);
    await this.audit(req.user, id, format);
    if (!existsSync(absolutePath))
      throw new NotFoundException('Файл отчёта не найден');
    res.set('Content-Type', CONTENT_TYPE[format] ?? 'application/octet-stream');
    res.set('Content-Disposition', `attachment; filename="report.${format}"`);
    createReadStream(absolutePath).pipe(res);
  }
}
