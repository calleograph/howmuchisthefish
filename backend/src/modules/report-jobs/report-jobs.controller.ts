import {
  Body,
  Controller,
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
  list() {
    return this.reportJobs.list();
  }

  @Get(':id')
  @Permissions('analytics:read')
  get(@Param('id') id: string) {
    return this.reportJobs.get(id);
  }

  @Permissions('reports:export')
  @Post('preview')
  preview(@Body() dto: PreviewReportDto) {
    return this.reportJobs.preview(dto.type, dto.filters ?? {});
  }

  @Permissions('reports:export')
  @Post()
  async create(@Body() dto: CreateReportDto, @Request() req: any) {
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
    @Request() req: any,
    @Res() res: Response,
  ) {
    const { absolutePath, format } = await this.reportJobs.filePathFor(id);
    await this.audit(req.user, id, format);
    if (!existsSync(absolutePath))
      throw new NotFoundException('Файл отчёта не найден');
    res.set('Content-Type', CONTENT_TYPE[format] ?? 'application/octet-stream');
    res.set('Content-Disposition', `attachment; filename="report.${format}"`);
    createReadStream(absolutePath).pipe(res);
  }
}
