import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import type { Principal } from '../auth/permissions';
import { CampaignsService } from './campaigns.service';
import {
  AudienceDto,
  BulkTargetsDto,
  CreateCampaignDto,
  CreateFollowUpDto,
  ReconcileDispatchDto,
  RetryDispatchesDto,
  ScheduleCampaignDto,
  UpdateCampaignDto,
} from './dto/campaign.dto';

@ApiTags('campaigns')
@ApiBearerAuth()
@Controller('campaigns')
export class CampaignsController {
  constructor(private readonly campaigns: CampaignsService) {}

  @Permissions('campaigns:read')
  @Get()
  list() {
    return this.campaigns.list();
  }

  @Permissions('reports:export')
  @Get('export/stats')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async exportStats(
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Req() req: Request & { user: Principal },
    @Res() res: Response,
  ) {
    const csv = await this.campaigns.exportStatsCsv(from, to, req.user, req.ip);
    res.set('Content-Disposition', 'attachment; filename="campaign-stats.csv"');
    res.send(csv);
  }

  @Permissions('campaigns:read')
  @Get(':id')
  get(
    @Param('id') id: string,
    @Query('includeTargets') includeTargets?: string,
  ) {
    return this.campaigns.get(
      id,
      includeTargets !== 'false' && includeTargets !== '0',
    );
  }

  @Permissions('campaigns:read')
  @Get(':id/stats')
  stats(@Param('id') id: string) {
    return this.campaigns.stats(id);
  }

  @Permissions('campaigns:read')
  @Get(':id/targets')
  targets(
    @Param('id') id: string,
    @Query('search') search?: string,
    @Query('onlyCaught') onlyCaught?: string,
    @Query('onlySubmitted') onlySubmitted?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.campaigns.listTargets(id, {
      search,
      onlyCaught,
      onlySubmitted,
      page,
      pageSize,
    });
  }

  @Permissions('campaigns:read')
  @Get(':id/funnel')
  funnel(@Param('id') id: string) {
    return this.campaigns.stats(id);
  }

  @Permissions('campaigns:read')
  @Get(':id/dispatches')
  dispatches(
    @Param('id') id: string,
    @Query('state') state?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('search') search?: string,
  ) {
    return this.campaigns.listDispatches(
      id,
      state,
      Number(page) || 1,
      Number(pageSize) || 50,
      search,
    );
  }

  @Permissions('campaigns:read')
  @Post('audience/preview')
  previewAudience(@Body() dto: AudienceDto) {
    return this.campaigns.previewAudience(dto);
  }

  @Permissions('campaigns:manage')
  @Post()
  create(@Body() dto: CreateCampaignDto) {
    return this.campaigns.create(dto);
  }

  @Permissions('campaigns:manage')
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateCampaignDto) {
    return this.campaigns.update(id, dto);
  }

  @Permissions('campaigns:manage')
  @Delete(':id')
  remove(@Param('id') id: string, @Req() req: Request & { user: Principal }) {
    return this.campaigns.softDelete(id, req.user.id, req.ip);
  }

  @Permissions('campaigns:manage')
  @Post(':id/targets')
  addTargets(@Param('id') id: string, @Body() dto: BulkTargetsDto) {
    return this.campaigns.addTargets(id, dto);
  }

  @Permissions('campaigns:manage')
  @Post(':id/schedule')
  schedule(
    @Param('id') id: string,
    @Body() dto: ScheduleCampaignDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.campaigns.schedule(
      id,
      new Date(dto.scheduledAt),
      req.user.id,
      req.ip,
    );
  }

  @Permissions('campaigns:manage')
  @Post(':id/draft')
  draft(@Param('id') id: string, @Req() req: Request & { user: Principal }) {
    return this.campaigns.draft(id, req.user.id, req.ip);
  }

  @Permissions('campaigns:manage')
  @Post(':id/duplicate')
  duplicate(
    @Param('id') id: string,
    @Req() req: Request & { user: Principal },
  ) {
    return this.campaigns.duplicate(id, req.user.id, req.ip);
  }

  @Permissions('campaigns:manage')
  @Post(':id/start')
  start(@Param('id') id: string, @Req() req: Request & { user: Principal }) {
    return this.campaigns.start(id, req.user.id, req.ip);
  }

  @Permissions('campaigns:manage')
  @Post(':id/pause')
  pause(@Param('id') id: string, @Req() req: Request & { user: Principal }) {
    return this.campaigns.pause(id, req.user.id, req.ip);
  }

  @Permissions('campaigns:manage')
  @Post(':id/resume')
  resume(@Param('id') id: string, @Req() req: Request & { user: Principal }) {
    return this.campaigns.resume(id, req.user.id, req.ip);
  }

  @Permissions('campaigns:manage')
  @Post(':id/finish')
  finish(@Param('id') id: string, @Req() req: Request & { user: Principal }) {
    return this.campaigns.finish(id, req.user.id, req.ip);
  }

  @Permissions('campaigns:manage')
  @Post(':id/notifications')
  sendNotifications(
    @Param('id') id: string,
    @Req() req: Request & { user: Principal },
  ) {
    return this.campaigns.sendPostCampaignNotifications(
      id,
      req.user.id,
      req.ip,
    );
  }

  @Permissions('campaigns:manage')
  @Post(':id/archive')
  archive(@Param('id') id: string, @Req() req: Request & { user: Principal }) {
    return this.campaigns.archive(id, req.user.id, req.ip);
  }

  @Permissions('campaigns:manage')
  @Post(':id/unarchive')
  unarchive(
    @Param('id') id: string,
    @Req() req: Request & { user: Principal },
  ) {
    return this.campaigns.unarchive(id, req.user.id, req.ip);
  }

  @Permissions('delivery:manage')
  @Post(':id/dispatches/retry')
  retryDispatchesBatch(
    @Param('id') id: string,
    @Body() dto: RetryDispatchesDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.campaigns.retryDispatchesBatch(id, dto, req.user.id, req.ip);
  }

  @Permissions('delivery:manage')
  @Post(':id/dispatches/:dispatchId/retry')
  retryDispatch(
    @Param('id') id: string,
    @Param('dispatchId') dispatchId: string,
    @Req() req: Request & { user: Principal },
  ) {
    return this.campaigns.retryDispatch(id, dispatchId, req.user.id, req.ip);
  }

  @Permissions('delivery:manage')
  @Post(':id/dispatches/:dispatchId/reconcile')
  reconcileDispatch(
    @Param('id') id: string,
    @Param('dispatchId') dispatchId: string,
    @Body() dto: ReconcileDispatchDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.campaigns.reconcileDispatch(
      id,
      dispatchId,
      dto,
      req.user.id,
      req.ip,
    );
  }

  @Permissions('campaigns:manage')
  @Post(':id/follow-up')
  createFollowUp(
    @Param('id') id: string,
    @Body() dto: CreateFollowUpDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.campaigns.createFollowUp(id, dto, req.user.id, req.ip);
  }

  @Permissions('campaigns:read')
  @Get(':id/follow-ups')
  listFollowUps(@Param('id') id: string) {
    return this.campaigns.listFollowUps(id);
  }

  @Permissions('campaigns:manage')
  @Delete('follow-ups/:ruleId')
  cancelFollowUp(
    @Param('ruleId') ruleId: string,
    @Req() req: Request & { user: Principal },
  ) {
    return this.campaigns.cancelFollowUp(ruleId, req.user.id, req.ip);
  }
}
