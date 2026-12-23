import { Controller, Get, Header, Param, Query, Request } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Permissions } from '../auth/permissions.decorator';
import type { Principal } from '../auth/permissions';
import { EventsService } from './events.service';

@ApiTags('events')
@ApiBearerAuth()
@Controller('campaigns/:campaignId/events')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Permissions('campaigns:read')
  @Header('Cache-Control', 'no-store')
  @Get('page')
  page(
    @Param('campaignId') campaignId: string,
    @Request() req: { user: Principal },
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('type') type?: string,
  ) {
    return this.events.pageForCampaign(campaignId, req.user, {
      limit,
      offset,
      type,
    });
  }

  @Permissions('campaigns:read')
  @Header('Cache-Control', 'no-store')
  @Get()
  list(
    @Param('campaignId') campaignId: string,
    @Request() req: { user: Principal },
    @Query('limit') limit?: string,
  ) {
    return this.events.listForCampaign(campaignId, req.user, limit);
  }

  // Расшифровка конкретного перехваченного значения — отдельное право
  // secrets:reveal (только ADMIN) + запись в audit_logs на каждую попытку.
  @Permissions('secrets:reveal')
  @Header('Cache-Control', 'no-store')
  @Get('credentials/:credentialId')
  reveal(
    @Param('campaignId') campaignId: string,
    @Param('credentialId') credentialId: string,
    @Request() req: { user: Principal; ip?: string },
  ) {
    return this.events.revealCredential(
      campaignId,
      credentialId,
      req.user,
      req.ip,
    );
  }
}
