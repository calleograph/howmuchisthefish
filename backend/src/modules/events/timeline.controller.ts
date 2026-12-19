import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Patch,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import type { Principal } from '../auth/permissions';
import { EventsService } from './events.service';
import { ReviewParticipantDto } from './dto/timeline.dto';

@ApiTags('timeline')
@ApiBearerAuth()
@Controller()
export class TimelineController {
  constructor(private readonly events: EventsService) {}

  @Permissions('campaigns:read')
  @Header('Cache-Control', 'no-store')
  @Get('campaigns/:campaignId/participants/:targetId/timeline')
  timelineForTarget(
    @Param('campaignId') campaignId: string,
    @Param('targetId') targetId: string,
    @Query('page') page: string | undefined,
    @Query('pageSize') pageSize: string | undefined,
    @Req() req: Request & { user: Principal },
  ) {
    return this.events.timelineForTarget(
      campaignId,
      targetId,
      req.user,
      Number(page) || 1,
      Number(pageSize) || 50,
    );
  }

  @Permissions('campaigns:manage')
  @Patch('campaigns/:campaignId/participants/:targetId/review')
  review(
    @Param('campaignId') campaignId: string,
    @Param('targetId') targetId: string,
    @Body() dto: ReviewParticipantDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.events.reviewParticipant(
      campaignId,
      targetId,
      dto.reviewStatus,
      req.user,
      req.ip,
    );
  }

  @Permissions('reports:export')
  @Header('Cache-Control', 'no-store')
  @Get('campaigns/:campaignId/participants/:targetId/timeline/export')
  async exportTimeline(
    @Param('campaignId') campaignId: string,
    @Param('targetId') targetId: string,
    @Query('format') format: string | undefined,
    @Req() req: Request & { user: Principal },
    @Res() res: Response,
  ) {
    const result = await this.events.exportTargetTimeline(
      campaignId,
      targetId,
      req.user,
      format === 'csv' ? 'csv' : 'json',
      req.ip,
    );
    res.set('Content-Type', result.contentType);
    res.set('Content-Disposition', `attachment; filename="${result.filename}"`);
    res.send(result.content);
  }

  @Permissions('employees:read')
  @Header('Cache-Control', 'no-store')
  @Get('employees/:id/timeline')
  timelineForEmployee(
    @Param('id') id: string,
    @Query('page') page: string | undefined,
    @Query('pageSize') pageSize: string | undefined,
    @Req() req: Request & { user: Principal },
  ) {
    return this.events.timelineForEmployee(
      id,
      req.user,
      Number(page) || 1,
      Number(pageSize) || 50,
    );
  }
}
